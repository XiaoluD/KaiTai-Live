//! 央视频票据（cKey）—— 从 `mac-app/YspTicket.swift` 逐字节移植。
//!
//! 央视频的直播接口不认匿名请求，要带一张「客户端指纹」票据 cKey。它是把一段
//! 结构化请求描述用 TEA 加密、异或掩码、再转成自定义 base64 得到的。
//!
//! 三个常量（两份 TEA 密钥、异或表、平台号）来自对客户端请求的实测比对，其余
//! 全是标准 TEA 与长度前缀编码。几个容易踩的点，照抄 Swift 版的注释：
//!
//!   * 包体里的 uid 服务端**完全不校验**（随机、纯数字、空串都行），所以每次随机，
//!     不留固定客户端特征；
//!   * 票据不是身份凭证，换不出登录态（10 个剧场台要的是真登录态，在 Cookie 层）；
//!   * 校验和要算两遍：先按原始包体算一遍写进偏移 18，再按改过的包体算一遍拼在尾部。
//!     两次结果不同，顺序颠倒服务端直接拒。
//!
//! 为什么不用现成 TEA 库：这是 QQ TEA 的**八字节反馈模式**（每块先与前一块密文异或，
//! 加密后再与前一块明文异或），不是标准 CBC，换库就出不了对的票。

use std::time::{SystemTime, UNIX_EPOCH};

/// 客户端平台号。接口把它同时写进包体和 query，两边必须一致。
pub const PLATFORM: u32 = 4_330_403;
pub const APP_VERSION: &str = "V8.22.1035.3031";

const PACKET_KEY: [u8; 16] = [
    0x59, 0xb2, 0xf7, 0xcf, 0x72, 0x5e, 0xf4, 0x3c, 0x34, 0xfd, 0xd7, 0xc1, 0x23, 0x41, 0x1e, 0xd3,
];
const GUARD_KEY: [u8; 16] = [
    0x11, 0x0d, 0xbe, 0xc1, 0x0c, 0x23, 0xe7, 0xd2, 0xe5, 0x6a, 0x1c, 0xad, 0x69, 0x14, 0xef, 0x1b,
];
const PACKET_XOR: [u8; 16] = [
    0x84, 0x2e, 0xed, 0x08, 0xf0, 0x66, 0xe6, 0xea, 0x48, 0xb4, 0xca, 0xa9, 0x91, 0xed, 0x6f, 0xf3,
];
const GUARD_XOR: [u8; 8] = [0xb3, 0xc9, 0x53, 0xa0, 0x69, 0x13, 0xad, 0x4d];
/// 请求包固定头：版本号/命令字等，改一个字节都会让服务端回「无效命令字」。
const PACKET_HEADER: [u8; 12] = [
    0x00, 0x00, 0x00, 0x42, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x04, 0xd2,
];

#[derive(Clone)]
pub struct Ticket {
    pub ckey: String,
    pub guid: String,
    pub timestamp: u64,
    pub flow_id: String,
}

/// 生成一张票据。channel_id 就是频道表里的 cnlid。
pub fn make(channel_id: &str) -> Ticket {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let guid = hex_lower(&rand_bytes(16)); // 32 位小写
    let uid = hex_upper(&rand_bytes(4)); // 8 位大写，服务端不校验

    build(channel_id, timestamp, guid, uid)
}

/// 固定向量版本（只给测试用）。
///
/// **为什么必须有它**：票据是「逐字节移植」的东西，形状对不代表字节对 ——
/// 2026-12-13 排查「清单恒 403」时，接口对两边都回 iretcode=0，肉眼比对看不出问题。
/// 把时钟/guid/uid/随机源全部钉死、拿 Swift 的同向量实现产出 cKey 逐字节比对，
/// 结论是**两边完全相同** —— 于是把「票据」这条线彻底排除，不再往这上面耗时间。
#[cfg(test)]
pub fn build_with_vector(
    channel_id: &str,
    timestamp: u64,
    guid: &str,
    uid: &str,
    mut next: impl FnMut(usize) -> Vec<u8>,
) -> Ticket {
    let guard_value = make_guard_with(timestamp, guid, &mut next);

    let mut packet = build_packet(channel_id, timestamp, guid, &guard_value, uid);
    let header_sum = checksum(&packet);
    packet[18..22].copy_from_slice(&be32(header_sum));

    let mut cipher = tea_packet_with(&packet, &PACKET_KEY, &mut next);
    cipher.extend_from_slice(&be32(checksum(&packet)));
    xor_in_place(&mut cipher, &PACKET_XOR);

    Ticket {
        ckey: format!("--01{}", base64_url(&cipher)),
        guid: guid.to_string(),
        timestamp,
        flow_id: format!("{}_{}", uuid_upper(), PLATFORM),
    }
}

fn build(channel_id: &str, timestamp: u64, guid: String, uid: String) -> Ticket {
    let guard_value = make_guard(timestamp, &guid);

    let mut packet = build_packet(channel_id, timestamp, &guid, &guard_value, &uid);
    let header_sum = checksum(&packet);
    packet[18..22].copy_from_slice(&be32(header_sum));

    // 注意顺序：尾部校验和用的是**改过偏移 18 之后**的包体
    let mut cipher = tea_packet(&packet, &PACKET_KEY);
    cipher.extend_from_slice(&be32(checksum(&packet)));
    xor_in_place(&mut cipher, &PACKET_XOR);

    Ticket {
        ckey: format!("--01{}", base64_url(&cipher)),
        guid,
        timestamp,
        flow_id: format!("{}_{}", uuid_upper(), PLATFORM),
    }
}

// MARK: - 结构组装

/// guard 块：时间戳 + guid 尾 5 位 + 两个空串 + "-1"，整体再套一层长度前缀。
fn make_guard(timestamp: u64, guid: &str) -> String {
    make_guard_with(timestamp, guid, &mut rand_bytes)
}

fn make_guard_with(timestamp: u64, guid: &str, next: &mut dyn FnMut(usize) -> Vec<u8>) -> String {
    let mut body = Vec::new();
    body.extend_from_slice(&be32(timestamp as u32));
    body.extend_from_slice(&length_prefixed(tail(guid).as_bytes()));
    body.extend_from_slice(&length_prefixed(tail("null").as_bytes()));
    body.extend_from_slice(&length_prefixed(tail("null").as_bytes()));
    body.extend_from_slice(&length_prefixed(b"-1"));

    let plain = length_prefixed(&body);
    let mut cipher = tea_packet_with(&plain, &GUARD_KEY, next);
    cipher.extend_from_slice(&be32(checksum(&plain)));
    xor_in_place(&mut cipher, &GUARD_XOR);
    hex_upper(&cipher)
}

fn build_packet(channel_id: &str, timestamp: u64, guid: &str, guard: &str, uid: &str) -> Vec<u8> {
    let mut body = Vec::new();
    body.extend_from_slice(&PACKET_HEADER);
    body.extend_from_slice(&be32(PLATFORM));
    body.extend_from_slice(&be32(0));
    body.extend_from_slice(&be32(timestamp as u32));
    for s in [
        "dcgh",
        "_zj1A5Gh6QYcxWjIUGos2w==",
        APP_VERSION,
        channel_id,
        guid,
    ] {
        body.extend_from_slice(&length_prefixed(s.as_bytes()));
    }
    body.extend_from_slice(&be32(1));
    body.extend_from_slice(&be32(1));
    for s in [
        uid,
        "nil",
        "57eab0c4-2c58-44c6-8ae9-dd2757525dc5",
        "nil",
        "v0.1.000",
        "com.cctv.yangshipin.app.iphone",
        // 平台号还要以**字符串**形式再出现一次，别省
        PLATFORM_STR,
        "ex_json_bus",
        "ex_json_vs",
        guard,
    ] {
        body.extend_from_slice(&length_prefixed(s.as_bytes()));
    }

    let mut packet = Vec::with_capacity(body.len() + 2);
    packet.extend_from_slice(&be16(body.len() as u16));
    packet.extend_from_slice(&body);
    packet
}

const PLATFORM_STR: &str = "4330403";

/// 取字符串末尾 5 位；不足 5 位给空串（"null" 长度 4，因此这里恒为空）。
fn tail(value: &str) -> &str {
    if value.chars().count() >= 5 {
        let skip = value.chars().count() - 5;
        // guid 全是 ASCII，按字节切安全
        &value[skip..]
    } else {
        ""
    }
}

// MARK: - 密码学原语

fn tea_packet(input: &[u8], key: &[u8; 16]) -> Vec<u8> {
    tea_packet_with(input, key, &mut rand_bytes)
}

fn tea_packet_with(
    input: &[u8],
    key: &[u8; 16],
    next: &mut dyn FnMut(usize) -> Vec<u8>,
) -> Vec<u8> {
    let pad_len = (8 - ((input.len() + 10) % 8)) % 8;
    let mut plain = Vec::with_capacity(input.len() + 18);
    let first = next(1)[0];
    plain.push((first & 0xf8) | pad_len as u8);
    plain.extend_from_slice(&next(pad_len));
    plain.extend_from_slice(&next(2));
    plain.extend_from_slice(input);
    plain.extend_from_slice(&[0u8; 7]);

    let k = [
        u32::from_be_bytes([key[0], key[1], key[2], key[3]]),
        u32::from_be_bytes([key[4], key[5], key[6], key[7]]),
        u32::from_be_bytes([key[8], key[9], key[10], key[11]]),
        u32::from_be_bytes([key[12], key[13], key[14], key[15]]),
    ];

    let mut out = Vec::with_capacity(plain.len());
    let mut prev_plain = [0u8; 8];
    let mut prev_cipher = [0u8; 8];
    for chunk in plain.chunks_exact(8) {
        let mut mixed = [0u8; 8];
        for i in 0..8 {
            mixed[i] = chunk[i] ^ prev_cipher[i];
        }
        let encrypted = tea_block(mixed, &k);
        let mut cipher = [0u8; 8];
        for i in 0..8 {
            cipher[i] = encrypted[i] ^ prev_plain[i];
        }
        out.extend_from_slice(&cipher);
        prev_plain = mixed;
        prev_cipher = cipher;
    }
    out
}

fn tea_block(block: [u8; 8], k: &[u32; 4]) -> [u8; 8] {
    let mut y = u32::from_be_bytes([block[0], block[1], block[2], block[3]]);
    let mut z = u32::from_be_bytes([block[4], block[5], block[6], block[7]]);
    let mut sum: u32 = 0;
    for _ in 0..16 {
        sum = sum.wrapping_add(0x9e37_79b9);
        y = y.wrapping_add(
            ((z << 4).wrapping_add(k[0])) ^ (z.wrapping_add(sum)) ^ ((z >> 5).wrapping_add(k[1])),
        );
        z = z.wrapping_add(
            ((y << 4).wrapping_add(k[2])) ^ (y.wrapping_add(sum)) ^ ((y >> 5).wrapping_add(k[3])),
        );
    }
    let mut out = [0u8; 8];
    out[0..4].copy_from_slice(&y.to_be_bytes());
    out[4..8].copy_from_slice(&z.to_be_bytes());
    out
}

/// 滚动校验和：value = (value * 131 + byte) & 0x7fffffff，每步清掉符号位。
pub fn checksum(data: &[u8]) -> u32 {
    let mut value: u32 = 0;
    for &byte in data {
        value = value.wrapping_mul(131).wrapping_add(byte as u32) & 0x7fff_ffff;
    }
    value
}

// MARK: - 编解码小工具

fn length_prefixed(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 2);
    out.extend_from_slice(&be16(data.len() as u16));
    out.extend_from_slice(data);
    out
}

fn be16(value: u16) -> [u8; 2] {
    value.to_be_bytes()
}

fn be32(value: u32) -> [u8; 4] {
    value.to_be_bytes()
}

fn xor_in_place(data: &mut [u8], mask: &[u8]) {
    for (i, b) in data.iter_mut().enumerate() {
        *b ^= mask[i % mask.len()];
    }
}

/// 去 padding 的 URL 安全 base64（+ → _，/ → -）。
pub fn base64_url(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(T[(n >> 18 & 63) as usize] as char);
        out.push(T[(n >> 12 & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(T[(n >> 6 & 63) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(T[(n & 63) as usize] as char);
        }
    }
    out.replace('+', "_").replace('/', "-")
}

fn hex_lower(data: &[u8]) -> String {
    data.iter().map(|b| format!("{b:02x}")).collect()
}

fn hex_upper(data: &[u8]) -> String {
    data.iter().map(|b| format!("{b:02X}")).collect()
}

/// 生成 v4 UUID（大写带连字符）。
///
/// ⚠️ 必须是**真 UUID**，不能是「16 个随机字节拼成同样形状的串」：
/// 上游可能按 UUID 解析 flowid（版本位/变体位不合法就是非法值），
/// 非法 flowid 会让它签出一张 CDN 不认的播放地址 —— 接口照样回 iretcode=0、
/// 照样给 playurl，只是那张地址取清单永远 403（2026-12-13 逐层排查的教训）。
fn uuid_upper() -> String {
    let mut b = rand_bytes(16);
    b[6] = (b[6] & 0x0f) | 0x40; // 版本 4
    b[8] = (b[8] & 0x3f) | 0x80; // 变体 RFC 4122
    let h = hex_upper(&b);
    format!(
        "{}-{}-{}-{}-{}",
        &h[0..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..32]
    )
}

/// 随机源：优先 /dev/urandom；取不到（或非 unix）退到时间 + 计数器混合。
/// 票据里的随机只需要「不可预测到不被当成固定指纹」，不需要密码学强度。
fn rand_bytes(n: usize) -> Vec<u8> {
    use std::io::Read;
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        let mut buf = vec![0u8; n];
        if f.read_exact(&mut buf).is_ok() {
            return buf;
        }
    }
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEED: AtomicU64 = AtomicU64::new(0);
    let mut x = SEED.fetch_add(0x9e37_79b9_7f4a_7c15, Ordering::Relaxed)
        ^ SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0x1234_5678);
    let mut out = Vec::with_capacity(n);
    while out.len() < n {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        out.extend_from_slice(&x.to_le_bytes());
    }
    out.truncate(n);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checksum_matches_rolling_definition() {
        // 手算：(0*131+1)=1 → (1*131+2)=133 → (133*131+3)=17426
        assert_eq!(checksum(&[1, 2, 3]), 17426);
        assert_eq!(checksum(b""), 0);
        // 每步都清符号位，所以结果永远在 31 位内
        assert!(checksum(&[0xff; 64]) <= 0x7fff_ffff);
    }

    #[test]
    fn base64_url_has_no_padding_or_plus() {
        assert_eq!(base64_url(b""), "");
        assert_eq!(base64_url(b"f"), "Zg");
        assert_eq!(base64_url(b"fo"), "Zm8");
        assert_eq!(base64_url(b"foo"), "Zm9v");
        assert_eq!(base64_url(b"foob"), "Zm9vYg");
        assert_eq!(base64_url(b"fooba"), "Zm9vYmE");
        assert_eq!(base64_url(b"foobar"), "Zm9vYmFy");
        // 0xfb 0xff 会产出 '+' 与 '/'，必须被替换
        let s = base64_url(&[0xfb, 0xff, 0xbf]);
        assert!(!s.contains('+') && !s.contains('/') && !s.contains('='));
    }

    #[test]
    fn ticket_shape_is_stable() {
        let t = make("2024078201");
        assert!(t.ckey.starts_with("--01"), "cKey 前缀必须是 --01");
        assert!(t.ckey.len() > 100, "票据长度不对：{}", t.ckey.len());
        assert!(!t.ckey.contains('='), "不许留 base64 padding");
        assert_eq!(t.guid.len(), 32);
        assert!(t.guid.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert!(t.flow_id.ends_with(&PLATFORM.to_string()));
    }

    #[test]
    fn tickets_are_not_byte_identical() {
        // 随机源若退化成固定值，两张票会一模一样 —— 那就等于给上游一个固定指纹
        let a = make("2024078201");
        let b = make("2024078201");
        assert_ne!(a.ckey, b.ckey);
        assert_ne!(a.guid, b.guid);
    }

    /// 与 Swift `YspTicket` 的**同名固定向量**逐字节比对。
    ///
    /// Swift 侧（`/tmp/ktprobe2/main.swift`）用同一个 LCG 随机源、同一组
    /// 时钟/guid/uid 产出：
    ///   cKey = --01UaAxVaO7boYf-sWrELLp5_ayDJkTIMrGLfGf5_gyj…
    ///
    /// 这条断言是「票据有没有真的逐字节移植」的唯一判据。2026-12-13 排查
    /// 「清单恒 403」时，接口对两边都回 `iretcode=0`，肉眼比对查不出问题，
    /// 靠的就是这条向量把差异钉死到具体字节。
    #[test]
    fn fixed_vector_matches_swift() {
        // Swift 侧 `/tmp/ktprobe2/main.swift` 在同向量下的原始产出（原样粘贴，未换行）。
        const EXPECTED: &str = concat!(
            "--01UaAxVaO7boYf-sWrELLp5_ayDJkTIMrGLfGf5_gyjvhPo3RGfUaq4Uu8AZcIRg3rFjY_",
            "eqroDja5-84mVZ-680AIv3T1KpgEq417WX1pY6uGDpXlQ_nNWED07A5T36CKdy3bPVSo8xBILo",
            "FQ5rWrHTn6XYsQbCt4yFMf724f-FsspMXRNmX5rdZhI0xSzhwCReJTHsIWw3Y_GbbVq9GXoI2",
            "vP2LS_ijWfIdiLtB4KS7t49EPe-Z8lR3R_cnSHOoi7u0fpgEZSWHY2JOmoJQqozrz4m_wEGA14",
            "fVKHgjJvnJDQEk3xZ_w7GD92ruquiY_vRCyOYijAc0NidsroEZpENORBIyXhvmgyC3w9vP_M2g6",
            "glPSclHlSTZZ3VTAGRNI2K5RHyh-Tg1Dxf1kpl-gDdqyZv6NVfLCTxXHg4w7fAMrA0RqL6uARs",
            "wUip5g8IqrqsgR5BjSLXM3hh7UrTIp9LFUi0k",
        );
        let mut state: u64 = 0x1234_5678_9abc_def0;
        let mut next = |n: usize| {
            let mut out: Vec<u8> = Vec::new();
            while out.len() < n {
                state = state
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1_442_695_040_888_963_407);
                let v = state >> 24;
                for i in 0..8 {
                    out.push(((v >> (8 * i as u64)) & 0xff) as u8);
                }
            }
            out.truncate(n);
            out
        };
        let t = build_with_vector(
            "2024078201",
            1_797_000_000,
            "0123456789abcdef0123456789abcdef",
            "ABCDEF01",
            &mut next,
        );
        assert_eq!(t.ckey, EXPECTED, "\nrust={}\nswift=见 EXPECTED", t.ckey);
    }

    #[test]
    fn tail_takes_last_five() {
        assert_eq!(tail("0123456789"), "56789");
        assert_eq!(tail("null"), ""); // 4 位 → 空串，这是协议要求
        assert_eq!(tail("abcde"), "abcde");
    }
}
