use base64::Engine;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::Mutex;

use crate::client::RelayClient;
use crate::config::PondPaths;
use crate::workflows::flow::{run_generate, FlowGenerateOptions};

pub fn tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "pond_status",
            "description": "Check Pond relay status and connected Chrome/Edge browsers.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "pond_tabs",
            "description": "List, open, close, or adopt browser tabs managed by Pond.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "open", "close", "adopt", "group_close"] },
                    "session": { "type": "string" },
                    "url": { "type": "string" },
                    "tab_id": { "type": "integer" }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "pond_navigate",
            "description": "Navigate a session or tab to a URL and wait for DOM load.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "url": { "type": "string" },
                    "session": { "type": "string" },
                    "tab_id": { "type": "integer" },
                    "wait_until": { "type": "string", "enum": ["load", "domcontentloaded"] }
                },
                "required": ["url"]
            }
        }),
        json!({
            "name": "pond_snapshot",
            "description": "Return a compact @e1..@eN interactive outline of the active page (pierces open Shadow DOM).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session": { "type": "string" },
                    "tab_id": { "type": "integer" },
                    "max_elements": { "type": "integer" },
                    "viewport_only": { "type": "boolean" },
                    "scope": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "pond_act",
            "description": "Perform browser interactions: click, fill, select, press (supports combos like Control+K), hover, scroll, wait, eval, read, upload, back, forward, or reload.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": [
                            "click", "fill", "select", "press", "hover", "scroll",
                            "wait", "eval", "read", "upload", "back", "forward", "reload"
                        ]
                    },
                    "session": { "type": "string" },
                    "tab_id": { "type": "integer" },
                    "target": { "type": "string" },
                    "value": { "type": "string" },
                    "key": { "type": "string" },
                    "files": { "type": "array", "items": { "type": "string" } },
                    "scope": { "type": "string" },
                    "max_chars": { "type": "integer" },
                    "world": { "type": "string", "enum": ["isolated", "main"] },
                    "timeout_ms": { "type": "integer" },
                    "force": { "type": "boolean" }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "pond_screenshot",
            "description": "Capture a PNG screenshot of the tab and optionally save to disk.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session": { "type": "string" },
                    "tab_id": { "type": "integer" },
                    "full_page": { "type": "boolean" },
                    "out_path": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "pond_handoff",
            "description": "Pause and show an interactive Continue card so the user can complete login/2FA/CAPTCHA.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "message": { "type": "string" },
                    "session": { "type": "string" },
                    "tab_id": { "type": "integer" },
                    "timeout_ms": { "type": "integer" }
                },
                "required": ["message"]
            }
        }),
        json!({
            "name": "pond_flow_generate",
            "description": "Generate image(s) in Google Flow via warm browser session and save directly to disk.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "prompt": { "type": "string" },
                    "out_path": { "type": "string" },
                    "aspect": { "type": "string", "enum": ["16:9", "4:3", "1:1", "3:4", "9:16"] },
                    "count": { "type": "integer" },
                    "model": { "type": "string" },
                    "thinking": { "type": "string", "enum": ["low", "medium", "high"] },
                    "quality": { "type": "string", "enum": ["1k", "2k"] },
                    "project_url": { "type": "string" },
                    "new_project": { "type": "boolean" },
                    "timeout_secs": { "type": "integer" }
                },
                "required": ["prompt", "out_path"]
            }
        }),
    ]
}

#[cfg(test)]
pub async fn handle_rpc_line(
    line: &str,
    paths: &PondPaths,
    port: u16,
) -> Option<Value> {
    let client = RelayClient::new(paths, port).ok().map(Arc::new);
    handle_rpc_line_with_client(line, paths, port, client).await
}

async fn handle_rpc_line_with_client(
    line: &str,
    paths: &PondPaths,
    port: u16,
    shared_client: Option<Arc<RelayClient>>,
) -> Option<Value> {
    let req: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": { "code": -32700, "message": format!("Parse error: {e}") }
            }));
        }
    };

    let id = req.get("id").cloned();
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    if method == "notifications/initialized" || id.is_none() {
        return None;
    }

    let req_id = id.unwrap_or(Value::Null);
    let resp = match method {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("2024-11-05");
            let version = if requested == "2025-03-26" {
                "2025-03-26"
            } else {
                "2024-11-05"
            };
            json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": version,
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "pond", "version": env!("CARGO_PKG_VERSION") }
                }
            })
        }
        "ping" => json!({ "jsonrpc": "2.0", "id": req_id, "result": {} }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": { "tools": tool_definitions() }
        }),
        "tools/call" => {
            let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let tool_res = dispatch_tool(paths, port, shared_client, tool_name, args).await;
            json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": tool_res
            })
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": { "code": -32601, "message": format!("Method not found: {tool}", tool = method) }
        }),
    };
    Some(resp)
}

async fn dispatch_tool(
    paths: &PondPaths,
    port: u16,
    shared_client: Option<Arc<RelayClient>>,
    name: &str,
    args: Value,
) -> Value {
    let client = match shared_client {
        Some(c) => c,
        None => match RelayClient::new(paths, port) {
            Ok(c) => Arc::new(c),
            Err(e) => return mcp_error(e),
        },
    };

    match name {
        "pond_status" => match client.ensure_relay_running().await {
            Ok(st) => mcp_text(serde_json::to_string_pretty(&st).unwrap_or_default()),
            Err(e) => mcp_error(e),
        },
        "pond_tabs" => {
            let action = args.get("action").and_then(|v| v.as_str()).unwrap_or("list");
            let method = match action {
                "list" => "tabs_list",
                "open" => "tabs_open",
                "close" => "tabs_close",
                "adopt" => "tabs_adopt",
                "group_close" => "tabs_group_close",
                other => return mcp_error(format!("Unsupported tabs action: {other}")),
            };
            call_and_format(&client, method, args, Some(30_000)).await
        }
        "pond_navigate" => call_and_format(&client, "navigate", args, Some(60_000)).await,
        "pond_snapshot" => call_and_format(&client, "snapshot", args, Some(30_000)).await,
        "pond_act" => {
            let action = args
                .get("action")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if !matches!(
                action.as_str(),
                "click"
                    | "fill"
                    | "select"
                    | "press"
                    | "hover"
                    | "scroll"
                    | "wait"
                    | "eval"
                    | "read"
                    | "upload"
                    | "back"
                    | "forward"
                    | "reload"
            ) {
                return mcp_error(format!("Unsupported action: {action}"));
            }
            let timeout = args.get("timeout_ms").and_then(|v| v.as_u64()).unwrap_or(30_000);
            call_and_format(&client, &action, args, Some(timeout + 5_000)).await
        }
        "pond_screenshot" => {
            let out_path = args.get("out_path").and_then(|v| v.as_str()).map(PathBuf::from);
            match client.call_cmd(None, "screenshot", args, Some(30_000)).await {
                Ok(res) => {
                    let b64 = res.get("base64").and_then(|v| v.as_str()).unwrap_or("");
                    let mut content = vec![json!({
                        "type": "image",
                        "data": b64,
                        "mimeType": "image/png"
                    })];
                    if let Some(p) = out_path {
                        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64) {
                            if let Some(parent) = p.parent() {
                                let _ = std::fs::create_dir_all(parent);
                            }
                            if std::fs::write(&p, bytes).is_ok() {
                                content.push(json!({
                                    "type": "text",
                                    "text": format!("Saved screenshot to {}", p.display())
                                }));
                            }
                        }
                    }
                    json!({ "content": content, "isError": false })
                }
                Err(e) => mcp_error(e),
            }
        }
        "pond_handoff" => {
            let timeout = args.get("timeout_ms").and_then(|v| v.as_u64()).unwrap_or(600_000);
            call_and_format(&client, "handoff", args, Some(timeout + 5_000)).await
        }
        "pond_flow_generate" => {
            let prompt = args.get("prompt").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let out_path = args.get("out_path").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if prompt.is_empty() || out_path.is_empty() {
                return mcp_error("prompt and out_path are required".to_string());
            }
            let opts = FlowGenerateOptions {
                prompt,
                out_path,
                aspect: args.get("aspect").and_then(|v| v.as_str()).unwrap_or("1:1").to_string(),
                count: args.get("count").and_then(|v| v.as_u64()).unwrap_or(1) as u8,
                model: args.get("model").and_then(|v| v.as_str()).map(String::from),
                thinking: args.get("thinking").and_then(|v| v.as_str()).map(String::from),
                quality: args.get("quality").and_then(|v| v.as_str()).unwrap_or("1k").to_string(),
                project_url: args.get("project_url").and_then(|v| v.as_str()).map(String::from),
                new_project: args.get("new_project").and_then(|v| v.as_bool()).unwrap_or(false),
                timeout_secs: args.get("timeout_secs").and_then(|v| v.as_u64()).unwrap_or(120),
                browser_id: None,
            };
            match run_generate(&client, paths, opts).await {
                Ok(summary) => mcp_text(serde_json::to_string_pretty(&summary).unwrap_or_default()),
                Err(e) => mcp_error(e),
            }
        }
        other => mcp_error(format!("Unknown tool: {other}")),
    }
}

async fn call_and_format(
    client: &RelayClient,
    method: &str,
    params: Value,
    timeout_ms: Option<u64>,
) -> Value {
    match client.call_cmd(None, method, params, timeout_ms).await {
        Ok(res) => mcp_text(serde_json::to_string_pretty(&res).unwrap_or_default()),
        Err(e) => mcp_error(e),
    }
}

fn mcp_text(text: String) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": false })
}

fn mcp_error(msg: String) -> Value {
    json!({ "content": [{ "type": "text", "text": msg }], "isError": true })
}

pub async fn run_mcp_stdio(paths: PondPaths, port: u16) -> Result<(), String> {
    let stdin = tokio::io::stdin();
    let stdout = Arc::new(Mutex::new(tokio::io::stdout()));
    let shared_client = RelayClient::new(&paths, port).ok().map(Arc::new);
    let paths = Arc::new(paths);
    let mut lines = BufReader::new(stdin).lines();
    let mut handles = Vec::new();

    while let Ok(Some(line)) = lines.next_line().await {
        let trimmed = line.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        let paths_cloned = Arc::clone(&paths);
        let client_cloned = shared_client.clone();
        let out_cloned = Arc::clone(&stdout);
        handles.push(tokio::spawn(async move {
            if let Some(resp) =
                handle_rpc_line_with_client(&trimmed, &paths_cloned, port, client_cloned).await
            {
                if let Ok(encoded) = serde_json::to_string(&resp) {
                    let mut guard = out_cloned.lock().await;
                    let _ = guard.write_all(format!("{encoded}\n").as_bytes()).await;
                    let _ = guard.flush().await;
                }
            }
        }));
    }
    for h in handles {
        let _ = h.await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[tokio::test]
    async fn mcp_initialize_and_tools_list() {
        let dir = TempDir::new().unwrap();
        let paths = PondPaths::from_home(dir.path().to_path_buf());

        let init_req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": { "name": "test" } }
        });
        let init_resp = handle_rpc_line(&init_req.to_string(), &paths, 19816)
            .await
            .unwrap();
        assert_eq!(init_resp["result"]["serverInfo"]["name"], "pond");
        assert_eq!(init_resp["result"]["protocolVersion"], "2024-11-05");

        let notif = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        assert!(handle_rpc_line(&notif.to_string(), &paths, 19816).await.is_none());

        let list_req = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" });
        let list_resp = handle_rpc_line(&list_req.to_string(), &paths, 19816)
            .await
            .unwrap();
        let tools = list_resp["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 8);
        assert!(tools.iter().any(|t| t["name"] == "pond_flow_generate"));
    }
}
