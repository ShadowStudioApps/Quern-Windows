use crate::account::{dpapi_protect_string, dpapi_unprotect_string};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

pub const TRAKT_BASE_URL: &str = "https://api.trakt.tv";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TraktStoredAuth {
    pub client_id: String,
    pub client_secret: String,
    pub access_token: String,
    pub refresh_token: String,
    #[serde(default)]
    pub expires_at: u64,
    #[serde(default)]
    pub username: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraktPublicStatus {
    pub is_authenticated: bool,
    pub username: Option<String>,
    pub has_client_id: bool,
    pub has_client_secret: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraktDeviceCode {
    pub device_code: String,
    pub user_code: String,
    pub verification_url: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraktPollResult {
    /// "pending" | "authorized" | "slow_down" | "expired" | "denied"
    pub status: String,
    pub auth: TraktPublicStatus,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn trakt_file_path(config_dir: &PathBuf) -> PathBuf {
    config_dir.join("trakt_auth.dpapi")
}

pub fn load_trakt_auth(config_dir: &PathBuf) -> TraktStoredAuth {
    let Ok(raw) = fs::read_to_string(trakt_file_path(config_dir)) else {
        return TraktStoredAuth::default();
    };
    let Some(plain) = dpapi_unprotect_string(&raw) else {
        return TraktStoredAuth::default();
    };
    serde_json::from_str::<TraktStoredAuth>(&plain).unwrap_or_default()
}

pub fn save_trakt_auth(config_dir: &PathBuf, auth: &TraktStoredAuth) -> Result<(), String> {
    fs::create_dir_all(config_dir).map_err(|e| format!("Failed creating config dir: {e}"))?;
    let json = serde_json::to_string(auth).map_err(|e| e.to_string())?;
    let protected = dpapi_protect_string(&json)?;
    let path = trakt_file_path(config_dir);
    let tmp = config_dir.join("trakt_auth.dpapi.tmp");
    fs::write(&tmp, protected).map_err(|e| format!("Failed writing Trakt auth: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Failed committing Trakt auth: {e}"))?;
    Ok(())
}

pub fn get_public_status(config_dir: &PathBuf) -> TraktPublicStatus {
    let auth = load_trakt_auth(config_dir);
    TraktPublicStatus {
        is_authenticated: !auth.access_token.trim().is_empty(),
        username: auth.username.filter(|u| !u.trim().is_empty()),
        has_client_id: !auth.client_id.trim().is_empty(),
        has_client_secret: !auth.client_secret.trim().is_empty(),
    }
}

pub fn save_client_credentials(
    config_dir: &PathBuf,
    client_id: &str,
    client_secret: &str,
) -> Result<TraktPublicStatus, String> {
    let mut auth = load_trakt_auth(config_dir);
    auth.client_id = client_id.trim().to_string();
    auth.client_secret = client_secret.trim().to_string();
    save_trakt_auth(config_dir, &auth)?;
    Ok(get_public_status(config_dir))
}

pub fn disconnect_local(config_dir: &PathBuf) -> Result<TraktPublicStatus, String> {
    let mut auth = load_trakt_auth(config_dir);
    auth.access_token.clear();
    auth.refresh_token.clear();
    auth.expires_at = 0;
    auth.username = None;
    save_trakt_auth(config_dir, &auth)?;
    Ok(get_public_status(config_dir))
}

pub async fn request_device_code_from(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    client_id: &str,
    client_secret: &str,
) -> Result<TraktDeviceCode, String> {
    let cid = client_id.trim();
    let csec = client_secret.trim();
    if cid.is_empty() || csec.is_empty() {
        return Err("Trakt Client ID and Client Secret are required".to_string());
    }
    let _ = save_client_credentials(config_dir, cid, csec)?;

    let resp = client
        .post(format!("{base_url}/oauth/device/code"))
        .header("Content-Type", "application/json")
        .json(&json!({ "client_id": cid }))
        .send()
        .await
        .map_err(|e| format!("Trakt device code request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Trakt device code failed (HTTP {})", resp.status().as_u16()));
    }
    let obj: Value = resp
        .json()
        .await
        .map_err(|e| format!("Trakt device code parse error: {e}"))?;

    let device_code = obj["device_code"].as_str().unwrap_or_default().to_string();
    let user_code = obj["user_code"].as_str().unwrap_or_default().to_string();
    if device_code.is_empty() || user_code.is_empty() {
        return Err("Trakt returned an empty device code".to_string());
    }
    Ok(TraktDeviceCode {
        device_code,
        user_code,
        verification_url: obj["verification_url"]
            .as_str()
            .unwrap_or("https://trakt.tv/activate")
            .to_string(),
        expires_in: obj["expires_in"].as_u64().unwrap_or(600),
        interval: obj["interval"].as_u64().unwrap_or(5).max(1),
    })
}

async fn fetch_username(base_url: &str, client: &Client, client_id: &str, access_token: &str) -> Option<String> {
    let resp = client
        .get(format!("{base_url}/users/settings"))
        .header("trakt-api-version", "2")
        .header("trakt-api-key", client_id)
        .header("Authorization", format!("Bearer {access_token}"))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let obj: Value = resp.json().await.ok()?;
    obj["user"]["username"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

pub async fn poll_device_token_from(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    device_code: &str,
) -> Result<TraktPollResult, String> {
    let mut auth = load_trakt_auth(config_dir);
    if auth.client_id.trim().is_empty() || auth.client_secret.trim().is_empty() {
        return Err("Trakt client credentials are missing".to_string());
    }

    let resp = client
        .post(format!("{base_url}/oauth/device/token"))
        .header("Content-Type", "application/json")
        .json(&json!({
            "code": device_code,
            "client_id": auth.client_id,
            "client_secret": auth.client_secret
        }))
        .send()
        .await
        .map_err(|e| format!("Trakt poll failed: {e}"))?;

    let code = resp.status().as_u16();
    match code {
        200 => {
            let obj: Value = resp
                .json()
                .await
                .map_err(|e| format!("Trakt token parse error: {e}"))?;
            let access = obj["access_token"].as_str().unwrap_or_default().to_string();
            let refresh = obj["refresh_token"].as_str().unwrap_or_default().to_string();
            let created_at = obj["created_at"].as_u64().unwrap_or_else(now_secs);
            let expires_in = obj["expires_in"].as_u64().unwrap_or(7_776_000);
            if access.is_empty() {
                return Err("Trakt returned an empty access token".to_string());
            }
            auth.access_token = access.clone();
            auth.refresh_token = refresh;
            auth.expires_at = created_at.saturating_add(expires_in);
            auth.username = fetch_username(base_url, client, &auth.client_id, &access).await;
            save_trakt_auth(config_dir, &auth)?;
            Ok(TraktPollResult {
                status: "authorized".to_string(),
                auth: get_public_status(config_dir),
            })
        }
        400 => Ok(TraktPollResult {
            status: "pending".to_string(),
            auth: get_public_status(config_dir),
        }),
        429 => Ok(TraktPollResult {
            status: "slow_down".to_string(),
            auth: get_public_status(config_dir),
        }),
        418 => Ok(TraktPollResult {
            status: "denied".to_string(),
            auth: get_public_status(config_dir),
        }),
        404 | 409 | 410 => Ok(TraktPollResult {
            status: "expired".to_string(),
            auth: get_public_status(config_dir),
        }),
        _ => Err(format!("Trakt token poll failed (HTTP {code})")),
    }
}

async fn ensure_fresh_token(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
) -> Option<TraktStoredAuth> {
    let mut auth = load_trakt_auth(config_dir);
    if auth.access_token.trim().is_empty() || auth.client_id.trim().is_empty() {
        return None;
    }
    // Refresh if within 5 minutes of expiry
    if auth.expires_at > 0
        && now_secs().saturating_add(300) >= auth.expires_at
        && !auth.refresh_token.trim().is_empty()
        && !auth.client_secret.trim().is_empty()
    {
        if let Ok(resp) = client
            .post(format!("{base_url}/oauth/token"))
            .header("Content-Type", "application/json")
            .json(&json!({
                "refresh_token": auth.refresh_token,
                "client_id": auth.client_id,
                "client_secret": auth.client_secret,
                "redirect_uri": "urn:ietf:wg:oauth:2.0:oob",
                "grant_type": "refresh_token"
            }))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(obj) = resp.json::<Value>().await {
                    if let Some(access) = obj["access_token"].as_str().filter(|s| !s.is_empty()) {
                        auth.access_token = access.to_string();
                        if let Some(rf) = obj["refresh_token"].as_str().filter(|s| !s.is_empty()) {
                            auth.refresh_token = rf.to_string();
                        }
                        let created = obj["created_at"].as_u64().unwrap_or_else(now_secs);
                        let expires_in = obj["expires_in"].as_u64().unwrap_or(7_776_000);
                        auth.expires_at = created.saturating_add(expires_in);
                        let _ = save_trakt_auth(config_dir, &auth);
                    }
                }
            }
        }
    }
    Some(auth)
}

/// Silent playback scrobble (`start` | `pause` | `stop`).
/// Matches Android `TraktClient.scrobble` — Trakt automatically marks watched on `stop` >= 80%.
/// Never returns an error to the player so playback is never interrupted.
pub async fn scrobble_silent(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    action: &str,
    media_type: &str,
    content_id: &str,
    progress_percent: f32,
) {
    if !matches!(action, "start" | "pause" | "stop") {
        return;
    }
    let imdb = content_id.split(':').next().unwrap_or("").trim();
    if !imdb.starts_with("tt") {
        return;
    }
    let Some(auth) = ensure_fresh_token(base_url, client, config_dir).await else {
        return;
    };

    let pct = progress_percent.clamp(0.0, 100.0);
    let is_movie = media_type.eq_ignore_ascii_case("movie");
    let body = if is_movie {
        json!({
            "progress": pct,
            "movie": { "ids": { "imdb": imdb } }
        })
    } else {
        let parts: Vec<&str> = content_id.split(':').collect();
        if parts.len() >= 3 {
            if let (Ok(season), Ok(number)) = (parts[1].parse::<i64>(), parts[2].parse::<i64>()) {
                json!({
                    "progress": pct,
                    "show": { "ids": { "imdb": imdb } },
                    "episode": { "season": season, "number": number }
                })
            } else {
                json!({
                    "progress": pct,
                    "show": { "ids": { "imdb": imdb } }
                })
            }
        } else {
            json!({
                "progress": pct,
                "show": { "ids": { "imdb": imdb } }
            })
        }
    };

    let _ = client
        .post(format!("{base_url}/scrobble/{action}"))
        .header("Content-Type", "application/json")
        .header("trakt-api-version", "2")
        .header("trakt-api-key", &auth.client_id)
        .header("Authorization", format!("Bearer {}", auth.access_token))
        .json(&body)
        .send()
        .await;
}

#[cfg(test)]
mod trakt_tests {
    use super::*;
    use std::sync::{Arc, Mutex as StdMutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "quern_trakt_{name}_{}_{}",
            std::process::id(),
            now_secs()
        ));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn dpapi_round_trip_for_trakt_tokens() {
        let dir = temp_dir("dpapi");
        let auth = TraktStoredAuth {
            client_id: "dummy_client_id".to_string(),
            client_secret: "dummy_client_secret".to_string(),
            access_token: "dummy_access_token_xyz".to_string(),
            refresh_token: "dummy_refresh_token_xyz".to_string(),
            expires_at: 2_000_000_000,
            username: Some("demo_user".to_string()),
        };
        save_trakt_auth(&dir, &auth).expect("save trakt dpapi");

        // File on disk must be DPAPI-encrypted (never plaintext)
        let raw = fs::read_to_string(trakt_file_path(&dir)).expect("read");
        assert!(raw.starts_with("dpapi-v1."));
        assert!(!raw.contains("dummy_access_token_xyz"));

        let loaded = load_trakt_auth(&dir);
        assert_eq!(loaded.access_token, "dummy_access_token_xyz");
        assert_eq!(loaded.refresh_token, "dummy_refresh_token_xyz");
        assert_eq!(loaded.username.as_deref(), Some("demo_user"));

        let after_disconnect = disconnect_local(&dir).expect("disconnect");
        assert!(!after_disconnect.is_authenticated);
        assert_eq!(after_disconnect.username, None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn trakt_device_code_poll_state_machine_with_fake_server() {
        let dir = temp_dir("poll_sm");
        let poll_count = Arc::new(StdMutex::new(0usize));
        let pc_srv = poll_count.clone();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for _ in 0..6 {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = vec![0u8; 8192];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");

                let (status, body) = if first_line.contains("/oauth/device/code") {
                    (
                        "200 OK",
                        json!({
                            "device_code": "dev_123",
                            "user_code": "ABCD-1234",
                            "verification_url": "https://trakt.tv/activate",
                            "expires_in": 600,
                            "interval": 5
                        })
                        .to_string(),
                    )
                } else if first_line.contains("/oauth/device/token") {
                    let mut c = pc_srv.lock().unwrap();
                    *c += 1;
                    match *c {
                        1 => ("400 Bad Request", "{}".to_string()),        // pending
                        2 => ("429 Too Many Requests", "{}".to_string()),  // slow_down
                        3 => (
                            "200 OK",
                            json!({
                                "access_token": "tok_ok_1",
                                "refresh_token": "ref_ok_1",
                                "expires_in": 7776000,
                                "created_at": 1750000000
                            })
                            .to_string(),
                        ),
                        _ => ("410 Gone", "{}".to_string()),               // expired
                    }
                } else {
                    // /users/settings
                    (
                        "200 OK",
                        json!({ "user": { "username": "alice_trakt" } }).to_string(),
                    )
                };

                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let base = format!("http://{addr}");
        let client = Client::new();
        let dc = request_device_code_from(&base, &client, &dir, "cid_1", "csec_1")
            .await
            .expect("device code");
        assert_eq!(dc.user_code, "ABCD-1234");
        assert_eq!(dc.interval, 5);

        let p1 = poll_device_token_from(&base, &client, &dir, &dc.device_code)
            .await
            .expect("poll 1");
        assert_eq!(p1.status, "pending");
        assert!(!p1.auth.is_authenticated);

        let p2 = poll_device_token_from(&base, &client, &dir, &dc.device_code)
            .await
            .expect("poll 2");
        assert_eq!(p2.status, "slow_down");

        let p3 = poll_device_token_from(&base, &client, &dir, &dc.device_code)
            .await
            .expect("poll 3");
        assert_eq!(p3.status, "authorized");
        assert!(p3.auth.is_authenticated);
        assert_eq!(p3.auth.username.as_deref(), Some("alice_trakt"));

        let p4 = poll_device_token_from(&base, &client, &dir, &dc.device_code)
            .await
            .expect("poll 4");
        assert_eq!(p4.status, "expired");

        server.abort();
        let _ = fs::remove_dir_all(&dir);
    }
}
