//! 央视频频道表 —— 从 `mac-app/YspChannels.swift` 机械搬运，**不要手改**。
//!
//! 这份是数据不是逻辑：换票请求要带 cnlid 与 livePid，defn 是该频道唯一被接口
//! 接受的清晰度档（报错时接口一律回 25，不会降级重试，所以必须逐频道写死）。

#[allow(dead_code)] // name/cnlid/live_pid/defn 要等换票逻辑迁过来才用得上（见 relay/mod.rs 清单）
pub struct YspChannel {
    /// 中继路径里的名字，对外 URL 为 /ysp/<id>.m3u8
    pub id: &'static str,
    pub name: &'static str,
    pub cnlid: &'static str,
    pub live_pid: &'static str,
    pub defn: &'static str,
}

pub static ALL: &[YspChannel] = &[
    YspChannel { id: "cctv1", name: "CCTV1综合", cnlid: "2024078201", live_pid: "600001859", defn: "fhd" },
    YspChannel { id: "cctv2", name: "CCTV2财经", cnlid: "2024075401", live_pid: "600001800", defn: "fhd" },
    YspChannel { id: "cctv3", name: "CCTV3综艺", cnlid: "2024068501", live_pid: "600001801", defn: "fhd" },
    YspChannel { id: "cctv4", name: "CCTV4中文国际", cnlid: "2029797101", live_pid: "600001814", defn: "fhd" },
    YspChannel { id: "cctv5", name: "CCTV5体育", cnlid: "2024078401", live_pid: "600001818", defn: "fhd" },
    YspChannel { id: "cctv5p", name: "CCTV5+体育赛事", cnlid: "2024078001", live_pid: "600001817", defn: "fhd" },
    YspChannel { id: "cctv6", name: "CCTV6电影", cnlid: "2013693901", live_pid: "600108442", defn: "fhd" },
    YspChannel { id: "cctv7", name: "CCTV7国防军事", cnlid: "2024072001", live_pid: "600004092", defn: "fhd" },
    YspChannel { id: "cctv8", name: "CCTV8电视剧", cnlid: "2029793001", live_pid: "600001803", defn: "fhd" },
    YspChannel { id: "cctv9", name: "CCTV9纪录", cnlid: "2024078601", live_pid: "600004078", defn: "fhd" },
    YspChannel { id: "cctv10", name: "CCTV10科教", cnlid: "2024078701", live_pid: "600001805", defn: "fhd" },
    YspChannel { id: "cctv11", name: "CCTV11戏曲", cnlid: "2027248701", live_pid: "600001806", defn: "fhd" },
    YspChannel { id: "cctv12", name: "CCTV12社会与法", cnlid: "2027248801", live_pid: "600001807", defn: "fhd" },
    YspChannel { id: "cctv13", name: "CCTV13新闻", cnlid: "2029797201", live_pid: "600001811", defn: "fhd" },
    YspChannel { id: "cctv14", name: "CCTV14少儿", cnlid: "2027248901", live_pid: "600001809", defn: "fhd" },
    YspChannel { id: "cctv15", name: "CCTV15音乐", cnlid: "2027249001", live_pid: "600001815", defn: "fhd" },
    YspChannel { id: "cctv16", name: "CCTV16奥林匹克", cnlid: "2027249101", live_pid: "600098637", defn: "fhd" },
    YspChannel { id: "cctv164k", name: "CCTV16 4K", cnlid: "2027249301", live_pid: "600099502", defn: "fhd" },
    YspChannel { id: "cctv17", name: "CCTV17农业农村", cnlid: "2027249401", live_pid: "600001810", defn: "fhd" },
    YspChannel { id: "cctv4k", name: "CCTV4K超高清", cnlid: "2029810301", live_pid: "600002264", defn: "fhd" },
    YspChannel { id: "cctv8k", name: "CCTV8K超高清", cnlid: "2026774101", live_pid: "600156816", defn: "fhd" },
    YspChannel { id: "cgtn", name: "CGTN", cnlid: "2024181701", live_pid: "600014550", defn: "fhd" },
    YspChannel { id: "cgtnfy", name: "CGTN法语", cnlid: "2024181801", live_pid: "600084704", defn: "fhd" },
    YspChannel { id: "cgtney", name: "CGTN俄语", cnlid: "2024181901", live_pid: "600084758", defn: "fhd" },
    YspChannel { id: "cgtnalby", name: "CGTN阿拉伯语", cnlid: "2024182001", live_pid: "600084782", defn: "fhd" },
    YspChannel { id: "cgtnxby", name: "CGTN西班牙语", cnlid: "2024182101", live_pid: "600084744", defn: "fhd" },
    YspChannel { id: "cgtnwyjl", name: "CGTN纪录", cnlid: "2024182301", live_pid: "600084781", defn: "fhd" },
    YspChannel { id: "cctvfyjc", name: "CCTV风云剧场", cnlid: "2025637103", live_pid: "600099658", defn: "shd" },
    YspChannel { id: "cctvdyjc", name: "CCTV第一剧场", cnlid: "2026874203", live_pid: "600099655", defn: "shd" },
    YspChannel { id: "cctvhjjc", name: "CCTV怀旧剧场", cnlid: "2026874303", live_pid: "600099620", defn: "shd" },
    YspChannel { id: "bjws", name: "北京卫视", cnlid: "2024052703", live_pid: "600002309", defn: "fhd" },
    YspChannel { id: "jsws", name: "江苏卫视", cnlid: "2024171103", live_pid: "600002521", defn: "fhd" },
    YspChannel { id: "dfws", name: "东方卫视", cnlid: "2024054503", live_pid: "600002483", defn: "fhd" },
    YspChannel { id: "zjws", name: "浙江卫视", cnlid: "2024054703", live_pid: "600002520", defn: "fhd" },
    YspChannel { id: "hnws", name: "湖南卫视", cnlid: "2024054803", live_pid: "600002475", defn: "fhd" },
    YspChannel { id: "hbws", name: "湖北卫视", cnlid: "2024171203", live_pid: "600002508", defn: "fhd" },
    YspChannel { id: "gdws", name: "广东卫视", cnlid: "2024060903", live_pid: "600002485", defn: "fhd" },
    YspChannel { id: "gxws", name: "广西卫视", cnlid: "2024060703", live_pid: "600002509", defn: "fhd" },
    YspChannel { id: "hljws", name: "黑龙江卫视", cnlid: "2029797003", live_pid: "600002498", defn: "fhd" },
    YspChannel { id: "hnws2", name: "海南卫视", cnlid: "2024055603", live_pid: "600002506", defn: "fhd" },
    YspChannel { id: "cqws", name: "重庆卫视", cnlid: "2024061103", live_pid: "600002531", defn: "fhd" },
    YspChannel { id: "szws", name: "深圳卫视", cnlid: "2024061303", live_pid: "600002481", defn: "fhd" },
    YspChannel { id: "scws", name: "四川卫视", cnlid: "2024061403", live_pid: "600002516", defn: "fhd" },
    YspChannel { id: "henanws", name: "河南卫视", cnlid: "2029797303", live_pid: "600002525", defn: "fhd" },
    YspChannel { id: "fjdnhz", name: "东南卫视", cnlid: "2024061503", live_pid: "600002484", defn: "fhd" },
    YspChannel { id: "gzhws", name: "贵州卫视", cnlid: "2024061603", live_pid: "600002490", defn: "fhd" },
    YspChannel { id: "jxws", name: "江西卫视", cnlid: "2024061703", live_pid: "600002503", defn: "fhd" },
    YspChannel { id: "lnws", name: "辽宁卫视", cnlid: "2024171303", live_pid: "600002505", defn: "fhd" },
    YspChannel { id: "ahws", name: "安徽卫视", cnlid: "2024171403", live_pid: "600002532", defn: "fhd" },
    YspChannel { id: "hbws2", name: "河北卫视", cnlid: "2024171503", live_pid: "600002493", defn: "fhd" },
    YspChannel { id: "sdws", name: "山东卫视", cnlid: "2029787903", live_pid: "600002513", defn: "fhd" },
    YspChannel { id: "tjws", name: "天津卫视", cnlid: "2019927003", live_pid: "600152137", defn: "fhd" },
    YspChannel { id: "jlws", name: "吉林卫视", cnlid: "2025561503", live_pid: "600190405", defn: "fhd" },
    YspChannel { id: "shanxiws", name: "陕西卫视", cnlid: "2029795103", live_pid: "600190400", defn: "fhd" },
    YspChannel { id: "nxws", name: "宁夏卫视", cnlid: "2025608503", live_pid: "600190737", defn: "fhd" },
    YspChannel { id: "nmgws", name: "内蒙古卫视", cnlid: "2025561203", live_pid: "600190401", defn: "fhd" },
    YspChannel { id: "ynws", name: "云南卫视", cnlid: "2025561303", live_pid: "600190402", defn: "fhd" },
    YspChannel { id: "shanxiws2", name: "山西卫视", cnlid: "2025560803", live_pid: "600190407", defn: "fhd" },
    YspChannel { id: "qhws", name: "青海卫视", cnlid: "2025559103", live_pid: "600190406", defn: "fhd" },
    YspChannel { id: "xzws", name: "西藏卫视", cnlid: "2025558003", live_pid: "600190403", defn: "fhd" },
    YspChannel { id: "cetv1", name: "CETV1", cnlid: "2022823801", live_pid: "600171827", defn: "fhd" },
    YspChannel { id: "gxpd", name: "国学频道", cnlid: "2029360403", live_pid: "600213139", defn: "fhd" },
    YspChannel { id: "xjws", name: "新疆卫视", cnlid: "2019927403", live_pid: "600152138", defn: "fhd" },
];

pub fn by_id(id: &str) -> Option<&'static YspChannel> {
    ALL.iter().find(|c| c.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_unique() {
        let mut seen = std::collections::HashSet::new();
        for c in ALL {
            assert!(seen.insert(c.id), "重复的频道 id: {}", c.id);
        }
    }

    #[test]
    fn lookup() {
        assert_eq!(by_id("cctv1").map(|c| c.name), Some("CCTV1综合"));
        assert!(by_id("nope").is_none());
    }
}
