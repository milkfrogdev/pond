mod client;
mod config;
mod installer;
mod mcp;
mod protocol;
mod relay;
mod workflows;

use base64::Engine;
use clap::{Args, Parser, Subcommand};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use client::RelayClient;
use config::{resolve_relay_port, PondPaths};
use installer::{
    install_for_targets, install_windows_relay_task, start_windows_relay_task,
    uninstall_for_targets, uninstall_windows_relay_task, AgentTarget,
};
use workflows::flow::{run_generate, run_status, FlowGenerateOptions};

#[derive(Parser)]
#[command(name = "pond", version, about = "Pond — Self-contained AI browser bridge CLI & MCP")]
struct Cli {
    #[arg(long, global = true, help = "Override local relay port (default 19816)")]
    port: Option<u16>,

    #[arg(long, global = true, help = "Target specific paired browser id")]
    browser: Option<String>,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Start the local Pond HTTP/WebSocket relay in foreground
    Serve,
    /// Run the Pond stdio MCP server
    Mcp,
    /// Check relay status and connected browser extensions
    Status {
        #[arg(long)]
        json: bool,
    },
    /// Pair a browser extension or manage paired browsers
    Pair {
        #[arg(long, default_value_t = 180)]
        wait: u64,
        #[arg(long)]
        list: bool,
        #[arg(long)]
        revoke: Option<String>,
    },
    /// Manage background Windows Scheduled Task relay
    Relay {
        #[command(subcommand)]
        action: RelayAction,
    },
    /// Install Pond MCP config into AI clients and register background relay task
    Install {
        #[arg(long, value_enum, num_args = 1.., default_values_t = [AgentTarget::Antigravity])]
        agent: Vec<AgentTarget>,
        #[arg(long)]
        no_task: bool,
    },
    /// Remove Pond MCP config from AI clients and unregister background relay task
    Uninstall {
        #[arg(long, value_enum, num_args = 1.., default_values_t = [AgentTarget::All])]
        agent: Vec<AgentTarget>,
    },
    /// Open a URL in a Pond session tab
    Open {
        url: String,
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        json: bool,
    },
    /// Manage session and adopted tabs
    Tabs {
        #[command(subcommand)]
        action: TabsAction,
    },
    /// Print compact @e1..@eN interactive element snapshot
    Snapshot {
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
        #[arg(long, default_value_t = 120)]
        max_elements: usize,
        #[arg(long)]
        viewport_only: bool,
        #[arg(long)]
        scope: Option<String>,
        #[arg(long)]
        json: bool,
    },
    /// Extract readable text from main/article content of the page
    Read {
        #[arg(long)]
        scope: Option<String>,
        #[arg(long, default_value_t = 8000)]
        max_chars: usize,
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
        #[arg(long)]
        json: bool,
    },
    /// Select an option inside a native <select> element by value or label
    Select {
        target: String,
        value: String,
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
    },
    /// Attach local file(s) to an <input type="file"> element
    Upload {
        target: String,
        #[arg(required = true)]
        files: Vec<String>,
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
    },
    /// Navigate back in session tab history
    Back {
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
    },
    /// Navigate forward in session tab history
    Forward {
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
    },
    /// Reload the active session tab
    Reload {
        #[arg(long)]
        force: bool,
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
    },
    /// Click an element (@eN, CSS selector, or text=...)
    Click {
        target: String,
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
        #[arg(long)]
        force: bool,
    },
    /// Fill text into an input, textarea, or contenteditable field
    Fill {
        target: String,
        value: String,
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
    },
    /// Press a keyboard key (Enter, Escape, Tab, etc.)
    Press {
        key: String,
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
    },
    /// Wait for a selector to become visible
    Wait {
        target: String,
        #[arg(long, default_value_t = 15)]
        timeout: u64,
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
    },
    /// Evaluate a JavaScript expression in the active tab
    Eval {
        expr: String,
        #[arg(long)]
        main_world: bool,
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
        #[arg(long)]
        json: bool,
    },
    /// Capture a PNG screenshot to disk
    Screenshot {
        #[arg(long)]
        out: PathBuf,
        #[arg(long)]
        full_page: bool,
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
    },
    /// Pause and ask the user to complete login/CAPTCHA/2FA in-browser
    Handoff {
        message: String,
        #[arg(long, default_value_t = 600)]
        timeout: u64,
        #[arg(long, default_value = "default")]
        session: String,
        #[arg(long)]
        tab: Option<i64>,
    },
    /// Built-in Google Flow image generation workflow
    Flow(FlowArgs),
}

#[derive(Subcommand)]
enum RelayAction {
    Install,
    Start,
    Stop,
    Status,
}

#[derive(Subcommand)]
enum TabsAction {
    List {
        #[arg(long)]
        session: Option<String>,
        #[arg(long)]
        json: bool,
    },
    Close {
        #[arg(long)]
        tab: i64,
    },
    Adopt {
        #[arg(long)]
        tab: i64,
        #[arg(long, default_value = "default")]
        session: String,
    },
    GroupClose {
        #[arg(long, default_value = "default")]
        session: String,
    },
}

#[derive(Args)]
struct FlowArgs {
    #[command(subcommand)]
    action: FlowAction,
}

#[derive(Subcommand)]
enum FlowAction {
    /// Check Google Flow authentication state in connected browser
    Status {
        #[arg(long)]
        json: bool,
    },
    /// Generate image(s) via Google Flow and save directly to disk
    Generate {
        #[arg(long)]
        prompt: String,
        #[arg(long)]
        out: String,
        #[arg(long, default_value = "1:1")]
        aspect: String,
        #[arg(long, default_value_t = 1)]
        count: u8,
        #[arg(long)]
        model: Option<String>,
        #[arg(long)]
        thinking: Option<String>,
        #[arg(long, default_value = "1k")]
        quality: String,
        #[arg(long)]
        project_url: Option<String>,
        #[arg(long)]
        new_project: bool,
        #[arg(long, default_value_t = 120)]
        timeout: u64,
        #[arg(long)]
        json: bool,
    },
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse();
    let paths = match PondPaths::resolve() {
        Ok(p) => p,
        Err(e) => {
            eprintln!("ERROR: {e}");
            std::process::exit(1);
        }
    };
    let port = resolve_relay_port(cli.port);

    let exit_code = match run_cli(cli, paths, port).await {
        Ok(code) => code,
        Err(err) => {
            eprintln!("ERROR: {err}");
            if err.contains("AUTH_REQUIRED") {
                2
            } else {
                1
            }
        }
    };
    std::process::exit(exit_code);
}

async fn run_cli(cli: Cli, paths: PondPaths, port: u16) -> Result<i32, String> {
    let browser_id = cli.browser;

    match cli.command {
        Commands::Serve => {
            relay::run_serve(paths, port).await?;
            Ok(0)
        }
        Commands::Mcp => {
            mcp::run_mcp_stdio(paths, port).await?;
            Ok(0)
        }
        Commands::Status { json } => {
            let client = RelayClient::new(&paths, port)?;
            let st = match client.status().await {
                Ok(s) => s,
                Err(_) => {
                    if json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&json!({
                                "relay_running": false,
                                "port": port,
                                "browsers": []
                            }))
                            .unwrap()
                        );
                    } else {
                        println!("Pond relay: offline (127.0.0.1:{port})");
                    }
                    return Ok(4);
                }
            };
            if json {
                println!("{}", serde_json::to_string_pretty(&st).map_err(|e| e.to_string())?);
            } else {
                println!(
                    "Pond relay: running on 127.0.0.1:{} (v{}) | Connected browsers: {}",
                    st.port,
                    st.version,
                    st.browsers.len()
                );
                for b in &st.browsers {
                    println!("  - {} ({}, v{})", b.browser_name, b.browser_id, b.extension_version);
                }
            }
            Ok(0)
        }
        Commands::Pair { wait, list, revoke } => {
            let client = RelayClient::new(&paths, port)?;
            if list {
                let res = client.list_paired().await?;
                if res.browsers.is_empty() {
                    println!("No paired browsers yet.");
                } else {
                    for b in res.browsers {
                        println!(
                            "{}  {} (v{}, last seen {})",
                            b.browser_id, b.browser_name, b.extension_version, b.last_seen_at
                        );
                    }
                }
                return Ok(0);
            }
            if let Some(id) = revoke {
                let removed = client.revoke_pair(&id).await?;
                println!("Revoked {id}: {removed}");
                return Ok(if removed { 0 } else { 1 });
            }

            let started = client.start_pair().await?;
            println!("Pond pairing code (valid {}s): {}", started.expires_in_secs, started.code);
            println!("Open the Pond Chrome/Edge extension popup and paste this code.");

            if wait == 0 {
                return Ok(0);
            }
            let deadline = Instant::now() + Duration::from_secs(wait);
            let before_ids: Vec<String> = client
                .status()
                .await?
                .browsers
                .into_iter()
                .map(|b| b.browser_id)
                .collect();

            while Instant::now() < deadline {
                tokio::time::sleep(Duration::from_millis(800)).await;
                if let Ok(st) = client.status().await {
                    if !st.pending_pair {
                        for b in &st.browsers {
                            if !before_ids.contains(&b.browser_id) || !st.browsers.is_empty() {
                                println!("Paired and connected: {} ({})", b.browser_name, b.browser_id);
                                return Ok(0);
                            }
                        }
                    }
                }
            }
            Err(format!("Timed out after {wait}s waiting for extension pairing"))
        }
        Commands::Relay { action } => {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            match action {
                RelayAction::Install => {
                    install_windows_relay_task(&paths, &exe, port)?;
                    println!("Installed Windows Scheduled Task '{}'.", installer::RELAY_TASK_NAME);
                    Ok(0)
                }
                RelayAction::Start => {
                    let client = RelayClient::new(&paths, port)?;
                    let st = client.ensure_relay_running().await?;
                    println!("Pond relay running on 127.0.0.1:{}", st.port);
                    Ok(0)
                }
                RelayAction::Stop => {
                    let client = RelayClient::new(&paths, port)?;
                    client.shutdown().await?;
                    println!("Pond relay stopped.");
                    Ok(0)
                }
                RelayAction::Status => {
                    let client = RelayClient::new(&paths, port)?;
                    let st = client.status().await?;
                    println!("{}", serde_json::to_string_pretty(&st).map_err(|e| e.to_string())?);
                    Ok(0)
                }
            }
        }
        Commands::Install { agent, no_task } => {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let updated = install_for_targets(&agent, &exe, port)?;
            for line in updated {
                println!("Configured {line}");
            }
            if !no_task {
                install_windows_relay_task(&paths, &exe, port)?;
                let _ = start_windows_relay_task();
                println!("Registered & started Scheduled Task '{}'.", installer::RELAY_TASK_NAME);
            }
            Ok(0)
        }
        Commands::Uninstall { agent } => {
            let client = RelayClient::new(&paths, port)?;
            let _ = client.shutdown().await;
            let removed = uninstall_for_targets(&agent)?;
            for line in removed {
                println!("Removed Pond entry from {line}");
            }
            uninstall_windows_relay_task(&paths)?;
            println!("Uninstalled Pond relay task.");
            Ok(0)
        }
        Commands::Open { url, session, json } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(
                    browser_id,
                    "navigate",
                    json!({ "session": session, "url": url, "wait_until": "domcontentloaded" }),
                    Some(60_000),
                )
                .await?;
            print_result(&res, json);
            Ok(0)
        }
        Commands::Tabs { action } => {
            let client = RelayClient::new(&paths, port)?;
            match action {
                TabsAction::List { session, json } => {
                    let res = client
                        .call_cmd(browser_id, "tabs_list", json!({ "session": session }), Some(15_000))
                        .await?;
                    print_result(&res, json);
                }
                TabsAction::Close { tab } => {
                    let res = client
                        .call_cmd(browser_id, "tabs_close", json!({ "tab_id": tab }), Some(15_000))
                        .await?;
                    print_result(&res, false);
                }
                TabsAction::Adopt { tab, session } => {
                    let res = client
                        .call_cmd(
                            browser_id,
                            "tabs_adopt",
                            json!({ "tab_id": tab, "session": session }),
                            Some(15_000),
                        )
                        .await?;
                    print_result(&res, false);
                }
                TabsAction::GroupClose { session } => {
                    let res = client
                        .call_cmd(
                            browser_id,
                            "tabs_group_close",
                            json!({ "session": session }),
                            Some(15_000),
                        )
                        .await?;
                    print_result(&res, false);
                }
            }
            Ok(0)
        }
        Commands::Snapshot {
            session,
            tab,
            max_elements,
            viewport_only,
            scope,
            json,
        } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(
                    browser_id,
                    "snapshot",
                    json!({
                        "session": session,
                        "tab_id": tab,
                        "max_elements": max_elements,
                        "viewport_only": viewport_only,
                        "scope": scope
                    }),
                    Some(30_000),
                )
                .await?;
            if json {
                print_result(&res, true);
            } else {
                if let Some(url) = res.get("url").and_then(|v| v.as_str()) {
                    println!("URL: {url}");
                }
                if let Some(lines) = res.get("lines").and_then(|v| v.as_array()) {
                    for line in lines {
                        if let Some(s) = line.as_str() {
                            println!("{s}");
                        }
                    }
                }
            }
            Ok(0)
        }
        Commands::Read {
            scope,
            max_chars,
            session,
            tab,
            json,
        } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(
                    browser_id,
                    "read",
                    json!({ "session": session, "tab_id": tab, "scope": scope, "max_chars": max_chars }),
                    Some(20_000),
                )
                .await?;
            if json {
                print_result(&res, true);
            } else if let Some(text) = res.get("text").and_then(|v| v.as_str()) {
                println!("{text}");
            }
            Ok(0)
        }
        Commands::Select {
            target,
            value,
            session,
            tab,
        } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(
                    browser_id,
                    "select",
                    json!({ "session": session, "tab_id": tab, "target": target, "value": value }),
                    Some(20_000),
                )
                .await?;
            print_result(&res, false);
            Ok(0)
        }
        Commands::Upload {
            target,
            files,
            session,
            tab,
        } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(
                    browser_id,
                    "upload",
                    json!({ "session": session, "tab_id": tab, "target": target, "files": files }),
                    Some(20_000),
                )
                .await?;
            print_result(&res, false);
            Ok(0)
        }
        Commands::Back { session, tab } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(browser_id, "back", json!({ "session": session, "tab_id": tab }), Some(25_000))
                .await?;
            print_result(&res, false);
            Ok(0)
        }
        Commands::Forward { session, tab } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(browser_id, "forward", json!({ "session": session, "tab_id": tab }), Some(25_000))
                .await?;
            print_result(&res, false);
            Ok(0)
        }
        Commands::Reload { force, session, tab } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(browser_id, "reload", json!({ "session": session, "tab_id": tab, "force": force }), Some(25_000))
                .await?;
            print_result(&res, false);
            Ok(0)
        }
        Commands::Click {
            target,
            session,
            tab,
            force,
        } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(
                    browser_id,
                    "click",
                    json!({ "session": session, "tab_id": tab, "target": target, "force": force }),
                    Some(30_000),
                )
                .await?;
            print_result(&res, false);
            Ok(0)
        }
        Commands::Fill {
            target,
            value,
            session,
            tab,
        } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(
                    browser_id,
                    "fill",
                    json!({ "session": session, "tab_id": tab, "target": target, "value": value }),
                    Some(30_000),
                )
                .await?;
            print_result(&res, false);
            Ok(0)
        }
        Commands::Press { key, session, tab } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(
                    browser_id,
                    "press",
                    json!({ "session": session, "tab_id": tab, "key": key }),
                    Some(15_000),
                )
                .await?;
            print_result(&res, false);
            Ok(0)
        }
        Commands::Wait {
            target,
            timeout,
            session,
            tab,
        } => {
            let client = RelayClient::new(&paths, port)?;
            let timeout_ms = timeout * 1000;
            let res = client
                .call_cmd(
                    browser_id,
                    "wait",
                    json!({ "session": session, "tab_id": tab, "target": target, "timeout_ms": timeout_ms }),
                    Some(timeout_ms + 5_000),
                )
                .await?;
            print_result(&res, false);
            Ok(0)
        }
        Commands::Eval {
            expr,
            main_world,
            session,
            tab,
            json,
        } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(
                    browser_id,
                    "eval",
                    json!({
                        "session": session,
                        "tab_id": tab,
                        "value": expr,
                        "world": if main_world { "main" } else { "isolated" }
                    }),
                    Some(30_000),
                )
                .await?;
            print_result(&res, json);
            Ok(0)
        }
        Commands::Screenshot {
            out,
            full_page,
            session,
            tab,
        } => {
            let client = RelayClient::new(&paths, port)?;
            let res = client
                .call_cmd(
                    browser_id,
                    "screenshot",
                    json!({ "session": session, "tab_id": tab, "full_page": full_page }),
                    Some(30_000),
                )
                .await?;
            let b64 = res
                .get("base64")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing base64 screenshot payload".to_string())?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|e| e.to_string())?;
            if let Some(parent) = out.parent() {
                if !parent.as_os_str().is_empty() {
                    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
            }
            fs::write(&out, &bytes).map_err(|e| e.to_string())?;
            println!("Saved screenshot ({} bytes) to {}", bytes.len(), out.display());
            Ok(0)
        }
        Commands::Handoff {
            message,
            timeout,
            session,
            tab,
        } => {
            let client = RelayClient::new(&paths, port)?;
            let timeout_ms = timeout * 1000;
            let res = client
                .call_cmd(
                    browser_id,
                    "handoff",
                    json!({ "session": session, "tab_id": tab, "message": message, "timeout_ms": timeout_ms }),
                    Some(timeout_ms + 5_000),
                )
                .await?;
            print_result(&res, false);
            Ok(0)
        }
        Commands::Flow(flow_args) => {
            let client = RelayClient::new(&paths, port)?;
            match flow_args.action {
                FlowAction::Status { json } => {
                    let res = run_status(&client, &paths, browser_id.as_deref()).await?;
                    print_result(&res, json);
                    let authed = res
                        .get("authenticated")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    Ok(if authed { 0 } else { 2 })
                }
                FlowAction::Generate {
                    prompt,
                    out,
                    aspect,
                    count,
                    model,
                    thinking,
                    quality,
                    project_url,
                    new_project,
                    timeout,
                    json,
                } => {
                    let res = run_generate(
                        &client,
                        &paths,
                        FlowGenerateOptions {
                            prompt,
                            out_path: out,
                            aspect,
                            count,
                            model,
                            thinking,
                            quality,
                            project_url,
                            new_project,
                            timeout_secs: timeout,
                            browser_id,
                        },
                    )
                    .await?;
                    if json {
                        println!("{}", serde_json::to_string_pretty(&res).map_err(|e| e.to_string())?);
                    } else {
                        for item in &res.outputs {
                            println!(
                                "Saved: {} ({}x{}, {} bytes)",
                                item.path, item.width, item.height, item.bytes
                            );
                        }
                        println!(
                            "Project: {} | Elapsed: {}s | Warm hit: {}",
                            res.project_url, res.elapsed_secs, res.warm_hit
                        );
                    }
                    Ok(0)
                }
            }
        }
    }
}

fn print_result(val: &Value, json: bool) {
    if json {
        println!("{}", serde_json::to_string_pretty(val).unwrap_or_default());
    } else {
        println!("{}", serde_json::to_string(val).unwrap_or_default());
    }
}
