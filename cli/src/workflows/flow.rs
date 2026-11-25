use base64::Engine;
use image::{GenericImageView, ImageFormat};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::client::RelayClient;
use crate::config::{load_default_flow_project, save_default_flow_project, PairedStore, PondPaths};

pub const FLOW_URL: &str = "https://flow.google.com";
pub const FLOW_SESSION: &str = "pond-flow";

#[derive(Debug, Clone)]
pub struct FlowGenerateOptions {
    pub prompt: String,
    pub out_path: String,
    pub aspect: String,
    pub count: u8,
    pub model: Option<String>,
    pub thinking: Option<String>,
    pub quality: String,
    pub project_url: Option<String>,
    pub new_project: bool,
    pub timeout_secs: u64,
    pub browser_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlowOutputItem {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub suggested_filename: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlowGenerateResult {
    pub ok: bool,
    pub warm_hit: bool,
    pub project_url: String,
    pub prompt: String,
    pub aspect: String,
    pub count: u8,
    pub quality: String,
    pub model: String,
    pub elapsed_secs: f64,
    pub outputs: Vec<FlowOutputItem>,
}

pub fn aspect_icon(aspect: &str) -> Result<&'static str, String> {
    match aspect {
        "16:9" => Ok("crop_16_9"),
        "4:3" => Ok("crop_landscape"),
        "1:1" => Ok("crop_square"),
        "3:4" => Ok("crop_portrait"),
        "9:16" => Ok("crop_9_16"),
        other => Err(format!("Unsupported aspect ratio '{other}' (use 16:9, 4:3, 1:1, 3:4, 9:16)")),
    }
}

pub fn resolve_model_label(model: Option<&str>) -> Option<String> {
    let raw = model?.trim();
    if raw.is_empty() {
        return None;
    }
    let mapped = match raw.to_ascii_lowercase().as_str() {
        "2.1" | "nano-banana-2.1" => "Nano Banana 2.1",
        "pro" | "nano-banana-pro" => "Nano Banana Pro",
        "lite" | "nano-banana-2-lite" => "Nano Banana 2 Lite",
        _ => raw,
    };
    Some(mapped.to_string())
}

pub fn resolve_thinking_label(thinking: Option<&str>) -> Result<Option<&'static str>, String> {
    match thinking.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        None | Some("") => Ok(None),
        Some("low") => Ok(Some("Low")),
        Some("medium") => Ok(Some("Medium")),
        Some("high") => Ok(Some("High")),
        Some(other) => Err(format!("Unsupported thinking level '{other}' (use low, medium, high)")),
    }
}

pub fn resolve_quality_label(quality: &str) -> Result<&'static str, String> {
    match quality.trim().to_ascii_lowercase().as_str() {
        "1k" => Ok("1K"),
        "2k" => Ok("2K"),
        other => Err(format!("Unsupported quality '{other}' (use 1k or 2k)")),
    }
}

pub fn resolve_output_path(out_arg: &str, count: u8, idx: u8, suggested_name: &str) -> PathBuf {
    let raw = PathBuf::from(out_arg);
    let is_dir_target = out_arg.ends_with('/') || out_arg.ends_with('\\') || raw.is_dir();
    if is_dir_target {
        let suggested = Path::new(if suggested_name.is_empty() {
            "flow_image.jpg"
        } else {
            suggested_name
        });
        let name = if count == 1 {
            suggested
                .file_name()
                .map(|s| s.to_os_string())
                .unwrap_or_else(|| "flow_image.jpg".into())
        } else {
            let stem = suggested
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("flow_image");
            let ext = suggested
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("jpg");
            format!("{stem}_{idx}.{ext}").into()
        };
        return raw.join(name);
    }

    if count == 1 {
        return raw;
    }
    let stem = raw.file_stem().and_then(|s| s.to_str()).unwrap_or("flow");
    let ext = raw.extension().and_then(|s| s.to_str()).unwrap_or("jpg");
    raw.with_file_name(format!("{stem}_{idx}.{ext}"))
}

pub fn save_decoded_image(bytes: &[u8], mime_type: &str, target_path: &Path) -> Result<(u32, u32, u64), String> {
    if let Some(parent) = target_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }

    let decoded = image::load_from_memory(bytes)
        .map_err(|e| format!("Failed to decode Flow image bytes: {e}"))?;
    let (width, height) = decoded.dimensions();
    let ext = target_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("jpg")
        .to_ascii_lowercase();

    let is_jpeg_src = mime_type.contains("jpeg") || mime_type.contains("jpg") || bytes.starts_with(&[0xFF, 0xD8]);
    let is_png_src = mime_type.contains("png") || bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]);

    if ((ext == "jpg" || ext == "jpeg") && is_jpeg_src) || (ext == "png" && is_png_src) {
        fs::write(target_path, bytes).map_err(|e| e.to_string())?;
    } else {
        let mut out_buf = Vec::new();
        let mut cursor = Cursor::new(&mut out_buf);
        match ext.as_str() {
            "png" => decoded
                .write_to(&mut cursor, ImageFormat::Png)
                .map_err(|e| e.to_string())?,
            "webp" => decoded
                .write_to(&mut cursor, ImageFormat::WebP)
                .map_err(|e| e.to_string())?,
            _ => decoded
                .to_rgb8()
                .write_to(&mut cursor, ImageFormat::Jpeg)
                .map_err(|e| e.to_string())?,
        }
        fs::write(target_path, out_buf).map_err(|e| e.to_string())?;
    }

    let size = fs::metadata(target_path).map_err(|e| e.to_string())?.len();
    Ok((width, height, size))
}

async fn eval_in_flow(
    client: &RelayClient,
    browser_id: Option<&str>,
    expr: &str,
    main_world: bool,
) -> Result<Value, String> {
    let res = client
        .call_cmd(
            browser_id.map(String::from),
            "eval",
            json!({
                "session": FLOW_SESSION,
                "value": expr,
                "world": if main_world { "main" } else { "isolated" }
            }),
            Some(20_000),
        )
        .await?;
    Ok(res.get("value").cloned().unwrap_or(Value::Null))
}

async fn wait_for_flow(
    client: &RelayClient,
    browser_id: Option<&str>,
    target: &str,
    timeout_ms: u64,
) -> Result<(), String> {
    client
        .call_cmd(
            browser_id.map(String::from),
            "wait",
            json!({
                "session": FLOW_SESSION,
                "target": target,
                "timeout_ms": timeout_ms
            }),
            Some(timeout_ms + 5_000),
        )
        .await?;
    Ok(())
}

async fn click_flow(
    client: &RelayClient,
    browser_id: Option<&str>,
    target: &str,
    timeout_ms: u64,
) -> Result<(), String> {
    client
        .call_cmd(
            browser_id.map(String::from),
            "click",
            json!({
                "session": FLOW_SESSION,
                "target": target,
                "timeout_ms": timeout_ms
            }),
            Some(timeout_ms + 5_000),
        )
        .await?;
    Ok(())
}

async fn ensure_connected_browser(
    client: &RelayClient,
    paths: &PondPaths,
) -> Result<crate::protocol::StatusResponse, String> {
    let mut st = client.ensure_relay_running().await?;
    if !st.browsers.is_empty() {
        return Ok(st);
    }
    let has_paired = PairedStore::load(&paths.paired_browsers_path)
        .map(|s| !s.browsers.is_empty())
        .unwrap_or(false);
    if has_paired {
        let deadline = Instant::now() + Duration::from_secs(6);
        while Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(350)).await;
            if let Ok(next) = client.status().await {
                if !next.browsers.is_empty() {
                    return Ok(next);
                }
                st = next;
            }
        }
    }
    Ok(st)
}

pub async fn run_status(
    client: &RelayClient,
    paths: &PondPaths,
    browser_id: Option<&str>,
) -> Result<Value, String> {
    let st = ensure_connected_browser(client, paths).await?;
    if st.browsers.is_empty() {
        return Err("No Pond browser extension connected. Pair your Chrome/Edge extension first.".to_string());
    }

    let nav = client
        .call_cmd(
            browser_id.map(String::from),
            "navigate",
            json!({ "session": FLOW_SESSION, "url": FLOW_URL, "wait_until": "domcontentloaded" }),
            Some(45_000),
        )
        .await?;
    let _ = wait_for_flow(client, browser_id, "button, a", 15_000).await;
    tokio::time::sleep(Duration::from_millis(500)).await;

    let probe = eval_in_flow(
        client,
        browser_id,
        "({ url: location.href, title: document.title, body: (document.body?.innerText || '').slice(0, 2600) })",
        false,
    )
    .await?;
    let url = probe
        .get("url")
        .and_then(|v| v.as_str())
        .or_else(|| nav.get("url").and_then(|v| v.as_str()))
        .unwrap_or("");
    let body = probe.get("body").and_then(|v| v.as_str()).unwrap_or("");
    let lowered = url.to_ascii_lowercase();
    let unauth = lowered.contains("accounts.google.com")
        || lowered.contains("/about")
        || ((body.contains("Create with Flow") || body.contains("使用 Google Flow 创建")) && body.len() < 2500);

    Ok(json!({
        "authenticated": !unauth && lowered.contains("flow.google.com"),
        "url": url,
        "title": probe.get("title").and_then(|v| v.as_str()).unwrap_or(""),
        "default_project_url": load_default_flow_project(paths),
        "browsers": st.browsers
    }))
}

pub async fn run_generate(
    client: &RelayClient,
    paths: &PondPaths,
    opts: FlowGenerateOptions,
) -> Result<FlowGenerateResult, String> {
    if !(1..=4).contains(&opts.count) {
        return Err("--count must be between 1 and 4".to_string());
    }
    let icon = aspect_icon(&opts.aspect)?;
    let model_label = resolve_model_label(opts.model.as_deref());
    let thinking_label = resolve_thinking_label(opts.thinking.as_deref())?;
    let quality_label = resolve_quality_label(&opts.quality)?;
    let started = Instant::now();
    let bid = opts.browser_id.as_deref();

    let st = ensure_connected_browser(client, paths).await?;
    if st.browsers.is_empty() {
        return Err("No Pond browser extension connected. Open Chrome/Edge with Pond paired first.".to_string());
    }

    let desired_project = if opts.new_project {
        None
    } else {
        opts.project_url.clone().or_else(|| load_default_flow_project(paths))
    };

    // 1. Check whether warm session tab is already parked in desired project
    let tabs_res = client
        .call_cmd(
            bid.map(String::from),
            "tabs_list",
            json!({ "session": FLOW_SESSION }),
            Some(10_000),
        )
        .await?;
    let existing_url = tabs_res
        .get("tabs")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|t| t.get("url"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let mut warm_hit = false;
    if let Some(ref target_proj) = desired_project {
        if existing_url.starts_with(target_proj) && !existing_url.contains("/edit/") {
            warm_hit = true;
        } else if existing_url.starts_with(target_proj) && existing_url.contains("/edit/") {
            let _ = click_flow(
                client,
                bid,
                "button[aria-label=\"Done editing\"], button[aria-label=\"Back button to go to previous page\"]",
                10_000,
            )
            .await;
            tokio::time::sleep(Duration::from_millis(600)).await;
            let now_url = eval_in_flow(client, bid, "location.href", false).await?;
            if now_url
                .as_str()
                .is_some_and(|u| u.starts_with(target_proj) && !u.contains("/edit/"))
            {
                warm_hit = true;
            }
        }
    }

    if !warm_hit {
        let nav_url = desired_project.as_deref().unwrap_or(FLOW_URL);
        client
            .call_cmd(
                bid.map(String::from),
                "navigate",
                json!({ "session": FLOW_SESSION, "url": nav_url, "wait_until": "domcontentloaded" }),
                Some(45_000),
            )
            .await?;
        let _ = wait_for_flow(
            client,
            bid,
            "button[aria-label=\"Flow Agent\"], button:has-text(\"New project\"), a[href*=\"accounts\"], button:has-text(\"Create with Flow\"), button:has-text(\"使用 Google Flow 创建\")",
            20_000,
        )
        .await;
        tokio::time::sleep(Duration::from_millis(600)).await;
    }

    // 2. Auth check
    let auth_probe = eval_in_flow(
        client,
        bid,
        "({ url: location.href, body: (document.body?.innerText || '').slice(0, 2600) })",
        false,
    )
    .await?;
    let cur_url = auth_probe.get("url").and_then(|v| v.as_str()).unwrap_or("");
    let body = auth_probe.get("body").and_then(|v| v.as_str()).unwrap_or("");
    let lower_url = cur_url.to_ascii_lowercase();
    if lower_url.contains("accounts.google.com")
        || lower_url.contains("/about")
        || ((body.contains("Create with Flow") || body.contains("使用 Google Flow 创建")) && body.len() < 2500)
    {
        return Err(format!("AUTH_REQUIRED: Not signed in to Google Flow ({cur_url})"));
    }

    // 3. Create project if still on homepage (retry click once if SPA swallows initial click)
    let mut project_url = cur_url.to_string();
    if !lower_url.contains("/project/") {
        click_flow(client, bid, "button:has-text(\"New project\")", 15_000).await?;
        if wait_for_flow(client, bid, "button[aria-label=\"Flow Agent\"]", 15_000)
            .await
            .is_err()
        {
            let maybe_url = eval_in_flow(client, bid, "location.href", false)
                .await
                .ok()
                .and_then(|v| v.as_str().map(String::from))
                .unwrap_or_default();
            if !maybe_url.to_ascii_lowercase().contains("/project/") {
                let _ = click_flow(client, bid, "button:has-text(\"New project\")", 10_000).await;
            }
            wait_for_flow(client, bid, "button[aria-label=\"Flow Agent\"]", 25_000).await?;
        }
        project_url = eval_in_flow(client, bid, "location.href", false)
            .await?
            .as_str()
            .unwrap_or("")
            .to_string();
    }
    let _ = save_default_flow_project(paths, &project_url);

    // 4. Close side panel if open and ensure Direct Mode (`spark_off`)
    let panel_close_visible = eval_in_flow(
        client,
        bid,
        "(() => { const b = document.querySelector('button[aria-label=\"Close\"]'); return Boolean(b && b.offsetParent !== null); })()",
        false,
    )
    .await?
    .as_bool()
    .unwrap_or(false);
    if panel_close_visible {
        let _ = click_flow(client, bid, "button[aria-label=\"Close\"]", 5_000).await;
    }

    wait_for_flow(client, bid, "button[aria-label=\"Flow Agent\"]", 15_000).await?;
    let toggle_text = eval_in_flow(
        client,
        bid,
        "(document.querySelector('button[aria-label=\"Flow Agent\"]')?.innerText || '').trim()",
        false,
    )
    .await?;
    if toggle_text.as_str() == Some("spark") {
        click_flow(client, bid, "button[aria-label=\"Flow Agent\"]", 10_000).await?;
    }

    // 5. Smart Settings check (skip popup if already configured identically)
    wait_for_flow(client, bid, "button[aria-label=\"Settings trigger\"]", 10_000).await?;
    let trigger_text = eval_in_flow(
        client,
        bid,
        "(document.querySelector('button[aria-label=\"Settings trigger\"]')?.innerText || '').trim()",
        false,
    )
    .await?
    .as_str()
    .unwrap_or("")
    .to_string();

    let count_marker = format!("x{}", opts.count);
    let model_matched = match &model_label {
        Some(m) => trigger_text.to_ascii_lowercase().contains(&m.to_ascii_lowercase()),
        None => true,
    };
    let needs_settings = !(trigger_text.contains(icon)
        && trigger_text.contains(&count_marker)
        && model_matched
        && thinking_label.is_none());

    if needs_settings {
        click_flow(client, bid, "button[aria-label=\"Settings trigger\"]", 10_000).await?;
        wait_for_flow(client, bid, "button[role=\"radio\"]:has-text(\"Image\")", 10_000).await?;
        click_flow(client, bid, "button[role=\"radio\"]:has-text(\"Image\")", 10_000).await?;
        click_flow(client, bid, &format!("button[role=\"radio\"]:has-text(\"{}\")", opts.aspect), 10_000).await?;
        click_flow(client, bid, &format!("button[role=\"radio\"]:has-text(\"x{}\")", opts.count), 10_000).await?;
        if let Some(thinking) = thinking_label {
            click_flow(client, bid, &format!("button[role=\"radio\"]:has-text(\"{thinking}\")"), 10_000).await?;
        }
        if let Some(ref model_name) = model_label {
            let current_model = eval_in_flow(
                client,
                bid,
                "(document.querySelector('button[aria-label=\"Select model family\"]')?.innerText || '').trim()",
                false,
            )
            .await?;
            if !current_model
                .as_str()
                .unwrap_or("")
                .to_ascii_lowercase()
                .contains(&model_name.to_ascii_lowercase())
            {
                click_flow(client, bid, "button[aria-label=\"Select model family\"]", 10_000).await?;
                let opt_sel = format!(
                    "[role=\"menuitem\"]:has-text(\"{model_name}\"), [role=\"option\"]:has-text(\"{model_name}\"), button:has-text(\"{model_name}\")"
                );
                wait_for_flow(client, bid, &opt_sel, 10_000).await?;
                click_flow(client, bid, &opt_sel, 10_000).await?;
            }
        }
        client
            .call_cmd(
                bid.map(String::from),
                "press",
                json!({ "session": FLOW_SESSION, "key": "Escape" }),
                Some(5_000),
            )
            .await?;
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    // 6. Snapshot existing rendered image tile URLs before submitting
    if !warm_hit && desired_project.is_some() {
        let tile_wait_deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < tile_wait_deadline {
            let ready = eval_in_flow(
                client,
                bid,
                "Boolean(document.querySelector('flow-image-tile img[src*=\"/asb/\"]')?.naturalWidth >= 256 || (document.body?.innerText || '').includes('Start creating or drop media'))",
                false,
            )
            .await
            .ok()
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
            if ready {
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }

    let before_srcs: Vec<String> = serde_json::from_value(
        eval_in_flow(
            client,
            bid,
            "Array.from(document.querySelectorAll('img[alt*=\"Tile displaying\"], img[src*=\"flow.google.com/asb/\"]')).filter(i => i.naturalWidth >= 256 && (i.currentSrc || i.src || '').includes('/asb/')).map(i => i.currentSrc || i.src)",
            false,
        )
        .await?,
    )
    .unwrap_or_default();

    // 7. Fill prompt and click Start generation
    client
        .call_cmd(
            bid.map(String::from),
            "fill",
            json!({
                "session": FLOW_SESSION,
                "target": "div[role=\"textbox\"][aria-label=\"What do you want to create?\"]",
                "value": opts.prompt
            }),
            Some(15_000),
        )
        .await?;

    for _ in 0..15 {
        let disabled = eval_in_flow(
            client,
            bid,
            "Boolean(document.querySelector('button[aria-label=\"Start generation\"]')?.disabled)",
            false,
        )
        .await?
        .as_bool()
        .unwrap_or(true);
        if !disabled {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    click_flow(client, bid, "button[aria-label=\"Start generation\"]", 10_000).await?;

    // 8. Poll for `count` new generated tile images
    let deadline = Instant::now() + Duration::from_secs(opts.timeout_secs);
    let mut new_srcs: Vec<String> = Vec::new();
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(450)).await;
        let current_srcs: Vec<String> = serde_json::from_value(
            eval_in_flow(
                client,
                bid,
                "Array.from(document.querySelectorAll('img[alt*=\"Tile displaying\"], img[src*=\"flow.google.com/asb/\"]')).filter(i => i.naturalWidth >= 256 && (i.currentSrc || i.src || '').includes('/asb/')).map(i => i.currentSrc || i.src)",
                false,
            )
            .await?,
        )
        .unwrap_or_default();

        new_srcs = current_srcs
            .into_iter()
            .filter(|s| !before_srcs.contains(s))
            .collect();
        if new_srcs.len() >= opts.count as usize {
            new_srcs.truncate(opts.count as usize);
            break;
        }
    }

    if new_srcs.len() < opts.count as usize {
        return Err(format!(
            "Timed out after {}s waiting for {} generated image(s) (got {})",
            opts.timeout_secs,
            opts.count,
            new_srcs.len()
        ));
    }

    // 9. Capture each tile via page-world Blob interceptor and return cleanly to /project/
    let capture_timeout_ms = if opts.quality.eq_ignore_ascii_case("2k") {
        180_000u64
    } else {
        120_000u64
    };
    let mut outputs = Vec::new();
    for (idx, src) in new_srcs.iter().enumerate() {
        let escaped_src = src.replace('\\', "\\\\").replace('"', "\\\"");
        click_flow(client, bid, &format!("img[src=\"{escaped_src}\"]"), 15_000).await?;
        wait_for_flow(client, bid, "button[aria-label=\"Download media\"]", 15_000).await?;

        client
            .call_cmd(
                bid.map(String::from),
                "capture_arm",
                json!({ "session": FLOW_SESSION }),
                Some(10_000),
            )
            .await?;

        click_flow(client, bid, "button[aria-label=\"Download media\"]", 15_000).await?;
        let quality_sel = format!("button[role=\"menuitem\"]:has-text(\"{quality_label}\")");
        wait_for_flow(client, bid, &quality_sel, 10_000).await?;
        click_flow(client, bid, &quality_sel, 15_000).await?;

        let cap = client
            .call_cmd(
                bid.map(String::from),
                "capture_read",
                json!({ "session": FLOW_SESSION, "timeout_ms": capture_timeout_ms }),
                Some(capture_timeout_ms + 5_000),
            )
            .await?;

        let b64 = cap
            .get("base64")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "capture_read returned empty base64 payload".to_string())?;
        let mime = cap
            .get("mimeType")
            .and_then(|v| v.as_str())
            .unwrap_or("image/jpeg");
        let suggested = cap
            .get("filename")
            .and_then(|v| v.as_str())
            .unwrap_or("flow_image.jpg")
            .to_string();

        let raw_bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("Invalid base64 image payload: {e}"))?;
        let target_path = resolve_output_path(&opts.out_path, opts.count, (idx + 1) as u8, &suggested);
        let (width, height, byte_len) = save_decoded_image(&raw_bytes, mime, &target_path)?;
        let abs_path = fs::canonicalize(&target_path).unwrap_or(target_path);

        outputs.push(FlowOutputItem {
            path: abs_path.to_string_lossy().to_string(),
            width,
            height,
            bytes: byte_len,
            suggested_filename: suggested,
        });

        let _ = click_flow(
            client,
            bid,
            "button[aria-label=\"Done editing\"], button[aria-label=\"Back button to go to previous page\"]",
            10_000,
        )
        .await;
        tokio::time::sleep(Duration::from_millis(400)).await;
    }

    Ok(FlowGenerateResult {
        ok: true,
        warm_hit,
        project_url,
        prompt: opts.prompt,
        aspect: opts.aspect,
        count: opts.count,
        quality: opts.quality,
        model: model_label.unwrap_or_else(|| "default".to_string()),
        elapsed_secs: (started.elapsed().as_secs_f64() * 100.0).round() / 100.0,
        outputs,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgb};
    use tempfile::TempDir;

    #[test]
    fn aspect_and_model_helpers_work() {
        assert_eq!(aspect_icon("16:9").unwrap(), "crop_16_9");
        assert_eq!(aspect_icon("1:1").unwrap(), "crop_square");
        assert!(aspect_icon("21:9").is_err());

        assert_eq!(resolve_model_label(Some("2.1")).as_deref(), Some("Nano Banana 2.1"));
        assert_eq!(resolve_model_label(Some("pro")).as_deref(), Some("Nano Banana Pro"));
        assert_eq!(resolve_model_label(Some("lite")).as_deref(), Some("Nano Banana 2 Lite"));
        assert_eq!(resolve_model_label(None), None);
    }

    #[test]
    fn resolve_output_path_handles_single_multi_and_dir() {
        let single = resolve_output_path("out/hero.png", 1, 1, "flow.jpg");
        assert_eq!(single, PathBuf::from("out/hero.png"));

        let multi = resolve_output_path("out/batch.jpg", 2, 2, "flow.jpg");
        assert_eq!(multi, PathBuf::from("out/batch_2.jpg"));

        let dir_target = resolve_output_path("out\\", 1, 1, "desk.jpg");
        assert_eq!(dir_target, PathBuf::from("out\\desk.jpg"));
    }

    #[test]
    fn save_decoded_image_converts_jpeg_to_png() {
        let dir = TempDir::new().unwrap();
        let img = ImageBuffer::from_pixel(32, 18, Rgb([40u8, 120u8, 80u8]));
        let mut jpeg_bytes = Vec::new();
        img.write_to(&mut Cursor::new(&mut jpeg_bytes), ImageFormat::Jpeg)
            .unwrap();

        let target = dir.path().join("converted.png");
        let (w, h, len) = save_decoded_image(&jpeg_bytes, "image/jpeg", &target).unwrap();
        assert_eq!((w, h), (32, 18));
        assert!(len > 0);
        let reloaded = image::open(&target).unwrap();
        assert_eq!(reloaded.dimensions(), (32, 18));
        let raw_out = fs::read(&target).unwrap();
        assert!(raw_out.starts_with(&[0x89, 0x50, 0x4E, 0x47]));
    }
}
