// Rules for the fiscal provider connection. Pure (std only) so they are unit-tested on their own: what may be called, and what an API key may look like.
// The key itself never leaves the Rust side: the web view can save, clear and ask whether one exists, but can never read it back.

pub const KEY_SERVICE: &str = "msingi-accounting-fiscal";
const DIGITAX_BASE: &str = "https://api.digitax.tech/tz/v1";

/// The only host a provider's key may be sent to. Anything else is refused, whatever the web view asks for.
pub fn base_for(provider: &str) -> Result<&'static str, String> {
    match provider { "digitax" => Ok(DIGITAX_BASE), _ => Err(format!("Unknown fiscal provider: {provider}")) }
}
pub fn check_method(m: &str) -> Result<(), String> {
    if m == "GET" || m == "POST" { Ok(()) } else { Err(format!("Method not allowed: {m}")) }
}
/// A request path such as "/invoices" or "/invoices/abc-123/detailed": no query string, no host, no traversal.
pub fn check_path(p: &str) -> Result<(), String> {
    let ok = p.starts_with('/') && p.len() <= 200 && !p.contains("..") && !p.contains("//")
        && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.'));
    if ok { Ok(()) } else { Err("That request path is not allowed.".into()) }
}
pub fn full_url(provider: &str, path: &str) -> Result<String, String> {
    check_path(path)?;
    Ok(format!("{}{}", base_for(provider)?, path))
}
/// Trims and checks an API key before it is stored: visible ASCII only, no spaces, a sensible length.
pub fn check_key(k: &str) -> Result<String, String> {
    let k = k.trim();
    if k.len() < 8 || k.len() > 512 { return Err("That does not look like an API key (wrong length).".into()); }
    if !k.chars().all(|c| c.is_ascii_graphic()) { return Err("An API key has no spaces or special characters. Copy it again.".into()); }
    Ok(k.to_string())
}
/// Removes the key from any text before it can be shown or logged.
pub fn redact(text: &str, key: &str) -> String {
    if key.is_empty() { text.to_string() } else { text.replace(key, "[key hidden]") }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn only_the_provider_host_is_ever_used() {
        assert_eq!(full_url("digitax", "/invoices").unwrap(), "https://api.digitax.tech/tz/v1/invoices");
        assert_eq!(full_url("digitax", "/invoices/ab-1/detailed").unwrap(), "https://api.digitax.tech/tz/v1/invoices/ab-1/detailed");
        assert!(full_url("other", "/invoices").is_err());
    }
    #[test] fn paths_cannot_escape_or_redirect() {
        for bad in ["invoices", "/../x", "/a//b", "https://evil.example/x", "/a?b=1", "/a#b", "/a b", "/a\\b", "/@evil", ""] { assert!(check_path(bad).is_err(), "{bad}"); }
        assert!(check_path(&format!("/{}", "a".repeat(250))).is_err());
    }
    #[test] fn methods_are_limited() { assert!(check_method("GET").is_ok()); assert!(check_method("POST").is_ok()); for m in ["DELETE", "PUT", "get", ""] { assert!(check_method(m).is_err()); } }
    #[test] fn keys_are_checked_and_trimmed() {
        assert_eq!(check_key("  abcd1234efgh \n").unwrap(), "abcd1234efgh");
        for bad in ["short", "has space inside1", "tab\tinside12345", "ключ-не-ascii-123", &"x".repeat(513)] { assert!(check_key(bad).is_err(), "{bad}"); }
    }
    #[test] fn the_key_never_survives_in_text() {
        assert_eq!(redact("error for key SECRET12 at host", "SECRET12"), "error for key [key hidden] at host");
        assert_eq!(redact("nothing", ""), "nothing");
    }
}
