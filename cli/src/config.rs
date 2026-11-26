use hmac::{Hmac, Mac};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use thiserror::Error;

pub const DEFAULT_RELAY_PORT: u16 = 19816;

type HmacSha256 = Hmac<Sha256>;

/// Format current UTC timestamp as RFC 3339 (`YYYY-MM-DDTHH:MM:SSZ`) without external crates.
pub fn now_rfc3339_utc() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format_unix_secs_rfc3339(secs)
}

pub fn now_unix_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub fn format_unix_secs_rfc3339(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let sod = unix_secs % 86_400;
    let hour = sod / 3_600;
    let min = (sod % 3_600) / 60;
    let sec = sod % 60;
    // Howard Hinnant's civil_from_days algorithm (exact proleptic Gregorian calendar)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}Z")
}

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("failed to resolve home directory")]
    NoHomeDir,
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone)]
pub struct PondPaths {
    pub home_dir: PathBuf,
    pub relay_token_path: PathBuf,
    pub paired_browsers_path: PathBuf,
}

impl PondPaths {
    pub fn from_home(home_dir: PathBuf) -> Self {
        Self {
            relay_token_path: home_dir.join("relay.token"),
            paired_browsers_path: home_dir.join("paired_browsers.json"),
            home_dir,
        }
    }

    pub fn resolve() -> Result<Self, ConfigError> {
        if let Ok(custom) = std::env::var("POND_HOME") {
            let trimmed = custom.trim();
            if !trimmed.is_empty() {
                return Ok(Self::from_home(PathBuf::from(trimmed)));
            }
        }
        let base = dirs::home_dir().ok_or(ConfigError::NoHomeDir)?;
        Ok(Self::from_home(base.join(".pond")))
    }

    pub fn ensure_dir(&self) -> Result<(), ConfigError> {
        fs::create_dir_all(&self.home_dir)?;
        Ok(())
    }
}

pub fn resolve_relay_port(override_port: Option<u16>) -> u16 {
    if let Some(p) = override_port {
        return p;
    }
    if let Ok(raw) = std::env::var("POND_PORT") {
        if let Ok(parsed) = raw.trim().parse::<u16>() {
            if parsed > 0 {
                return parsed;
            }
        }
    }
    DEFAULT_RELAY_PORT
}

pub fn random_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

pub fn write_file_atomic(path: &Path, content: &str) -> Result<(), ConfigError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp_name = format!(
        ".{}.{}.tmp",
        path.file_name().and_then(|s| s.to_str()).unwrap_or("pond"),
        random_hex(4)
    );
    let tmp_path = path.with_file_name(tmp_name);
    fs::write(&tmp_path, content)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
    }
    if fs::rename(&tmp_path, path).is_err() {
        fs::write(path, content)?;
        let _ = fs::remove_file(&tmp_path);
    }
    Ok(())
}

pub fn load_or_create_relay_token(paths: &PondPaths) -> Result<String, ConfigError> {
    paths.ensure_dir()?;
    if paths.relay_token_path.is_file() {
        let existing = fs::read_to_string(&paths.relay_token_path)?;
        let trimmed = existing.trim().to_string();
        if !trimmed.is_empty() {
            return Ok(trimmed);
        }
    }
    let token = random_hex(32);
    write_file_atomic(&paths.relay_token_path, &format!("{token}\n"))?;
    Ok(token)
}

pub fn compute_hmac_hex(secret_hex: &str, message: &str) -> Option<String> {
    let key_bytes = hex::decode(secret_hex.trim()).ok()?;
    let mut mac = HmacSha256::new_from_slice(&key_bytes).ok()?;
    mac.update(message.as_bytes());
    Some(hex::encode(mac.finalize().into_bytes()))
}

pub fn verify_hmac_hex(secret_hex: &str, message: &str, provided_hex: &str) -> bool {
    let Some(expected) = compute_hmac_hex(secret_hex, message) else {
        return false;
    };
    constant_time_eq(expected.as_bytes(), provided_hex.trim().to_ascii_lowercase().as_bytes())
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairedBrowser {
    pub browser_id: String,
    pub browser_name: String,
    pub shared_secret: String,
    pub paired_at: String,
    pub last_seen_at: String,
    pub extension_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublicPairedBrowser {
    pub browser_id: String,
    pub browser_name: String,
    pub paired_at: String,
    pub last_seen_at: String,
    pub extension_version: String,
}

impl From<&PairedBrowser> for PublicPairedBrowser {
    fn from(item: &PairedBrowser) -> Self {
        Self {
            browser_id: item.browser_id.clone(),
            browser_name: item.browser_name.clone(),
            paired_at: item.paired_at.clone(),
            last_seen_at: item.last_seen_at.clone(),
            extension_version: item.extension_version.clone(),
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct PairedStore {
    pub browsers: HashMap<String, PairedBrowser>,
}

impl PairedStore {
    pub fn load(path: &Path) -> Result<Self, ConfigError> {
        if !path.is_file() {
            return Ok(Self::default());
        }
        let raw = fs::read_to_string(path)?;
        if raw.trim().is_empty() {
            return Ok(Self::default());
        }
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn save(&self, path: &Path) -> Result<(), ConfigError> {
        let raw = serde_json::to_string_pretty(self)?;
        write_file_atomic(path, &raw)
    }

    pub fn upsert(&mut self, record: PairedBrowser) {
        self.browsers.insert(record.browser_id.clone(), record);
    }

    pub fn revoke(&mut self, browser_id: &str) -> bool {
        self.browsers.remove(browser_id).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn token_creation_is_persistent() {
        let dir = TempDir::new().unwrap();
        let paths = PondPaths::from_home(dir.path().to_path_buf());
        let t1 = load_or_create_relay_token(&paths).unwrap();
        let t2 = load_or_create_relay_token(&paths).unwrap();
        assert_eq!(t1.len(), 64);
        assert_eq!(t1, t2);
    }

    #[test]
    fn hmac_verify_validates_and_rejects_tamper() {
        let secret = random_hex(32);
        let nonce = "abc123nonce";
        let sig = compute_hmac_hex(&secret, nonce).unwrap();
        assert!(verify_hmac_hex(&secret, nonce, &sig));
        assert!(!verify_hmac_hex(&secret, "other", &sig));
        assert!(!verify_hmac_hex(&secret, nonce, "deadbeef"));
    }

    #[test]
    fn paired_store_roundtrip_and_revoke() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("paired_browsers.json");
        let mut store = PairedStore::load(&path).unwrap();
        assert!(store.browsers.is_empty());

        let now = now_rfc3339_utc();
        assert_eq!(format_unix_secs_rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_unix_secs_rfc3339(1_700_000_000), "2023-11-14T22:13:20Z");
        store.upsert(PairedBrowser {
            browser_id: "br-test1".to_string(),
            browser_name: "Google Chrome".to_string(),
            shared_secret: random_hex(32),
            paired_at: now.clone(),
            last_seen_at: now,
            extension_version: "0.1.0".to_string(),
        });
        store.save(&path).unwrap();

        let mut loaded = PairedStore::load(&path).unwrap();
        assert_eq!(loaded.browsers.len(), 1);
        assert!(loaded.revoke("br-test1"));
        assert!(!loaded.revoke("br-test1"));
    }
}
