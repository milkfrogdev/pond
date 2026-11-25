use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;

pub const DEFAULT_RELAY_PORT: u16 = 19816;

type HmacSha256 = Hmac<Sha256>;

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
    pub state_path: PathBuf,
}

impl PondPaths {
    pub fn from_home(home_dir: PathBuf) -> Self {
        Self {
            relay_token_path: home_dir.join("relay.token"),
            paired_browsers_path: home_dir.join("paired_browsers.json"),
            state_path: home_dir.join("state.json"),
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
    fs::write(&paths.relay_token_path, format!("{token}\n"))?;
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
    pub paired_at: DateTime<Utc>,
    pub last_seen_at: DateTime<Utc>,
    pub extension_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublicPairedBrowser {
    pub browser_id: String,
    pub browser_name: String,
    pub paired_at: DateTime<Utc>,
    pub last_seen_at: DateTime<Utc>,
    pub extension_version: String,
}

impl From<&PairedBrowser> for PublicPairedBrowser {
    fn from(item: &PairedBrowser) -> Self {
        Self {
            browser_id: item.browser_id.clone(),
            browser_name: item.browser_name.clone(),
            paired_at: item.paired_at,
            last_seen_at: item.last_seen_at,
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
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let raw = serde_json::to_string_pretty(self)?;
        fs::write(path, raw)?;
        Ok(())
    }

    pub fn upsert(&mut self, record: PairedBrowser) {
        self.browsers.insert(record.browser_id.clone(), record);
    }

    pub fn revoke(&mut self, browser_id: &str) -> bool {
        self.browsers.remove(browser_id).is_some()
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct PondState {
    pub default_project_url: Option<String>,
}

impl PondState {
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
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(path, serde_json::to_string_pretty(self)?)?;
        Ok(())
    }
}

pub fn load_default_flow_project(paths: &PondPaths) -> Option<String> {
    let state = PondState::load(&paths.state_path).ok()?;
    state
        .default_project_url
        .filter(|u| u.contains("/project/"))
}

pub fn save_default_flow_project(paths: &PondPaths, url: &str) -> Result<(), ConfigError> {
    if !url.contains("/project/") {
        return Ok(());
    }
    let mut state = PondState::load(&paths.state_path).unwrap_or_default();
    state.default_project_url = Some(url.to_string());
    state.save(&paths.state_path)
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
    fn state_project_url_roundtrip() {
        let dir = TempDir::new().unwrap();
        let paths = PondPaths::from_home(dir.path().to_path_buf());
        assert_eq!(load_default_flow_project(&paths), None);
        save_default_flow_project(&paths, "https://flow.google.com/about").unwrap();
        assert_eq!(load_default_flow_project(&paths), None);

        let proj = "https://flow.google.com/project/abc-123";
        save_default_flow_project(&paths, proj).unwrap();
        assert_eq!(load_default_flow_project(&paths).as_deref(), Some(proj));
    }
}
