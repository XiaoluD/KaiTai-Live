import Foundation
import Security

// MARK: - 央视频票据（cKey）生成
//
// 央视频的直播接口不认匿名请求，要带一张「客户端指纹」票据 cKey。
// 它是把一段结构化的请求描述用 TEA 加密、异或掩码、再转成自定义 base64 得到的。
//
// 这份实现按协议行为独立写的（不复制任何上游代码）：三个常量（两份 TEA 密钥、异或表、
// 平台号）来自对客户端请求的实测比对，其余全是标准 TEA 与长度前缀编码。
//
// 几个容易踩的点：
//   · 包体里有个 uid 字段，服务端**完全不校验**（随机值、纯数字、空串都不影响结果），
//     所以每次随机生成，不留固定客户端特征。
//   · 票据不是身份凭证，换不出登录态。10 个剧场类频道要的是真正的登录态，
//     在 HTTP 参数/Cookie 那一层，跟这张票无关。
//   · 票据有时效。中继必须按「播放窗口」节奏换，不能一张用到底。
//   · 校验和要算两遍：先按原始包体算一遍写进偏移 18，再按改过之后的包体算一遍拼在尾部。
//     两次结果不同，顺序颠倒服务端直接拒。

enum YspTicket {

    // MARK: 常量

    /// 客户端平台号。接口把它同时写进包体和 query，两边必须一致
    static let platform: UInt32 = 4_330_403
    static let appVersion = "V8.22.1035.3031"

    /// TEA 密钥（16 字节）：一份给请求包、一份给 guard 块，不能混用
    private static let packetKey = Data(hex: "59b2f7cf725ef43c34fdd7c123411ed3")
    private static let guardKey = Data(hex: "110DBEC10C23E7D2E56A1CAD6914EF1B")

    /// 加密结果再盖一层异或掩码，掩码长度就是 16 / 8
    private static let packetXor = Data(hex: "842eed08f066e6ea48b4caa991ed6ff3")
    private static let guardXor = Data(hex: "b3c953a06913ad4d")

    /// 请求包固定头：版本号/命令字等，改一个字节都会让服务端回「无效命令字」
    private static let packetHeader = Data(hex: "0000004200000004000004d2")

    // MARK: 对外

    struct Ticket {
        let cKey: String
        let guid: String
        let timestamp: Int
        let flowId: String
    }

    /// 自检向量：把时钟、guid、uid 和随机源都固定下来，产出就能与参考实现逐字节比对。
    /// 生产路径永远传 nil。
    struct TestVector {
        let now: Int
        let guid: String
        let uid: String
        let bytes: (Int) -> Data
    }

    /// 生成一张票据。channelId 就是频道表里的 cnlid。
    static func make(channelId: String, vector: TestVector? = nil) -> Ticket {
        let timestamp = vector?.now ?? Int(Date().timeIntervalSince1970)
        let guid = vector?.guid ?? randomHex(16)                 // 32 位小写
        let uid = vector?.uid ?? randomHex(4).uppercased()       // 8 位大写，服务端不校验
        let rng: (Int) -> Data = vector?.bytes ?? randomBytes

        let guardValue = makeGuard(timestamp: timestamp, guid: guid, rng: rng)

        var packet = buildPacket(channelId: channelId, timestamp: timestamp,
                                 guid: guid, guardValue: guardValue, uid: uid)
        let headerSum = checksum(packet)
        packet.replaceSubrange(18..<22, with: be32(headerSum))

        var cipher = teaPacket(packet, key: packetKey, rng: rng)
        cipher.append(be32(checksum(packet)))
        xorInPlace(&cipher, mask: packetXor)

        return Ticket(
            cKey: "--01" + base64URL(cipher),
            guid: guid,
            timestamp: timestamp,
            flowId: UUID().uuidString.uppercased() + "_\(platform)"
        )
    }

    // MARK: 结构组装

    /// guard 块：时间戳 + guid 尾 5 位 + 两个空串 + "-1"，整体再套一层长度前缀
    private static func makeGuard(timestamp: Int, guid: String, rng: (Int) -> Data) -> String {
        var body = Data()
        body.append(be32(UInt32(timestamp)))
        body.append(lengthPrefixed(tail(guid)))
        body.append(lengthPrefixed(tail("null")))
        body.append(lengthPrefixed(tail("null")))
        body.append(lengthPrefixed("-1"))

        let plain = lengthPrefixed(body)
        var cipher = teaPacket(plain, key: guardKey, rng: rng)
        cipher.append(be32(checksum(plain)))
        xorInPlace(&cipher, mask: guardXor)
        return cipher.map { String(format: "%02X", $0) }.joined()
    }

    private static func buildPacket(channelId: String, timestamp: Int,
                                    guid: String, guardValue: String, uid: String) -> Data {
        var body = Data()
        body.append(packetHeader)
        body.append(be32(platform))
        body.append(be32(0))
        body.append(be32(UInt32(timestamp)))
        body.append(lengthPrefixed("dcgh"))
        body.append(lengthPrefixed("_zj1A5Gh6QYcxWjIUGos2w=="))
        body.append(lengthPrefixed(appVersion))
        body.append(lengthPrefixed(channelId))
        body.append(lengthPrefixed(guid))
        body.append(be32(1))
        body.append(be32(1))
        body.append(lengthPrefixed(uid))
        body.append(lengthPrefixed("nil"))
        body.append(lengthPrefixed("57eab0c4-2c58-44c6-8ae9-dd2757525dc5"))
        body.append(lengthPrefixed("nil"))
        body.append(lengthPrefixed("v0.1.000"))
        body.append(lengthPrefixed("com.cctv.yangshipin.app.iphone"))
        body.append(lengthPrefixed(String(platform)))
        body.append(lengthPrefixed("ex_json_bus"))
        body.append(lengthPrefixed("ex_json_vs"))
        body.append(lengthPrefixed(guardValue))

        var packet = Data()
        packet.append(be16(UInt16(body.count)))
        packet.append(body)
        return packet
    }

    /// 取字符串末尾 5 位；不足 5 位给空串（"null" 长度为 4，因此这里恒为空）
    private static func tail(_ value: String) -> String {
        value.count >= 5 ? String(value.suffix(5)) : ""
    }

    // MARK: 密码学原语

    /// QQ TEA 的八字节反馈模式：每块先与前一块密文异或，加密后再与前一块明文异或。
    /// 不是标准 CBC，别拿别的库里的 TEA 替代。
    private static func teaPacket(_ input: Data, key: Data, rng: (Int) -> Data) -> Data {
        let padLength = (8 - ((input.count + 10) % 8)) % 8
        var plain = Data()
        plain.append(UInt8((Int(rng(1)[0]) & 0xf8) | padLength))
        plain.append(rng(padLength))
        plain.append(rng(2))
        plain.append(input)
        plain.append(Data(repeating: 0, count: 7))

        let k = (0..<4).map { be32Value(key, at: $0 * 4) }
        var output = Data(capacity: plain.count)
        var previousPlain = Data(repeating: 0, count: 8)
        var previousCipher = Data(repeating: 0, count: 8)

        var offset = 0
        while offset < plain.count {
            var mixed = Data(count: 8)
            for i in 0..<8 { mixed[i] = plain[offset + i] ^ previousCipher[i] }
            let encrypted = teaBlock(mixed, key: k)
            var cipher = Data(count: 8)
            for i in 0..<8 { cipher[i] = encrypted[i] ^ previousPlain[i] }
            output.append(cipher)
            previousPlain = mixed
            previousCipher = cipher
            offset += 8
        }
        return output
    }

    private static func teaBlock(_ block: Data, key k: [UInt32]) -> Data {
        var y = be32Value(block, at: 0)
        var z = be32Value(block, at: 4)
        var sum: UInt32 = 0
        for _ in 0..<16 {
            sum = sum &+ 0x9e37_79b9
            y = y &+ (((z << 4) &+ k[0]) ^ (z &+ sum) ^ ((z >> 5) &+ k[1]))
            z = z &+ (((y << 4) &+ k[2]) ^ (y &+ sum) ^ ((y >> 5) &+ k[3]))
        }
        var out = Data()
        out.append(be32(y))
        out.append(be32(z))
        return out
    }

    /// 滚动校验和：value = (value * 131 + byte) & 0x7fffffff，每步清掉符号位
    static func checksum(_ data: Data) -> UInt32 {
        var value: UInt32 = 0
        for byte in data {
            value = (value &* 131 &+ UInt32(byte)) & 0x7fff_ffff
        }
        return value
    }

    // MARK: 编解码小工具

    private static func lengthPrefixed(_ value: String) -> Data {
        lengthPrefixed(Data(value.utf8))
    }

    private static func lengthPrefixed(_ data: Data) -> Data {
        var out = be16(UInt16(data.count))
        out.append(data)
        return out
    }

    private static func be16(_ value: UInt16) -> Data {
        Data([UInt8(value >> 8), UInt8(value & 0xff)])
    }

    private static func be32(_ value: UInt32) -> Data {
        Data([UInt8((value >> 24) & 0xff), UInt8((value >> 16) & 0xff),
              UInt8((value >> 8) & 0xff), UInt8(value & 0xff)])
    }

    private static func be32Value(_ data: Data, at offset: Int) -> UInt32 {
        (UInt32(data[offset]) << 24) | (UInt32(data[offset + 1]) << 16)
            | (UInt32(data[offset + 2]) << 8) | UInt32(data[offset + 3])
    }

    private static func xorInPlace(_ data: inout Data, mask: Data) {
        for i in 0..<data.count { data[i] ^= mask[i % mask.count] }
    }

    /// 去 padding 的 URL 安全 base64（+ → _，/ → -）
    private static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "_")
            .replacingOccurrences(of: "/", with: "-")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func randomBytes(_ count: Int) -> Data {
        var bytes = [UInt8](repeating: 0, count: count)
        _ = SecRandomCopyBytes(kSecRandomDefault, count, &bytes)
        return Data(bytes)
    }

    private static func randomHex(_ count: Int) -> String {
        randomBytes(count).map { String(format: "%02x", $0) }.joined()
    }
}

// MARK: - 十六进制

extension Data {
    /// 供常量表使用
    init(hex: String) {
        let clean = hex.replacingOccurrences(of: " ", with: "")
        var bytes = [UInt8]()
        bytes.reserveCapacity(clean.count / 2)
        var index = clean.startIndex
        while index < clean.endIndex {
            let next = clean.index(index, offsetBy: 2)
            bytes.append(UInt8(clean[index..<next], radix: 16) ?? 0)
            index = next
        }
        self.init(bytes)
    }
}
