use reqwest::Client;
use serde_json::Value;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::config::{load_or_create_relay_token, PondPaths};
use crate::protocol::{
    CommandRequest, CommandResponse, PairListResponse, PairRevokeRequest, PairStartResponse,
    StatusResponse,
};

const POND_TASK_NAME: &str = "PondRelay";

#[cfg(windows)]
const DETACHED_FLAGS: u32 = 0x0800_0000 | 0x0000_0008 | 0x0000_0200;

pub struct RelayClient {
    http: Client,
    base_url: String,
    token: String,
    port: u16,
    home_dir: PathBuf,
}

impl RelayClient {
    pub fn new(paths: &PondPaths, port: u16) -> Result<Self, String> {
        let token = load_or_create_relay_token(paths).map_err(|e| e.to_string())?;
        let http = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(620))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            http,
            base_url: format!("http://127.0.0.1:{port}"),
            token,
            port,
            home_dir: paths.home_dir.clone(),
        })
    }

    pub async fn status(&self) -> Result<StatusResponse, String> {
        let resp = self
            .http
            .get(format!("{}/api/status", self.base_url))
            .bearer_auth(&self.token)
            .timeout(Duration::from_millis(1200))
            .send()
            .await
            .map_err(|e| format!("Relay unreachable at {}: {e}", self.base_url))?;
        if !resp.status().is_success() {
            return Err(format!("Relay status HTTP {}", resp.status()));
        }
        resp.json::<StatusResponse>().await.map_err(|e| e.to_string())
    }

    pub async fn ensure_relay_running(&self) -> Result<StatusResponse, String> {
        if let Ok(st) = self.status().await {
            return Ok(st);
        }

        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let mut cmd = Command::new(exe);
        cmd.arg("--home")
            .arg(&self.home_dir)
            .args(["serve", "--port", &self.port.to_string(), "--background"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(DETACHED_FLAGS);
        }
        let spawned = cmd.spawn().is_ok();

        #[cfg(windows)]
        if !spawned {
            let _ = Command::new("schtasks")
                .args(["/Run", "/TN", POND_TASK_NAME])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        #[cfg(not(windows))]
        if !spawned {
            return Err("Failed to spawn pond relay process".to_string());
        }

        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(150)).await;
            if let Ok(st) = self.status().await {
                return Ok(st);
            }
        }
        Err(format!("Timed out waiting for Pond relay on {}", self.base_url))
    }

    pub async fn start_pair(&self) -> Result<PairStartResponse, String> {
        self.ensure_relay_running().await?;
        let resp = self
            .http
            .post(format!("{}/api/pair/start", self.base_url))
            .bearer_auth(&self.token)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("pair/start failed: HTTP {}", resp.status()));
        }
        resp.json().await.map_err(|e| e.to_string())
    }

    pub async fn list_paired(&self) -> Result<PairListResponse, String> {
        self.ensure_relay_running().await?;
        let resp = self
            .http
            .get(format!("{}/api/pair/list", self.base_url))
            .bearer_auth(&self.token)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("pair/list failed: HTTP {}", resp.status()));
        }
        resp.json().await.map_err(|e| e.to_string())
    }

    pub async fn revoke_pair(&self, browser_id: &str) -> Result<bool, String> {
        self.ensure_relay_running().await?;
        let resp = self
            .http
            .post(format!("{}/api/pair/revoke", self.base_url))
            .bearer_auth(&self.token)
            .json(&PairRevokeRequest {
                browser_id: browser_id.to_string(),
            })
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let val: Value = resp.json().await.map_err(|e| e.to_string())?;
        Ok(val.get("revoked").and_then(|v| v.as_bool()).unwrap_or(false))
    }

    pub async fn shutdown(&self) -> Result<(), String> {
        let resp = self
            .http
            .post(format!("{}/api/shutdown", self.base_url))
            .bearer_auth(&self.token)
            .timeout(Duration::from_secs(3))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("shutdown HTTP {}", resp.status()));
        }
        Ok(())
    }

    pub async fn call_cmd(
        &self,
        browser_id: Option<String>,
        method: &str,
        params: Value,
        timeout_ms: Option<u64>,
    ) -> Result<Value, String> {
        self.ensure_relay_running().await?;
        let resp = self
            .http
            .post(format!("{}/api/cmd", self.base_url))
            .bearer_auth(&self.token)
            .json(&CommandRequest {
                browser_id,
                method: method.to_string(),
                params,
                timeout_ms,
            })
            .send()
            .await
            .map_err(|e| format!("Relay request error: {e}"))?;

        let parsed: CommandResponse = resp.json().await.map_err(|e| e.to_string())?;
        if !parsed.ok {
            return Err(parsed.error.unwrap_or_else(|| "Unknown browser error".to_string()));
        }
        Ok(parsed.result.unwrap_or(Value::Null))
    }
}
