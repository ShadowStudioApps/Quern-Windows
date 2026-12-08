use reqwest::redirect::Policy;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

const MAX_MANIFEST_BYTES: usize = 256 * 1024;
const MAX_SCRIPT_BYTES: usize = 512 * 1024;
const MAX_PLUGINS_PER_REPO: usize = 50;
const MAX_HOSTS_PER_PLUGIN: usize = 10;
const MAX_FETCH_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const MAX_FETCH_POST_BYTES: usize = 64 * 1024;
const MAX_REDIRECTS: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginItem {
    pub id: String,
    pub name: String,
    pub version: String,
    pub script_url: String,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub types: Vec<String>,
    #[serde(default)]
    pub hosts: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub order: usize,
    #[serde(default)]
    pub consecutive_failures: u32,
    #[serde(default)]
    pub auto_disabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginRepository {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    pub manifest_url: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub order: usize,
    #[serde(default)]
    pub accepted_at: Option<u64>,
    #[serde(default)]
    pub updated_at: u64,
    #[serde(default)]
    pub plugins: Vec<PluginItem>,
    #[serde(default)]
    pub unresolved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginFetchResponse {
    pub status: u16,
    pub ok: bool,
    pub body: String,
    pub headers: HashMap<String, String>,
}

fn default_true() -> bool {
    true
}

fn is_valid_id(id: &str) -> bool {
    let len = id.len();
    (2..=64).contains(&len)
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-'))
}

pub fn extract_host_and_port_from_https_url(raw: &str) -> Result<(String, u16), String> {
    let trimmed = raw.trim();
    if !trimmed.starts_with("https://") {
        return Err("Only https:// URLs are allowed for plugins".to_string());
    }
    let after_scheme = &trimmed["https://".len()..];
    let authority = after_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default();
    if authority.is_empty() || authority.contains('@') {
        return Err("Invalid plugin URL authority".to_string());
    }
    if authority.starts_with('[') {
        return Err("IPv6 literals are not allowed for plugins".to_string());
    }
    let mut parts = authority.split(':');
    let host = parts.next().unwrap_or_default().to_ascii_lowercase();
    let port = match parts.next() {
        Some(p) => p
            .parse::<u16>()
            .ok()
            .filter(|n| *n > 0)
            .ok_or_else(|| "Invalid port in plugin URL".to_string())?,
        None => 443,
    };
    if parts.next().is_some() {
        return Err("Invalid plugin URL authority".to_string());
    }
    validate_public_hostname(&host)?;
    Ok((host, port))
}

pub fn extract_host_from_https_url(raw: &str) -> Result<String, String> {
    extract_host_and_port_from_https_url(raw).map(|(host, _)| host)
}

pub fn is_public_unicast_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _d] = ip.octets();
    if ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_unspecified()
    {
        return false;
    }
    // 0.0.0.0/8 ("this network")
    if a == 0 {
        return false;
    }
    // CGNAT 100.64.0.0/10
    if a == 100 && (b & 0b1100_0000) == 64 {
        return false;
    }
    // IETF protocol assignments / documentation / benchmarking / reserved
    if (a == 192 && b == 0 && c == 0)
        || (a == 192 && b == 0 && c == 2)
        || (a == 198 && (b == 18 || b == 19))
        || (a == 198 && b == 51 && c == 100)
        || (a == 203 && b == 0 && c == 113)
        || a >= 240
    {
        return false;
    }
    true
}

pub fn is_public_unicast_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_public_unicast_ipv4(v4);
    }
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    let segs = ip.segments();
    // Unique-local fc00::/7
    if (segs[0] & 0xfe00) == 0xfc00 {
        return false;
    }
    // Link-local fe80::/10
    if (segs[0] & 0xffc0) == 0xfe80 {
        return false;
    }
    // Documentation 2001:db8::/32
    if segs[0] == 0x2001 && segs[1] == 0x0db8 {
        return false;
    }
    true
}

pub fn is_public_unicast_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_unicast_ipv4(v4),
        IpAddr::V6(v6) => is_public_unicast_ipv6(v6),
    }
}

async fn resolve_and_validate_host(host: &str, port: u16) -> Result<SocketAddr, String> {
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("DNS resolution failed for '{host}': {e}"))?
        .collect();
    if addrs.is_empty() {
        return Err(format!("DNS returned no addresses for '{host}'"));
    }
    for addr in &addrs {
        if !is_public_unicast_ip(addr.ip()) {
            return Err(format!("Blocked non-public IP resolved for '{host}'"));
        }
    }
    Ok(addrs[0])
}

pub fn validate_public_hostname(host: &str) -> Result<(), String> {
    let h = host.trim().to_ascii_lowercase();
    if h.is_empty() || h.contains('*') || h.contains(' ') || !h.contains('.') {
        return Err(format!("Invalid public hostname: {host}"));
    }
    if h.parse::<IpAddr>().is_ok() {
        return Err(format!("IP literals are not allowed: {host}"));
    }
    let blocked_suffixes = [
        ".localhost",
        ".local",
        ".localdomain",
        ".internal",
        ".lan",
        ".home",
        ".home.arpa",
        ".corp",
        ".intranet",
    ];
    if h == "localhost" || blocked_suffixes.iter().any(|s| h.ends_with(s)) {
        return Err(format!("Local/private hostnames are not allowed: {host}"));
    }
    if !h
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '-'))
    {
        return Err(format!("Invalid characters in hostname: {host}"));
    }
    Ok(())
}

pub async fn fetch_and_validate_repo_manifest(
    client: &Client,
    raw_url: &str,
    now_ms: u64,
) -> Result<PluginRepository, String> {
    let manifest_url = raw_url.trim().to_string();
    extract_host_from_https_url(&manifest_url)?;

    let resp = client
        .get(&manifest_url)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Failed to reach plugin repository: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Repository returned HTTP {}", resp.status()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading manifest body: {e}"))?;
    if bytes.len() > MAX_MANIFEST_BYTES {
        return Err("Plugin repository manifest exceeds 256 KB limit".to_string());
    }

    let root: Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid repository JSON: {e}"))?;
    let format_version = root["formatVersion"].as_u64().unwrap_or(0);
    if format_version != 1 {
        return Err(format!("Unsupported plugin repository formatVersion: {format_version}"));
    }

    let id = root["id"].as_str().unwrap_or_default().trim().to_string();
    if !is_valid_id(&id) {
        return Err("Invalid repository id (must be 2-64 chars: a-z, 0-9, ., _, -)".to_string());
    }
    let name = root["name"].as_str().unwrap_or_default().trim().to_string();
    if name.is_empty() || name.len() > 80 {
        return Err("Repository name must be 1-80 characters".to_string());
    }
    let version = root["version"].as_str().unwrap_or("1.0.0").trim().to_string();
    if version.is_empty() || version.len() > 32 {
        return Err("Repository version must be 1-32 characters".to_string());
    }
    let description = root["description"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .chars()
        .take(280)
        .collect::<String>();

    let raw_plugins = root["plugins"]
        .as_array()
        .ok_or("Repository manifest missing plugins array")?;
    if raw_plugins.len() > MAX_PLUGINS_PER_REPO {
        return Err(format!("Repository exceeds max {MAX_PLUGINS_PER_REPO} plugins"));
    }

    let mut plugins = Vec::new();
    for (idx, p) in raw_plugins.iter().enumerate() {
        let pid = p["id"].as_str().unwrap_or_default().trim().to_string();
        if !is_valid_id(&pid) {
            return Err(format!("Invalid plugin id at index {idx}"));
        }
        let pname = p["name"].as_str().unwrap_or_default().trim().to_string();
        if pname.is_empty() || pname.len() > 80 {
            return Err(format!("Invalid plugin name for {pid}"));
        }
        let pver = p["version"].as_str().unwrap_or("1.0.0").trim().to_string();
        let script_url = p["scriptUrl"].as_str().unwrap_or_default().trim().to_string();
        extract_host_from_https_url(&script_url)?;

        let sha256 = p["sha256"]
            .as_str()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());
        if let Some(ref hash) = sha256 {
            if hash.len() != 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err(format!("Invalid sha256 hash for plugin {pid}"));
            }
        }

        let types: Vec<String> = p["types"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str())
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| s == "movie" || s == "series")
                    .collect()
            })
            .unwrap_or_default();
        if types.is_empty() {
            return Err(format!("Plugin {pid} must declare movie and/or series types"));
        }

        let hosts: Vec<String> = p["hosts"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(|s| s.trim().to_ascii_lowercase()))
                    .collect()
            })
            .unwrap_or_default();
        if hosts.len() > MAX_HOSTS_PER_PLUGIN {
            return Err(format!("Plugin {pid} declares more than {MAX_HOSTS_PER_PLUGIN} hosts"));
        }
        for h in &hosts {
            validate_public_hostname(h)?;
        }

        plugins.push(PluginItem {
            id: pid,
            name: pname,
            version: pver,
            script_url,
            sha256,
            types,
            hosts,
            enabled: true,
            order: idx,
            consecutive_failures: 0,
            auto_disabled: false,
        });
    }

    Ok(PluginRepository {
        id,
        name,
        version,
        description,
        manifest_url,
        enabled: true,
        order: 0,
        accepted_at: Some(now_ms),
        updated_at: now_ms,
        plugins,
        unresolved: false,
    })
}

pub async fn fetch_plugin_script(
    client: &Client,
    script_url: &str,
    expected_sha256: Option<&str>,
) -> Result<String, String> {
    extract_host_from_https_url(script_url)?;
    let resp = client
        .get(script_url)
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .map_err(|e| format!("Failed to fetch plugin script: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Plugin script returned HTTP {}", resp.status()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading plugin script: {e}"))?;
    if bytes.len() > MAX_SCRIPT_BYTES {
        return Err("Plugin script exceeds 512 KB limit".to_string());
    }
    if let Some(expected) = expected_sha256 {
        let mut hasher = Sha256::new();
        hasher.update(&bytes);
        let actual = format!("{:x}", hasher.finalize());
        if actual != expected.to_ascii_lowercase() {
            return Err("Plugin script SHA-256 verification failed".to_string());
        }
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| "Plugin script is not valid UTF-8".to_string())
}

pub async fn execute_plugin_fetch(
    url: String,
    method: String,
    headers: HashMap<String, String>,
    body: Option<String>,
    allowed_hosts: Vec<String>,
) -> Result<PluginFetchResponse, String> {
    let clean_method = method.trim().to_ascii_uppercase();
    if clean_method != "GET" && clean_method != "POST" {
        return Err("Only GET and POST are allowed in quernFetch".to_string());
    }
    if let Some(ref b) = body {
        if b.len() > MAX_FETCH_POST_BYTES {
            return Err("POST body exceeds 64 KB limit".to_string());
        }
    }

    let allowed_set: Vec<String> = allowed_hosts
        .into_iter()
        .map(|h| h.trim().to_ascii_lowercase())
        .collect();

    let mut current_url = url.trim().to_string();
    let mut hops = 0usize;

    loop {
        let (host, port) = extract_host_and_port_from_https_url(&current_url)?;
        if !allowed_set.iter().any(|a| a == &host) {
            return Err(format!("Host '{host}' is not in plugin declared hosts"));
        }

        // Resolve DNS once, validate every IP is public unicast, and pin the checked SocketAddr
        // so reqwest never performs a second DNS lookup (prevents DNS rebinding / SSRF).
        let checked_addr = resolve_and_validate_host(&host, port).await?;
        let client = Client::builder()
            .redirect(Policy::none())
            .resolve(&host, checked_addr)
            .timeout(Duration::from_secs(5))
            .user_agent(format!("QuernWindows/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| e.to_string())?;

        let mut req = if clean_method == "POST" && hops == 0 {
            client.post(&current_url)
        } else {
            client.get(&current_url)
        };

        for (k, v) in &headers {
            let lower = k.to_ascii_lowercase();
            if matches!(
                lower.as_str(),
                "user-agent" | "referer" | "origin" | "accept" | "accept-language" | "range" | "content-type"
            ) {
                let safe_v: String = v.chars().filter(|c| *c != '\r' && *c != '\n').take(512).collect();
                req = req.header(k, safe_v);
            }
        }

        if clean_method == "POST" && hops == 0 {
            if let Some(ref b) = body {
                req = req.body(b.clone());
            }
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("quernFetch error: {e}"))?;

        let status = resp.status();
        if status.is_redirection() {
            hops += 1;
            if hops > MAX_REDIRECTS {
                return Err("Too many redirects in quernFetch".to_string());
            }
            let loc = resp
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or("Redirect missing Location header")?;
            current_url = loc.to_string();
            continue;
        }

        let mut resp_headers = HashMap::new();
        for (k, v) in resp.headers() {
            if let Ok(s) = v.to_str() {
                resp_headers.insert(k.as_str().to_ascii_lowercase(), s.to_string());
            }
        }

        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("quernFetch read error: {e}"))?;
        if bytes.len() > MAX_FETCH_RESPONSE_BYTES {
            return Err("quernFetch response exceeds 2 MB cap".to_string());
        }
        let text = String::from_utf8_lossy(&bytes).to_string();

        return Ok(PluginFetchResponse {
            status: status.as_u16(),
            ok: status.is_success(),
            body: text,
            headers: resp_headers,
        });
    }
}

#[cfg(test)]
mod ip_classifier_tests {
    use super::*;
    use std::str::FromStr;

    fn is_pub(s: &str) -> bool {
        is_public_unicast_ip(IpAddr::from_str(s).expect("valid ip"))
    }

    #[test]
    fn rejects_private_loopback_link_local_cgnat_multicast_and_ula() {
        // Loopback
        assert!(!is_pub("127.0.0.1"));
        assert!(!is_pub("127.255.255.254"));
        assert!(!is_pub("::1"));
        // Private IPv4 (RFC 1918)
        assert!(!is_pub("10.0.0.1"));
        assert!(!is_pub("172.16.0.1"));
        assert!(!is_pub("172.31.255.254"));
        assert!(!is_pub("192.168.1.1"));
        // Link-local
        assert!(!is_pub("169.254.169.254"));
        assert!(!is_pub("fe80::1"));
        // CGNAT (100.64.0.0/10)
        assert!(!is_pub("100.64.0.1"));
        assert!(!is_pub("100.127.255.254"));
        // Unique-local IPv6 (fc00::/7)
        assert!(!is_pub("fc00::1"));
        assert!(!is_pub("fd12:3456:789a::1"));
        // Unspecified & multicast
        assert!(!is_pub("0.0.0.0"));
        assert!(!is_pub("::"));
        assert!(!is_pub("224.0.0.1"));
        assert!(!is_pub("ff02::1"));
        // IPv4-mapped IPv6 private/loopback
        assert!(!is_pub("::ffff:127.0.0.1"));
        assert!(!is_pub("::ffff:192.168.1.10"));
        assert!(!is_pub("::ffff:100.64.0.5"));
    }

    #[test]
    fn accepts_public_unicast_addresses() {
        assert!(is_pub("1.1.1.1"));
        assert!(is_pub("8.8.8.8"));
        assert!(is_pub("93.184.216.34"));
        assert!(is_pub("100.63.255.254"));
        assert!(is_pub("100.128.0.1"));
        assert!(is_pub("2606:4700:4700::1111"));
        assert!(is_pub("::ffff:1.1.1.1"));
    }
}
