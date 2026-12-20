use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hmac::{Hmac, Mac};
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use sha2::Sha256;

const KDF_ITERATIONS: u32 = 600_000;

pub struct DerivedKeys {
    pub auth_secret: String,
    pub enc_key: [u8; 32],
}

pub fn normalize_email(email: &str) -> String {
    email.trim().to_lowercase()
}

pub fn derive_keys(email: &str, password: &str) -> DerivedKeys {
    let salt = format!("quern-v1:{}", normalize_email(email));
    let mut master = [0u8; 32];
    pbkdf2_hmac::<Sha256>(password.as_bytes(), salt.as_bytes(), KDF_ITERATIONS, &mut master);

    let auth_bytes = hmac_sha256(&master, b"quern-auth-v1");
    let enc_key = hmac_sha256(&master, b"quern-enc-v1");
    master.fill(0);

    DerivedKeys {
        auth_secret: URL_SAFE_NO_PAD.encode(auth_bytes),
        enc_key,
    }
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC accepts any key size");
    mac.update(msg);
    let result = mac.finalize().into_bytes();
    let mut out = [0u8; 32];
    out.copy_from_slice(&result);
    out
}

pub fn pbkdf2_sha256_bytes(password: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
    let mut out = [0u8; 32];
    pbkdf2_hmac::<Sha256>(password, salt, iterations, &mut out);
    out
}

/// Exact port of Android `PasswordRecovery.fingerprint(key)`.
/// Local-only HMAC-SHA256 fingerprint — never sent on the wire or logged.
pub fn key_fingerprint(enc_key: &[u8; 32]) -> String {
    let mac = hmac_sha256(enc_key, b"quern-local-sync-fingerprint-v1");
    URL_SAFE_NO_PAD.encode(mac)
}

pub fn aes_gcm_encrypt_with_aad(
    key: &[u8; 32],
    iv: &[u8; 12],
    aad: &[u8],
    plain: &[u8],
) -> Result<Vec<u8>, String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| e.to_string())?;
    cipher
        .encrypt(Nonce::from_slice(iv), Payload { msg: plain, aad })
        .map_err(|e| format!("Encrypt failed: {e}"))
}

pub fn aes_gcm_decrypt_with_aad(
    key: &[u8; 32],
    iv: &[u8; 12],
    aad: &[u8],
    ciphertext: &[u8],
) -> Option<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    cipher
        .decrypt(
            Nonce::from_slice(iv),
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .ok()
}

pub fn b64url_encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn b64url_decode(s: &str) -> Result<Vec<u8>, String> {
    URL_SAFE_NO_PAD
        .decode(s.trim())
        .map_err(|e| format!("Invalid base64url: {e}"))
}

#[allow(dead_code)]
pub fn encrypt_v1(plain_text: &str, enc_key: &[u8; 32]) -> Result<String, String> {
    let cipher = Aes256Gcm::new_from_slice(enc_key).map_err(|e| e.to_string())?;
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut iv);
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&iv), plain_text.as_bytes())
        .map_err(|e| format!("Encrypt failed: {e}"))?;
    Ok(format!(
        "v1.{}.{}",
        URL_SAFE_NO_PAD.encode(iv),
        URL_SAFE_NO_PAD.encode(ciphertext)
    ))
}

pub fn decrypt_v1(payload: &str, enc_key: &[u8; 32]) -> Option<String> {
    let mut parts = payload.split('.');
    let prefix = parts.next()?;
    let iv_b64 = parts.next()?;
    let ct_b64 = parts.next()?;
    if prefix != "v1" || parts.next().is_some() {
        return None;
    }
    let iv = URL_SAFE_NO_PAD.decode(iv_b64).ok()?;
    if iv.len() != 12 {
        return None;
    }
    let ct = URL_SAFE_NO_PAD.decode(ct_b64).ok()?;
    let cipher = Aes256Gcm::new_from_slice(enc_key).ok()?;
    let plain = cipher.decrypt(Nonce::from_slice(&iv), ct.as_ref()).ok()?;
    String::from_utf8(plain).ok()
}
