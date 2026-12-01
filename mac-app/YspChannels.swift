import Foundation

// MARK: - 央视频公开频道表（数据，非代码）
//
// 这里是「频道 → 央视频内部编号」的对应关系，换票请求要带上 cnlid 与 livepid。
// 数据来源：央视频客户端公开接口的实测结果（2026-11-30），与开源项目
// akiralereal/iptv 的 channels.js 为同一份事实数据；只取字段，未复制其实现代码，
// 票据算法与中继逻辑在 YspTicket.swift / YspRelay.swift 里另行独立实现。
//
// 未收录 10 个剧场类频道（世界地理、风云音乐、兵器科技等）：匿名接口对它们一律回
// iretcode=25「无登录信息」，官方 App 不登录同样看不了。
//
// defn 是该频道唯一被接口接受的清晰度档。绝大多数走 fhd，三个「剧场」类只认 shd，
// 档位报错时接口一律回 25，不会降级重试，所以必须逐频道写死。

struct YspChannel {
    let id: String        // 中继路径里的名字，如 cctv1；对外 URL 为 /ysp/<id>.m3u8
    let name: String
    let cnlid: String
    let livePid: String
    let defn: String
}

enum YspChannels {
    static let all: [YspChannel] = [
        YspChannel(id: "cctv1", name: "CCTV1综合", cnlid: "2024078201", livePid: "600001859", defn: "fhd"),
        YspChannel(id: "cctv2", name: "CCTV2财经", cnlid: "2024075401", livePid: "600001800", defn: "fhd"),
        YspChannel(id: "cctv3", name: "CCTV3综艺", cnlid: "2024068501", livePid: "600001801", defn: "fhd"),
        YspChannel(id: "cctv4", name: "CCTV4中文国际", cnlid: "2029797101", livePid: "600001814", defn: "fhd"),
        YspChannel(id: "cctv5", name: "CCTV5体育", cnlid: "2024078401", livePid: "600001818", defn: "fhd"),
        YspChannel(id: "cctv5p", name: "CCTV5+体育赛事", cnlid: "2024078001", livePid: "600001817", defn: "fhd"),
        YspChannel(id: "cctv6", name: "CCTV6电影", cnlid: "2013693901", livePid: "600108442", defn: "fhd"),
        YspChannel(id: "cctv7", name: "CCTV7国防军事", cnlid: "2024072001", livePid: "600004092", defn: "fhd"),
        YspChannel(id: "cctv8", name: "CCTV8电视剧", cnlid: "2029793001", livePid: "600001803", defn: "fhd"),
        YspChannel(id: "cctv9", name: "CCTV9纪录", cnlid: "2024078601", livePid: "600004078", defn: "fhd"),
        YspChannel(id: "cctv10", name: "CCTV10科教", cnlid: "2024078701", livePid: "600001805", defn: "fhd"),
        YspChannel(id: "cctv11", name: "CCTV11戏曲", cnlid: "2027248701", livePid: "600001806", defn: "fhd"),
        YspChannel(id: "cctv12", name: "CCTV12社会与法", cnlid: "2027248801", livePid: "600001807", defn: "fhd"),
        YspChannel(id: "cctv13", name: "CCTV13新闻", cnlid: "2029797201", livePid: "600001811", defn: "fhd"),
        YspChannel(id: "cctv14", name: "CCTV14少儿", cnlid: "2027248901", livePid: "600001809", defn: "fhd"),
        YspChannel(id: "cctv15", name: "CCTV15音乐", cnlid: "2027249001", livePid: "600001815", defn: "fhd"),
        YspChannel(id: "cctv16", name: "CCTV16奥林匹克", cnlid: "2027249101", livePid: "600098637", defn: "fhd"),
        YspChannel(id: "cctv164k", name: "CCTV16 4K", cnlid: "2027249301", livePid: "600099502", defn: "fhd"),
        YspChannel(id: "cctv17", name: "CCTV17农业农村", cnlid: "2027249401", livePid: "600001810", defn: "fhd"),
        YspChannel(id: "cctv4k", name: "CCTV4K超高清", cnlid: "2029810301", livePid: "600002264", defn: "fhd"),
        YspChannel(id: "cctv8k", name: "CCTV8K超高清", cnlid: "2026774101", livePid: "600156816", defn: "fhd"),
        YspChannel(id: "cgtn", name: "CGTN", cnlid: "2024181701", livePid: "600014550", defn: "fhd"),
        YspChannel(id: "cgtnfy", name: "CGTN法语", cnlid: "2024181801", livePid: "600084704", defn: "fhd"),
        YspChannel(id: "cgtney", name: "CGTN俄语", cnlid: "2024181901", livePid: "600084758", defn: "fhd"),
        YspChannel(id: "cgtnalby", name: "CGTN阿拉伯语", cnlid: "2024182001", livePid: "600084782", defn: "fhd"),
        YspChannel(id: "cgtnxby", name: "CGTN西班牙语", cnlid: "2024182101", livePid: "600084744", defn: "fhd"),
        YspChannel(id: "cgtnwyjl", name: "CGTN纪录", cnlid: "2024182301", livePid: "600084781", defn: "fhd"),
        YspChannel(id: "cctvfyjc", name: "CCTV风云剧场", cnlid: "2025637103", livePid: "600099658", defn: "shd"),
        YspChannel(id: "cctvdyjc", name: "CCTV第一剧场", cnlid: "2026874203", livePid: "600099655", defn: "shd"),
        YspChannel(id: "cctvhjjc", name: "CCTV怀旧剧场", cnlid: "2026874303", livePid: "600099620", defn: "shd"),
        YspChannel(id: "bjws", name: "北京卫视", cnlid: "2024052703", livePid: "600002309", defn: "fhd"),
        YspChannel(id: "jsws", name: "江苏卫视", cnlid: "2024171103", livePid: "600002521", defn: "fhd"),
        YspChannel(id: "dfws", name: "东方卫视", cnlid: "2024054503", livePid: "600002483", defn: "fhd"),
        YspChannel(id: "zjws", name: "浙江卫视", cnlid: "2024054703", livePid: "600002520", defn: "fhd"),
        YspChannel(id: "hnws", name: "湖南卫视", cnlid: "2024054803", livePid: "600002475", defn: "fhd"),
        YspChannel(id: "hbws", name: "湖北卫视", cnlid: "2024171203", livePid: "600002508", defn: "fhd"),
        YspChannel(id: "gdws", name: "广东卫视", cnlid: "2024060903", livePid: "600002485", defn: "fhd"),
        YspChannel(id: "gxws", name: "广西卫视", cnlid: "2024060703", livePid: "600002509", defn: "fhd"),
        YspChannel(id: "hljws", name: "黑龙江卫视", cnlid: "2029797003", livePid: "600002498", defn: "fhd"),
        YspChannel(id: "hnws2", name: "海南卫视", cnlid: "2024055603", livePid: "600002506", defn: "fhd"),
        YspChannel(id: "cqws", name: "重庆卫视", cnlid: "2024061103", livePid: "600002531", defn: "fhd"),
        YspChannel(id: "szws", name: "深圳卫视", cnlid: "2024061303", livePid: "600002481", defn: "fhd"),
        YspChannel(id: "scws", name: "四川卫视", cnlid: "2024061403", livePid: "600002516", defn: "fhd"),
        YspChannel(id: "henanws", name: "河南卫视", cnlid: "2029797303", livePid: "600002525", defn: "fhd"),
        YspChannel(id: "fjdnhz", name: "东南卫视", cnlid: "2024061503", livePid: "600002484", defn: "fhd"),
        YspChannel(id: "gzhws", name: "贵州卫视", cnlid: "2024061603", livePid: "600002490", defn: "fhd"),
        YspChannel(id: "jxws", name: "江西卫视", cnlid: "2024061703", livePid: "600002503", defn: "fhd"),
        YspChannel(id: "lnws", name: "辽宁卫视", cnlid: "2024171303", livePid: "600002505", defn: "fhd"),
        YspChannel(id: "ahws", name: "安徽卫视", cnlid: "2024171403", livePid: "600002532", defn: "fhd"),
        YspChannel(id: "hbws2", name: "河北卫视", cnlid: "2024171503", livePid: "600002493", defn: "fhd"),
        YspChannel(id: "sdws", name: "山东卫视", cnlid: "2029787903", livePid: "600002513", defn: "fhd"),
        YspChannel(id: "tjws", name: "天津卫视", cnlid: "2019927003", livePid: "600152137", defn: "fhd"),
        YspChannel(id: "jlws", name: "吉林卫视", cnlid: "2025561503", livePid: "600190405", defn: "fhd"),
        YspChannel(id: "shanxiws", name: "陕西卫视", cnlid: "2029795103", livePid: "600190400", defn: "fhd"),
        YspChannel(id: "nxws", name: "宁夏卫视", cnlid: "2025608503", livePid: "600190737", defn: "fhd"),
        YspChannel(id: "nmgws", name: "内蒙古卫视", cnlid: "2025561203", livePid: "600190401", defn: "fhd"),
        YspChannel(id: "ynws", name: "云南卫视", cnlid: "2025561303", livePid: "600190402", defn: "fhd"),
        YspChannel(id: "shanxiws2", name: "山西卫视", cnlid: "2025560803", livePid: "600190407", defn: "fhd"),
        YspChannel(id: "qhws", name: "青海卫视", cnlid: "2025559103", livePid: "600190406", defn: "fhd"),
        YspChannel(id: "xzws", name: "西藏卫视", cnlid: "2025558003", livePid: "600190403", defn: "fhd"),
        YspChannel(id: "cetv1", name: "CETV1", cnlid: "2022823801", livePid: "600171827", defn: "fhd"),
        YspChannel(id: "gxpd", name: "国学频道", cnlid: "2029360403", livePid: "600213139", defn: "fhd"),
        YspChannel(id: "xjws", name: "新疆卫视", cnlid: "2019927403", livePid: "600152138", defn: "fhd"),
    ]

    static let byId: [String: YspChannel] = Dictionary(
        uniqueKeysWithValues: all.map { ($0.id, $0) }
    )
}
