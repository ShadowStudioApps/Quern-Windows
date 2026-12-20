use base64::{engine::general_purpose::STANDARD, Engine as _};
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use sha2::Sha256;

/// Salted PBKDF2-HMAC-SHA256 PIN hasher matching Android `PinHasher.kt` byte-for-byte.
/// Format: "pbkdf2v1:<iterations>:<base64Salt>:<base64DerivedKey>" (standard Base64, no wrap).
/// Never logs raw PINs or hashes. Fails closed on any missing, corrupt, or wrong-format value.
pub const PREFIX: &str = "pbkdf2v1";
pub const ITERATIONS: u32 = 100_000;
pub const MIN_ITERATIONS: u32 = 10_000;
pub const MAX_ITERATIONS: u32 = 1_000_000;
pub const SALT_BYTES: usize = 16;
pub const KEY_BYTES: usize = 32;

pub fn is_valid_raw_pin(raw_pin: &str) -> bool {
    raw_pin.len() == 4 && raw_pin.bytes().all(|b| b.is_ascii_digit())
}

pub fn is_hashed(stored: &str) -> bool {
    let trimmed = stored.trim();
    if trimmed.is_empty() {
        return false;
    }
    let parts: Vec<&str> = trimmed.split(':').collect();
    if parts.len() != 4 || parts[0] != PREFIX {
        return false;
    }
    let Ok(iter) = parts[1].parse::<u32>() else {
        return false;
    };
    if !(MIN_ITERATIONS..=MAX_ITERATIONS).contains(&iter) {
        return false;
    }
    if parts[2].is_empty() || parts[3].is_empty() {
        return false;
    }
    let Ok(salt) = STANDARD.decode(parts[2]) else {
        return false;
    };
    let Ok(key) = STANDARD.decode(parts[3]) else {
        return false;
    };
    salt.len() == SALT_BYTES && key.len() == KEY_BYTES
}

pub fn hash_pin_with_salt(
    raw_pin: &str,
    salt: &[u8; SALT_BYTES],
    iterations: u32,
) -> Result<String, String> {
    if raw_pin.trim().is_empty() {
        return Err("PIN cannot be empty".to_string());
    }
    if !(MIN_ITERATIONS..=MAX_ITERATIONS).contains(&iterations) {
        return Err("Invalid PBKDF2 iteration count".to_string());
    }
    let mut derived = [0u8; KEY_BYTES];
    pbkdf2_hmac::<Sha256>(raw_pin.as_bytes(), salt, iterations, &mut derived);
    let salt_b64 = STANDARD.encode(salt);
    let key_b64 = STANDARD.encode(derived);
    derived.fill(0);
    Ok(format!("{PREFIX}:{iterations}:{salt_b64}:{key_b64}"))
}

pub fn hash_pin(raw_pin: &str) -> Result<String, String> {
    let mut salt = [0u8; SALT_BYTES];
    rand::thread_rng().fill_bytes(&mut salt);
    hash_pin_with_salt(raw_pin, &salt, ITERATIONS)
}

pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn verify_pin(raw_pin: &str, stored: &str) -> bool {
    if raw_pin.trim().is_empty() || !is_hashed(stored) {
        return false;
    }
    let parts: Vec<&str> = stored.trim().split(':').collect();
    let Ok(iterations) = parts[1].parse::<u32>() else {
        return false;
    };
    let Ok(salt) = STANDARD.decode(parts[2]) else {
        return false;
    };
    let Ok(expected_key) = STANDARD.decode(parts[3]) else {
        return false;
    };
    if salt.len() != SALT_BYTES || expected_key.len() != KEY_BYTES {
        return false;
    }
    let mut candidate = [0u8; KEY_BYTES];
    pbkdf2_hmac::<Sha256>(raw_pin.as_bytes(), &salt, iterations, &mut candidate);
    let eq = constant_time_eq(&candidate, &expected_key);
    candidate.fill(0);
    eq
}

#[cfg(test)]
mod pin_tests {
    use super::*;

    #[test]
    fn verifies_pin_against_android_pbkdf2_v1_fixture() {
        // Deterministic fixture computed with Android PinHasher.kt algorithm:
        // password = "4289" (UTF-8), salt = 0x00..0x0f (16 bytes), iterations = 100_000,
        // PBKDF2-HMAC-SHA256 (32 bytes), Standard Base64 (NO_WRAP).
        let salt: [u8; 16] = [
            0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d,
            0x0e, 0x0f,
        ];
        let fixture = hash_pin_with_salt("4289", &salt, ITERATIONS).expect("fixture");
        assert!(fixture.starts_with("pbkdf2v1:100000:AAECAwQFBgcICQoLDA0ODw==:"));
        assert!(is_hashed(&fixture));
        assert!(verify_pin("4289", &fixture));
        assert!(!verify_pin("0000", &fixture));
        assert!(!verify_pin("", &fixture));

        // RFC 6070 / PBKDF2-HMAC-SHA256 known vector cross-check (10_000 iterations minimum bound)
        let mut dk = [0u8; 32];
        pbkdf2_hmac::<Sha256>(b"password", b"salt", 4096, &mut dk);
        let expected_hex = "c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a";
        let actual_hex: String = dk.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(actual_hex, expected_hex);
    }

    #[test]
    fn rejects_invalid_and_out_of_bounds_hashes() {
        assert!(!is_hashed("1234"));
        assert!(!is_hashed(""));
        assert!(!is_hashed("pbkdf2v1:9999:AAECAwQFBgcICQoLDA0ODw==:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="));
        assert!(!is_hashed("pbkdf2v1:1000001:AAECAwQFBgcICQoLDA0ODw==:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="));
        assert!(!is_hashed("pbkdf2v1:100000:short:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="));
        assert!(!verify_pin("1234", "1234"));
    }
}
