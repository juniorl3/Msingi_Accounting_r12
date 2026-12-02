// Fiscal provider connection: the API key lives in the operating system's protected store (macOS Keychain, Windows Credential Manager) and is used
// only here. The web view can save it, clear it and ask "is one saved?", but nothing can read it back, and it is sent only to the provider's own host.
// Rules (host, paths, key format, redaction) are in fiscal_rules.rs, which has its own unit tests.
use crate::fiscal_rules as rules;
use serde_json::{json, Map, Value};
use std::time::Duration;

#[cfg(any(target_os = "macos", target_os = "windows"))]
mod store {
    use super::rules::KEY_SERVICE;
    fn entry(provider: &str) -> Result<keyring::Entry, String> { keyring::Entry::new(KEY_SERVICE, provider).map_err(|e| format!("Secure storage error: {e}")) }
    pub fn get(provider: &str) -> Result<Option<String>, String> {
        match entry(provider)?.get_password() { Ok(k) => Ok(Some(k)), Err(keyring::Error::NoEntry) => Ok(None), Err(e) => Err(format!("Could not read the saved key: {e}")) }
    }
    pub fn set(provider: &str, key: &str) -> Result<(), String> { entry(provider)?.set_password(key).map_err(|e| format!("Could not save the key: {e}")) }
    pub fn clear(provider: &str) -> Result<(), String> {
        match entry(provider)?.delete_credential() { Ok(()) | Err(keyring::Error::NoEntry) => Ok(()), Err(e) => Err(format!("Could not remove the key: {e}")) }
    }
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod store {
    const NO: &str = "Protected key storage is only available on macOS and Windows.";
    pub fn get(_: &str) -> Result<Option<String>, String> { Err(NO.into()) }
    pub fn set(_: &str, _: &str) -> Result<(), String> { Err(NO.into()) }
    pub fn clear(_: &str) -> Result<(), String> { Err(NO.into()) }
}

/// Is a key saved? (Never returns the key.)
#[tauri::command]
pub fn fiscal_key_status(provider: String) -> Result<bool, String> { rules::base_for(&provider)?; Ok(store::get(&provider)?.is_some()) }

#[tauri::command]
pub fn fiscal_key_save(provider: String, key: String) -> Result<(), String> {
    rules::base_for(&provider)?;
    let key = rules::check_key(&key)?;
    store::set(&provider, &key)
}

#[tauri::command]
pub fn fiscal_key_clear(provider: String) -> Result<(), String> { rules::base_for(&provider)?; store::clear(&provider) }

/// One HTTPS call to the provider. Returns {"status": <http status>, "body": <json or null>}. A network failure or timeout is an ERROR (not a status),
/// so the caller records the sale as "outcome uncertain" instead of treating it as a refusal. Redirects are never followed, so the key cannot be sent elsewhere.
#[tauri::command]
pub async fn fiscal_http(provider: String, method: String, path: String, query: Option<Map<String, Value>>, body: Option<Value>) -> Result<Value, String> {
    rules::check_method(&method)?;
    let url = rules::full_url(&provider, &path)?;
    let key = store::get(&provider)?.ok_or_else(|| "No API key is saved. Open Settings, TRA fiscalisation and save the key.".to_string())?;
    let client = reqwest::Client::builder().timeout(Duration::from_secs(20)).redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|e| rules::redact(&e.to_string(), &key))?;
    let mut value = reqwest::header::HeaderValue::from_str(&key).map_err(|_| "The saved key has characters that cannot be sent. Save it again.".to_string())?;
    value.set_sensitive(true);
    let mut req = if method == "GET" { client.get(&url) } else { client.post(&url) };
    req = req.header("X-API-Key", value).header(reqwest::header::ACCEPT, "application/json");
    if let Some(q) = query {
        let pairs: Vec<(String, String)> = q.iter().map(|(k, v)| (k.clone(), match v { Value::String(s) => s.clone(), other => other.to_string() })).collect();
        req = req.query(&pairs);
    }
    if method == "POST" { if let Some(b) = body { req = req.json(&b); } }
    let resp = req.send().await.map_err(|e| format!("Could not reach the provider: {}", rules::redact(&e.to_string(), &key)))?;
    let status = resp.status().as_u16();
    let text = resp.text().await.map_err(|e| format!("The provider's answer was cut off: {}", rules::redact(&e.to_string(), &key)))?;
    let body: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    Ok(json!({ "status": status, "body": body }))
}
