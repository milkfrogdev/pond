use clap::ValueEnum;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use toml_edit::{Array, DocumentMut, Item, Table};

use crate::config::PondPaths;

pub const RELAY_TASK_NAME: &str = "PondRelay";

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum AgentTarget {
    Antigravity,
    Codex,
    Claude,
    Cursor,
    All,
}

impl AgentTarget {
    pub fn expand(self) -> Vec<AgentTarget> {
        match self {
            AgentTarget::All => vec![
                AgentTarget::Antigravity,
                AgentTarget::Codex,
                AgentTarget::Claude,
                AgentTarget::Cursor,
            ],
            other => vec![other],
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            AgentTarget::Antigravity => "antigravity",
            AgentTarget::Codex => "codex",
            AgentTarget::Claude => "claude",
            AgentTarget::Cursor => "cursor",
            AgentTarget::All => "all",
        }
    }
}

pub fn agent_config_path(target: AgentTarget) -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot resolve home directory".to_string())?;
    Ok(match target {
        AgentTarget::Antigravity => home.join(".gemini").join("config").join("mcp_config.json"),
        AgentTarget::Codex => home.join(".codex").join("config.toml"),
        AgentTarget::Claude => home.join(".claude.json"),
        AgentTarget::Cursor => home.join(".cursor").join("mcp.json"),
        AgentTarget::All => return Err("Use expand() before resolving config path".to_string()),
    })
}

pub fn upsert_json_mcp(
    path: &Path,
    exe_path: &Path,
    port: u16,
    custom_pond_home: Option<&str>,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut root: Value = if path.is_file() {
        let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
        if raw.trim().is_empty() {
            json!({})
        } else {
            serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON in {}: {e}", path.display()))?
        }
    } else {
        json!({})
    };

    let obj = root
        .as_object_mut()
        .ok_or_else(|| format!("Expected JSON object in {}", path.display()))?;
    let servers = obj
        .entry("mcpServers")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| format!("mcpServers is not an object in {}", path.display()))?;

    let mut entry = json!({
        "command": exe_path.to_string_lossy(),
        "args": ["mcp", "--port", port.to_string()]
    });
    if let Some(home) = custom_pond_home.map(str::trim).filter(|s| !s.is_empty()) {
        entry["env"] = json!({ "POND_HOME": home });
    }
    servers.insert("pond".to_string(), entry);

    let formatted = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    fs::write(path, format!("{formatted}\n")).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn remove_json_mcp(path: &Path) -> Result<bool, String> {
    if !path.is_file() {
        return Ok(false);
    }
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    if raw.trim().is_empty() {
        return Ok(false);
    }
    let mut root: Value =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON in {}: {e}", path.display()))?;
    let removed = root
        .get_mut("mcpServers")
        .and_then(|v| v.as_object_mut())
        .and_then(|map| map.remove("pond"))
        .is_some();
    if removed {
        let formatted = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
        fs::write(path, format!("{formatted}\n")).map_err(|e| e.to_string())?;
    }
    Ok(removed)
}

pub fn upsert_codex_toml(
    path: &Path,
    exe_path: &Path,
    port: u16,
    custom_pond_home: Option<&str>,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let raw = if path.is_file() {
        fs::read_to_string(path).map_err(|e| e.to_string())?
    } else {
        String::new()
    };
    let mut doc: DocumentMut = raw
        .parse()
        .map_err(|e| format!("Invalid TOML in {}: {e}", path.display()))?;

    if !doc.contains_key("mcp_servers") {
        doc["mcp_servers"] = Item::Table(Table::new());
    }
    let mcp_servers = doc["mcp_servers"]
        .as_table_mut()
        .ok_or_else(|| format!("mcp_servers is not a TOML table in {}", path.display()))?;

    let mut pond_tbl = Table::new();
    pond_tbl["command"] = toml_edit::value(exe_path.to_string_lossy().to_string());
    let mut args = Array::new();
    args.push("mcp");
    args.push("--port");
    args.push(port.to_string());
    pond_tbl["args"] = toml_edit::value(args);
    if let Some(home) = custom_pond_home.map(str::trim).filter(|s| !s.is_empty()) {
        let mut env_tbl = Table::new();
        env_tbl["POND_HOME"] = toml_edit::value(home);
        pond_tbl["env"] = Item::Table(env_tbl);
    }
    mcp_servers["pond"] = Item::Table(pond_tbl);

    fs::write(path, doc.to_string()).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn remove_codex_toml(path: &Path) -> Result<bool, String> {
    if !path.is_file() {
        return Ok(false);
    }
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let mut doc: DocumentMut = raw
        .parse()
        .map_err(|e| format!("Invalid TOML in {}: {e}", path.display()))?;
    let removed = doc
        .get_mut("mcp_servers")
        .and_then(|item| item.as_table_mut())
        .and_then(|tbl| tbl.remove("pond"))
        .is_some();
    if removed {
        fs::write(path, doc.to_string()).map_err(|e| e.to_string())?;
    }
    Ok(removed)
}

pub fn install_for_targets(targets: &[AgentTarget], exe_path: &Path, port: u16) -> Result<Vec<String>, String> {
    let custom_home = std::env::var("POND_HOME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut updated = Vec::new();
    for &target in targets {
        for sub in target.expand() {
            let cfg_path = agent_config_path(sub)?;
            match sub {
                AgentTarget::Codex => {
                    upsert_codex_toml(&cfg_path, exe_path, port, custom_home.as_deref())?
                }
                AgentTarget::Antigravity | AgentTarget::Claude | AgentTarget::Cursor => {
                    upsert_json_mcp(&cfg_path, exe_path, port, custom_home.as_deref())?;
                }
                AgentTarget::All => {}
            }
            updated.push(format!("{}: {}", sub.display_name(), cfg_path.display()));
        }
    }
    Ok(updated)
}

pub fn uninstall_for_targets(targets: &[AgentTarget]) -> Result<Vec<String>, String> {
    let mut removed_list = Vec::new();
    for &target in targets {
        for sub in target.expand() {
            let cfg_path = agent_config_path(sub)?;
            let changed = match sub {
                AgentTarget::Codex => remove_codex_toml(&cfg_path)?,
                AgentTarget::Antigravity | AgentTarget::Claude | AgentTarget::Cursor => {
                    remove_json_mcp(&cfg_path)?
                }
                AgentTarget::All => false,
            };
            if changed {
                removed_list.push(format!("{}: {}", sub.display_name(), cfg_path.display()));
            }
        }
    }
    Ok(removed_list)
}

pub fn legacy_vbs_launcher_path(paths: &PondPaths) -> PathBuf {
    paths.home_dir.join("pond-relay.vbs")
}

pub fn render_hidden_ps_command(exe_path: &Path, port: u16, custom_pond_home: Option<&str>) -> String {
    let escaped_exe = exe_path.to_string_lossy().replace('\'', "''");
    let env_prefix = match custom_pond_home.map(str::trim).filter(|s| !s.is_empty()) {
        Some(home) => format!("$env:POND_HOME='{}'; ", home.replace('\'', "''")),
        None => String::new(),
    };
    format!(
        "{env_prefix}& '{escaped_exe}' serve --port {port}"
    )
}

#[cfg(windows)]
pub fn install_windows_relay_task(paths: &PondPaths, exe_path: &Path, port: u16) -> Result<(), String> {
    paths.ensure_dir().map_err(|e| e.to_string())?;
    let _ = fs::remove_file(legacy_vbs_launcher_path(paths));
    let custom_home = std::env::var("POND_HOME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let inner = render_hidden_ps_command(exe_path, port, custom_home.as_deref());
    let escaped_inner = inner.replace('"', "`\"");
    let task_arg = format!("-NoProfile -WindowStyle Hidden -Command \"{escaped_inner}\"");
    let escaped_arg = task_arg.replace('\'', "''");
    let ps_cmd = format!(
        "$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '{escaped_arg}'; \
         $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME; \
         $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew; \
         Register-ScheduledTask -TaskName '{RELAY_TASK_NAME}' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null"
    );

    let status = Command::new("powershell")
        .args(["-NoProfile", "-Command", &ps_cmd])
        .stdin(Stdio::null())
        .status()
        .map_err(|e| format!("Failed to run powershell for task registration: {e}"))?;
    if !status.success() {
        return Err(format!("Register-ScheduledTask failed with exit status {status}"));
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn install_windows_relay_task(_paths: &PondPaths, _exe_path: &Path, _port: u16) -> Result<(), String> {
    Ok(())
}

#[cfg(windows)]
pub fn start_windows_relay_task() -> Result<(), String> {
    let status = Command::new("schtasks")
        .args(["/Run", "/TN", RELAY_TASK_NAME])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!("schtasks /Run failed for {RELAY_TASK_NAME}"));
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn start_windows_relay_task() -> Result<(), String> {
    Ok(())
}

#[cfg(windows)]
pub fn uninstall_windows_relay_task(paths: &PondPaths) -> Result<(), String> {
    let _ = Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            &format!("Unregister-ScheduledTask -TaskName '{RELAY_TASK_NAME}' -Confirm:$false -ErrorAction SilentlyContinue"),
        ])
        .stdin(Stdio::null())
        .status();
    let _ = fs::remove_file(legacy_vbs_launcher_path(paths));
    Ok(())
}

#[cfg(not(windows))]
pub fn uninstall_windows_relay_task(_paths: &PondPaths) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn json_mcp_upsert_and_remove_preserves_siblings() {
        let dir = TempDir::new().unwrap();
        let cfg = dir.path().join("mcp_config.json");
        fs::write(&cfg, r#"{"mcpServers":{"other":{"command":"echo"}}}"#).unwrap();

        let exe = PathBuf::from(r"C:\Tools\pond.exe");
        upsert_json_mcp(&cfg, &exe, 19816, Some(r"D:\custom-pond")).unwrap();

        let parsed: Value = serde_json::from_str(&fs::read_to_string(&cfg).unwrap()).unwrap();
        assert_eq!(parsed["mcpServers"]["other"]["command"], "echo");
        assert_eq!(parsed["mcpServers"]["pond"]["command"], r"C:\Tools\pond.exe");
        assert_eq!(parsed["mcpServers"]["pond"]["args"][0], "mcp");
        assert_eq!(parsed["mcpServers"]["pond"]["env"]["POND_HOME"], r"D:\custom-pond");

        assert!(remove_json_mcp(&cfg).unwrap());
        let after: Value = serde_json::from_str(&fs::read_to_string(&cfg).unwrap()).unwrap();
        assert!(after["mcpServers"].get("pond").is_none());
        assert_eq!(after["mcpServers"]["other"]["command"], "echo");
    }

    #[test]
    fn codex_toml_upsert_and_remove_preserves_comments_and_other_tables() {
        let dir = TempDir::new().unwrap();
        let cfg = dir.path().join("config.toml");
        let original = "# keep this comment\nmodel = \"gpt-test\"\n\n[mcp_servers.node_repl]\ncommand = \"node\"\n";
        fs::write(&cfg, original).unwrap();

        let exe = PathBuf::from(r"C:\Tools\pond.exe");
        upsert_codex_toml(&cfg, &exe, 19816, Some(r"D:\custom-pond")).unwrap();

        let content = fs::read_to_string(&cfg).unwrap();
        assert!(content.contains("# keep this comment"));
        assert!(content.contains("[mcp_servers.node_repl]"));
        assert!(content.contains("[mcp_servers.pond]"));
        assert!(content.contains("POND_HOME"));

        assert!(remove_codex_toml(&cfg).unwrap());
        let after = fs::read_to_string(&cfg).unwrap();
        assert!(after.contains("# keep this comment"));
        assert!(after.contains("[mcp_servers.node_repl]"));
        assert!(!after.contains("[mcp_servers.pond]"));
    }
}
