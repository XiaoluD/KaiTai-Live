//! AI 节目管家的原生代理。
//!
//! 为什么不让网页直接 fetch：网页的 origin 是 `http://127.0.0.1:39107`，
//! 打任何第三方 LLM 端点都会撞 CORS（多数服务不回 `Access-Control-Allow-Origin`），
//! 而带 API Key 的预检请求连浏览器缓存都过不去。原生侧发就没有这层限制。
//!
//! 语义与 Swift 版（`main.swift` 的 `case "ai"` / `case "ai-models"`）逐字对齐：
//!   * `ai`        → POST `{base}/chat/completions`，回 `{text}`（原样字符串，不解析）
//!   * `ai-models` → GET  `{base}/models`，回 `{models: [id...]}`（已排序）
//! 错误一律走 `Err(String)`，内容照 Swift 的文案，网页侧直接 toast 出去。

use serde_json::{json, Value};
use std::time::Duration;

/// 拼 endpoint。注意「是否已有尾部斜杠」两种都要处理 —— 用户会把
/// `https://api.xxx.com/v1` 和 `https://api.xxx.com/v1/` 都填进来。
fn join(base: &str, tail: &str) -> Result<String, String> {
    let b = base.trim();
    if b.is_empty() {
        return Err("接口地址无效".into());
    }
    // 只做字符串拼接，不做 URL 规范化：Swift 版用 URLComponents 会顺手把
    // 查询串丢掉，而有些聚合网关就是靠查询串区分租户的。
    let sep = if b.ends_with('/') { "" } else { "/" };
    let url = format!("{b}{sep}{tail}");
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("接口地址无效".into());
    }
    Ok(url)
}

pub fn chat(url: &str, api_key: &str, payload: &Value) -> Result<Value, String> {
    let endpoint = join(url, "chat/completions")?;
    let body = serde_json::to_string(payload).map_err(|_| "payload 序列化失败".to_string())?;

    let mut req = ureq::post(&endpoint)
        .timeout(Duration::from_secs(120))
        .set("Content-Type", "application/json");
    if !api_key.is_empty() {
        req = req.set("Authorization", &format!("Bearer {api_key}"));
    }

    match req.send_string(&body) {
        Ok(resp) => {
            let text = resp.into_string().map_err(|e| e.to_string())?;
            Ok(json!({ "text": text }))
        }
        // ureq 把 4xx/5xx 当 Err(Status)，这里要还原成 Swift 的
        // 「HTTP <code> <前 500 字节正文>」—— 那句正文通常就是服务端的错误说明。
        Err(ureq::Error::Status(code, resp)) => {
            let raw = resp.into_string().unwrap_or_default();
            let detail: String = raw.chars().take(500).collect();
            Err(format!("HTTP {code} {detail}"))
        }
        Err(e) => Err(e.to_string()),
    }
}

pub fn models(url: &str, api_key: &str) -> Result<Value, String> {
    let endpoint = join(url, "models")?;
    let mut req = ureq::get(&endpoint).timeout(Duration::from_secs(20));
    if !api_key.is_empty() {
        req = req.set("Authorization", &format!("Bearer {api_key}"));
    }

    match req.call() {
        Ok(resp) => {
            let raw = resp.into_string().map_err(|e| e.to_string())?;
            let parsed: Value = serde_json::from_str(&raw).map_err(|_| "响应异常".to_string())?;
            let mut ids: Vec<String> = parsed
                .get("data")
                .and_then(|d| d.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|it| it.get("id").and_then(|v| v.as_str()).map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            ids.sort();
            Ok(json!({ "models": ids }))
        }
        Err(ureq::Error::Status(code, _)) => Err(format!("HTTP {code}（检查地址/Key）")),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::join;

    #[test]
    fn join_handles_trailing_slash() {
        assert_eq!(join("https://a.com/v1", "models").unwrap(), "https://a.com/v1/models");
        assert_eq!(join("https://a.com/v1/", "models").unwrap(), "https://a.com/v1/models");
    }

    #[test]
    fn join_rejects_junk() {
        assert!(join("", "models").is_err());
        assert!(join("ftp://a.com", "models").is_err());
    }
}
