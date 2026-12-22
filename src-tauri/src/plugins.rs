use reqwest::redirect::Policy;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;
use tokio::time::Instant;

pub(crate) const MAX_MANIFEST_BYTES: usize = 256 * 1024;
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

/// Parses `raw` with `reqwest::Url`, enforcing `https://`, no userinfo,
/// a valid public hostname (normalizing numeric/hex/octal host forms like
/// `127.1` or `0x7f.1` and rejecting them as IP literals), and a non-zero port.
pub fn parse_public_https_url(raw: &str) -> Result<(Url, String, u16), String> {
    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed).map_err(|_| "Invalid plugin URL".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Only https:// URLs are allowed for plugins".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Userinfo is not allowed in plugin URLs".to_string());
    }
    let host_raw = parsed
        .host_str()
        .ok_or_else(|| "Missing host in plugin URL".to_string())?;
    let host = host_raw.to_ascii_lowercase();
    let port = parsed.port().unwrap_or(443);
    if port == 0 {
        return Err("Invalid port in plugin URL".to_string());
    }
    validate_public_hostname(&host)?;
    Ok((parsed, host, port))
}

pub fn extract_host_and_port_from_https_url(raw: &str) -> Result<(String, u16), String> {
    parse_public_https_url(raw).map(|(_, host, port)| (host, port))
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

/// Validates that a DNS resolution returned at least one address and that
/// **every** returned address is a public unicast IP (rejects mixed answers).
pub fn validate_resolved_addrs(host: &str, addrs: Vec<SocketAddr>) -> Result<Vec<SocketAddr>, String> {
    if addrs.is_empty() {
        return Err(format!("DNS returned no addresses for '{host}'"));
    }
    for addr in &addrs {
        if !is_public_unicast_ip(addr.ip()) {
            return Err(format!("Blocked non-public IP resolved for '{host}'"));
        }
    }
    Ok(addrs)
}

async fn resolve_and_validate_host(host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("DNS resolution failed for '{host}': {e}"))?
        .collect();
    validate_resolved_addrs(host, addrs)
}

pub(crate) struct PublicFetchResult {
    pub status: u16,
    pub ok: bool,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}

enum HopOutcome {
    Redirect(String),
    Response(PublicFetchResult),
}

struct BodyAccumulator {
    max_bytes: usize,
    label: String,
    buf: Vec<u8>,
}

impl BodyAccumulator {
    fn new(content_length: Option<u64>, max_bytes: usize, label: &str) -> Result<Self, String> {
        if let Some(len) = content_length {
            if len > max_bytes as u64 {
                return Err(format!("{label} exceeds {max_bytes} byte limit"));
            }
        }
        Ok(Self {
            max_bytes,
            label: label.to_string(),
            buf: Vec::new(),
        })
    }

    fn push_chunk(&mut self, chunk: &[u8]) -> Result<(), String> {
        if self.buf.len().saturating_add(chunk.len()) > self.max_bytes {
            return Err(format!("{} exceeds {} byte limit", self.label, self.max_bytes));
        }
        self.buf.extend_from_slice(chunk);
        Ok(())
    }

    fn finish(self) -> Vec<u8> {
        self.buf
    }
}

async fn read_body_with_limit(
    resp: &mut reqwest::Response,
    max_bytes: usize,
    deadline: Instant,
    label: &str,
) -> Result<Vec<u8>, String> {
    let mut acc = BodyAccumulator::new(resp.content_length(), max_bytes, label)?;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(format!("{label} timed out"));
        }
        let chunk_opt = tokio::time::timeout(remaining, resp.chunk())
            .await
            .map_err(|_| format!("{label} timed out"))?
            .map_err(|e| format!("Failed reading {label}: {e}"))?;
        let Some(chunk) = chunk_opt else {
            break;
        };
        acc.push_chunk(&chunk)?;
    }
    Ok(acc.finish())
}

async fn fetch_public_https_loop<R, RFut, S, SFut>(
    initial_url: &str,
    allowed_hosts: Option<&[String]>,
    total_timeout: Duration,
    label: &str,
    mut resolve_fn: R,
    mut send_fn: S,
) -> Result<PublicFetchResult, String>
where
    R: FnMut(String, u16) -> RFut,
    RFut: Future<Output = Result<Vec<SocketAddr>, String>>,
    S: FnMut(Url, String, u16, Vec<SocketAddr>, usize, Duration) -> SFut,
    SFut: Future<Output = Result<HopOutcome, String>>,
{
    let deadline = Instant::now() + total_timeout;
    let mut current_url_str = initial_url.trim().to_string();
    let mut hops = 0usize;

    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(format!("{label} timed out"));
        }

        let (parsed_url, host, port) = parse_public_https_url(&current_url_str)?;
        if let Some(allowed) = allowed_hosts {
            if !allowed.iter().any(|a| a == &host) {
                return Err(format!("Host '{host}' is not in plugin declared hosts"));
            }
        }

        let checked_addrs = tokio::time::timeout(remaining, resolve_fn(host.clone(), port))
            .await
            .map_err(|_| format!("{label} timed out"))??;
        let checked_addrs = validate_resolved_addrs(&host, checked_addrs)?;

        let remaining_after_dns = deadline.saturating_duration_since(Instant::now());
        if remaining_after_dns.is_zero() {
            return Err(format!("{label} timed out"));
        }

        match send_fn(
            parsed_url.clone(),
            host,
            port,
            checked_addrs,
            hops,
            remaining_after_dns,
        )
        .await?
        {
            HopOutcome::Redirect(location) => {
                hops += 1;
                if hops > MAX_REDIRECTS {
                    return Err(format!("Too many redirects in {label}"));
                }
                let next_url = parsed_url
                    .join(location.trim())
                    .map_err(|_| format!("Invalid redirect URL in {label}"))?;
                current_url_str = next_url.to_string();
                continue;
            }
            HopOutcome::Response(res) => return Ok(res),
        }
    }
}

/// Shared public-network HTTPS fetcher used by plugin manifest downloads,
/// plugin script downloads, and `execute_plugin_fetch`.
/// Enforces on every hop: HTTPS only, no userinfo, public hostname validation,
/// optional `allowed_hosts` check (for `execute_plugin_fetch` only), DNS resolution
/// requiring ALL addresses public, pinning ALL validated addresses via
/// `resolve_to_addrs`, `redirect(Policy::none())`, `.no_proxy()`, hop limit,
/// total deadline across hops, and streaming body-size cap.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn fetch_public_https(
    url: &str,
    method: &str,
    headers: &HashMap<String, String>,
    body: Option<&str>,
    allowed_hosts: Option<&[String]>,
    total_timeout: Duration,
    max_bytes: usize,
    label: &str,
) -> Result<PublicFetchResult, String> {
    let deadline = Instant::now() + total_timeout;
    let is_post = method.eq_ignore_ascii_case("POST");

    fetch_public_https_loop(
        url,
        allowed_hosts,
        total_timeout,
        label,
        |host, port| async move { resolve_and_validate_host(&host, port).await },
        |parsed_url, host, _port, checked_addrs, hop, remaining| async move {
            let client = Client::builder()
                .redirect(Policy::none())
                .no_proxy()
                .resolve_to_addrs(&host, &checked_addrs)
                .timeout(remaining)
                .user_agent(format!("QuernWindows/{}", env!("CARGO_PKG_VERSION")))
                .build()
                .map_err(|e| e.to_string())?;

            let mut req = if is_post && hop == 0 {
                client.post(parsed_url.as_str())
            } else {
                client.get(parsed_url.as_str())
            };

            for (k, v) in headers {
                let lower = k.to_ascii_lowercase();
                if matches!(
                    lower.as_str(),
                    "user-agent"
                        | "referer"
                        | "origin"
                        | "accept"
                        | "accept-language"
                        | "range"
                        | "content-type"
                ) {
                    let safe_v: String =
                        v.chars().filter(|c| *c != '\r' && *c != '\n').take(512).collect();
                    req = req.header(k, safe_v);
                }
            }

            if is_post && hop == 0 {
                if let Some(b) = body {
                    req = req.body(b.to_string());
                }
            }

            let mut resp = tokio::time::timeout(remaining, req.send())
                .await
                .map_err(|_| format!("{label} timed out"))?
                .map_err(|e| format!("{label} error: {e}"))?;

            let status = resp.status();
            if status.is_redirection() {
                let loc = resp
                    .headers()
                    .get("location")
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| "Redirect missing Location header".to_string())?;
                return Ok(HopOutcome::Redirect(loc.to_string()));
            }

            let mut resp_headers = HashMap::new();
            for (k, v) in resp.headers() {
                if let Ok(s) = v.to_str() {
                    resp_headers.insert(k.as_str().to_ascii_lowercase(), s.to_string());
                }
            }

            let body_bytes = read_body_with_limit(&mut resp, max_bytes, deadline, label).await?;
            Ok(HopOutcome::Response(PublicFetchResult {
                status: status.as_u16(),
                ok: status.is_success(),
                headers: resp_headers,
                body: body_bytes,
            }))
        },
    )
    .await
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
    raw_url: &str,
    now_ms: u64,
) -> Result<PluginRepository, String> {
    let manifest_url = raw_url.trim().to_string();
    let empty_headers = HashMap::new();
    let res = fetch_public_https(
        &manifest_url,
        "GET",
        &empty_headers,
        None,
        None,
        Duration::from_secs(10),
        MAX_MANIFEST_BYTES,
        "Plugin repository manifest",
    )
    .await?;
    if !res.ok {
        return Err(format!("Repository returned HTTP {}", res.status));
    }
    let bytes = res.body;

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
    script_url: &str,
    expected_sha256: Option<&str>,
) -> Result<String, String> {
    let empty_headers = HashMap::new();
    let res = fetch_public_https(
        script_url,
        "GET",
        &empty_headers,
        None,
        None,
        Duration::from_secs(6),
        MAX_SCRIPT_BYTES,
        "Plugin script",
    )
    .await?;
    if !res.ok {
        return Err(format!("Plugin script returned HTTP {}", res.status));
    }
    let bytes = res.body;
    if let Some(expected) = expected_sha256 {
        let mut hasher = Sha256::new();
        hasher.update(&bytes);
        let actual = format!("{:x}", hasher.finalize());
        if actual != expected.to_ascii_lowercase() {
            return Err("Plugin script SHA-256 verification failed".to_string());
        }
    }
    String::from_utf8(bytes).map_err(|_| "Plugin script is not valid UTF-8".to_string())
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

    let res = fetch_public_https(
        &url,
        &clean_method,
        &headers,
        body.as_deref(),
        Some(&allowed_set),
        Duration::from_secs(5),
        MAX_FETCH_RESPONSE_BYTES,
        "quernFetch",
    )
    .await?;

    let text = String::from_utf8_lossy(&res.body).to_string();
    Ok(PluginFetchResponse {
        status: res.status,
        ok: res.ok,
        body: text,
        headers: res.headers,
    })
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

    #[test]
    fn rejects_numeric_hex_octal_ipv6_and_userinfo_urls() {
        let bad_urls = [
            "http://example.com/manifest.json",
            "https://127.1/manifest.json",
            "https://0x7f.1/manifest.json",
            "https://0x7f000001/manifest.json",
            "https://2130706433/manifest.json",
            "https://0177.0.0.1/manifest.json",
            "https://192.168.1.10/manifest.json",
            "https://[::1]/manifest.json",
            "https://user:pass@example.com/manifest.json",
            "https://example.com:0/manifest.json",
            "https://localhost/manifest.json",
            "https://router.local/manifest.json",
            "https://app.internal/manifest.json",
            "https://*.example.com/manifest.json",
        ];
        for u in bad_urls {
            assert!(
                parse_public_https_url(u).is_err(),
                "expected URL to be rejected: {u}"
            );
        }
        let (_, host, port) =
            parse_public_https_url("https://Example.COM:8443/path/manifest.json").unwrap();
        assert_eq!(host, "example.com");
        assert_eq!(port, 8443);
    }

    #[test]
    fn validate_resolved_addrs_rejects_mixed_and_empty_and_keeps_all_public() {
        let pub1: SocketAddr = "1.1.1.1:443".parse().unwrap();
        let pub2: SocketAddr = "8.8.8.8:443".parse().unwrap();
        let priv1: SocketAddr = "10.0.0.5:443".parse().unwrap();

        assert!(validate_resolved_addrs("example.com", vec![]).is_err());
        assert!(validate_resolved_addrs("example.com", vec![pub1, priv1]).is_err());
        assert!(validate_resolved_addrs("example.com", vec![priv1, pub2]).is_err());

        let pinned = validate_resolved_addrs("example.com", vec![pub1, pub2]).unwrap();
        assert_eq!(pinned, vec![pub1, pub2]);
    }

    #[tokio::test]
    async fn redirect_to_private_ip_literal_or_dns_is_rejected() {
        let pub_addr: SocketAddr = "93.184.216.34:443".parse().unwrap();

        // Case 1: Redirect to literal private IP URL
        let res_lit = fetch_public_https_loop(
            "https://public.example/manifest.json",
            None,
            Duration::from_secs(5),
            "test",
            |_h, _p| async move { Ok(vec![pub_addr]) },
            |_url, _h, _p, _addrs, hop, _rem| async move {
                if hop == 0 {
                    Ok(HopOutcome::Redirect("https://127.0.0.1/internal".to_string()))
                } else {
                    unreachable!("must not request private IP hop")
                }
            },
        )
        .await;
        assert!(res_lit.is_err());

        // Case 2: Redirect to hostname that resolves to private IP
        let res_dns = fetch_public_https_loop(
            "https://public.example/manifest.json",
            None,
            Duration::from_secs(5),
            "test",
            |h, _p| async move {
                if h == "evil.example" {
                    Ok(vec!["192.168.1.5:443".parse().unwrap()])
                } else {
                    Ok(vec![pub_addr])
                }
            },
            |_url, _h, _p, _addrs, hop, _rem| async move {
                if hop == 0 {
                    Ok(HopOutcome::Redirect("https://evil.example/secret".to_string()))
                } else {
                    unreachable!("must not request private DNS hop")
                }
            },
        )
        .await;
        assert!(res_dns.is_err());
    }

    #[tokio::test]
    async fn redirect_to_http_is_rejected() {
        let pub_addr: SocketAddr = "93.184.216.34:443".parse().unwrap();
        let res = fetch_public_https_loop(
            "https://public.example/manifest.json",
            None,
            Duration::from_secs(5),
            "test",
            |_h, _p| async move { Ok(vec![pub_addr]) },
            |_url, _h, _p, _addrs, hop, _rem| async move {
                if hop == 0 {
                    Ok(HopOutcome::Redirect("http://public.example/downgraded".to_string()))
                } else {
                    unreachable!("must not follow http downgrade")
                }
            },
        )
        .await;
        assert!(res.is_err());
    }

    #[tokio::test]
    async fn relative_redirect_resolves_against_current_url_and_pins_all_addrs() {
        let addrs: Vec<SocketAddr> = vec![
            "1.1.1.1:443".parse().unwrap(),
            "8.8.8.8:443".parse().unwrap(),
        ];
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<(String, usize)>::new()));
        let seen_c = std::sync::Arc::clone(&seen);
        let addrs_c = addrs.clone();

        let res = fetch_public_https_loop(
            "https://cdn.example/repos/start.json",
            None,
            Duration::from_secs(5),
            "test",
            move |_h, _p| {
                let a = addrs_c.clone();
                async move { Ok(a) }
            },
            move |url, _h, _p, pinned, hop, _rem| {
                let s = std::sync::Arc::clone(&seen_c);
                async move {
                    s.lock().unwrap().push((url.to_string(), pinned.len()));
                    if hop == 0 {
                        Ok(HopOutcome::Redirect("../v2/manifest.json".to_string()))
                    } else {
                        Ok(HopOutcome::Response(PublicFetchResult {
                            status: 200,
                            ok: true,
                            headers: HashMap::new(),
                            body: b"ok".to_vec(),
                        }))
                    }
                }
            },
        )
        .await
        .expect("relative redirect should succeed");

        assert_eq!(res.body, b"ok");
        let calls = seen.lock().unwrap().clone();
        assert_eq!(
            calls,
            vec![
                ("https://cdn.example/repos/start.json".to_string(), 2),
                ("https://cdn.example/v2/manifest.json".to_string(), 2),
            ]
        );
    }

    #[tokio::test]
    async fn too_many_redirects_is_rejected() {
        let pub_addr: SocketAddr = "93.184.216.34:443".parse().unwrap();
        let res = fetch_public_https_loop(
            "https://public.example/loop0",
            None,
            Duration::from_secs(5),
            "test",
            |_h, _p| async move { Ok(vec![pub_addr]) },
            |_url, _h, _p, _addrs, hop, _rem| async move {
                Ok(HopOutcome::Redirect(format!("/loop{}", hop + 1)))
            },
        )
        .await;
        assert!(res.is_err());
        assert!(res.err().unwrap().contains("Too many redirects"));
    }

    #[tokio::test]
    async fn allowed_hosts_enforced_only_when_provided() {
        let pub_addr: SocketAddr = "93.184.216.34:443".parse().unwrap();
        let allowed = vec!["declared.example".to_string()];

        // Blocked redirect to undeclared host when allowed_hosts is Some (execute_plugin_fetch)
        let blocked = fetch_public_https_loop(
            "https://declared.example/api",
            Some(&allowed),
            Duration::from_secs(5),
            "test",
            |_h, _p| async move { Ok(vec![pub_addr]) },
            |_url, _h, _p, _addrs, hop, _rem| async move {
                if hop == 0 {
                    Ok(HopOutcome::Redirect("https://other.example/api".to_string()))
                } else {
                    unreachable!("must not follow redirect outside allowed_hosts")
                }
            },
        )
        .await;
        assert!(blocked.is_err());

        // Allowed redirect across valid public hosts when allowed_hosts is None (manifest/script)
        let ok = fetch_public_https_loop(
            "https://repo.example/manifest.json",
            None,
            Duration::from_secs(5),
            "test",
            |_h, _p| async move { Ok(vec![pub_addr]) },
            |_url, _h, _p, _addrs, hop, _rem| async move {
                if hop == 0 {
                    Ok(HopOutcome::Redirect("https://cdn.example/manifest.json".to_string()))
                } else {
                    Ok(HopOutcome::Response(PublicFetchResult {
                        status: 200,
                        ok: true,
                        headers: HashMap::new(),
                        body: b"{}".to_vec(),
                    }))
                }
            },
        )
        .await;
        assert!(ok.is_ok());
    }

    #[test]
    fn body_cap_enforces_exact_limit_content_length_and_streaming_abort() {
        // 1. Exact limit passes (Content-Length == cap)
        let mut exact = BodyAccumulator::new(Some(10), 10, "test").expect("exact cl allowed");
        exact.push_chunk(&[b'a'; 4]).unwrap();
        exact.push_chunk(&[b'b'; 6]).unwrap();
        assert_eq!(exact.finish().len(), 10);

        // 2. Limit + 1 fails (even when Content-Length is within cap, e.g. gzip expansion)
        let mut over = BodyAccumulator::new(Some(10), 10, "test").expect("cl fits");
        over.push_chunk(&[b'a'; 6]).unwrap();
        assert!(over.push_chunk(&[b'b'; 5]).is_err());

        // 3. Oversized Content-Length rejects early before any chunk is read
        assert!(BodyAccumulator::new(Some(11), 10, "test").is_err());

        // 4. Chunked body without Content-Length aborts immediately on overflowing chunk
        let chunks = [&[b'1'; 4][..], &[b'2'; 4][..], &[b'3'; 3][..], &[b'4'; 4][..]];
        let mut chunked = BodyAccumulator::new(None, 10, "test").expect("no cl allowed");
        let mut processed = 0usize;
        let mut aborted = false;
        for ch in chunks {
            processed += 1;
            if chunked.push_chunk(ch).is_err() {
                aborted = true;
                break;
            }
        }
        assert!(aborted);
        assert_eq!(processed, 3, "must abort on chunk 3 without reading chunk 4");
    }
}
