use std::env;
use std::fs;
use std::path::PathBuf;

/// Reads `QUERN_TMDB_KEY` from the build environment or from the git-ignored
/// `src-tauri/secrets.env` file (`QUERN_TMDB_KEY=...`), and passes it to rustc via
/// `cargo:rustc-env`. Missing file or variable resolves to an empty string so
/// builds without a key still succeed cleanly. Never prints the key in output.
fn read_built_in_tmdb_key() -> String {
    if let Ok(val) = env::var("QUERN_TMDB_KEY") {
        let trimmed = val.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }

    let manifest_dir = env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| ".".to_string());
    let secrets_path = PathBuf::from(manifest_dir).join("secrets.env");
    if let Ok(contents) = fs::read_to_string(&secrets_path) {
        for raw_line in contents.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some(rest) = line.strip_prefix("QUERN_TMDB_KEY=") {
                let unquoted = rest.trim().trim_matches('"').trim_matches('\'').trim();
                if !unquoted.is_empty() {
                    return unquoted.to_string();
                }
            }
        }
    }

    String::new()
}

fn main() {
    println!("cargo:rerun-if-env-changed=QUERN_TMDB_KEY");
    println!("cargo:rerun-if-changed=secrets.env");
    let tmdb_key = read_built_in_tmdb_key();
    println!("cargo:rustc-env=QUERN_TMDB_KEY={tmdb_key}");
    tauri_build::build()
}
