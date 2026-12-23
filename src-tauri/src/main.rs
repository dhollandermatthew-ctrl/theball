// Prevents extra terminal window on Windows in release
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use reqwest::Client;
use serde::Deserialize;
use tauri::{command, Manager};

// For reading/writing JSON state
use std::fs;
use std::path::PathBuf;

#[derive(Deserialize)]
struct TranscriptionResponse {
    text: String,
}

// -------------------------------------------------------------
// Whisper Transcription Command (Groq)
// -------------------------------------------------------------
#[command]
async fn transcribe_audio(audio: Vec<u8>, api_key: String) -> Result<String, String> {
    // Build client with timeout
    let client = Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    let part = reqwest::multipart::Part::bytes(audio)
        .file_name("audio.webm")
        .mime_str("audio/webm")
        .map_err(|e| format!("Mime error: {e}"))?;

    let form = reqwest::multipart::Form::new()
        .text("model", "whisper-large-v3")
        .part("file", part);

    // Try to send request with better error handling
    let res = client
        .post("https://api.groq.com/openai/v1/audio/transcriptions")
        .bearer_auth(api_key)
        .multipart(form)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                format!("Request timed out (30s). Check your internet connection.")
            } else if e.is_connect() {
                format!("Cannot connect to Groq API. Check your internet connection or try again later.")
            } else if e.is_request() {
                format!("Request failed: {}. You may be offline.", e)
            } else {
                format!("Network error: {}. Check your internet connection.", e)
            }
        })?;

    let status = res.status();
    let body = res
        .text()
        .await
        .map_err(|e| format!("Response read error: {e}"))?;

    if !status.is_success() {
        return Err(format!("Groq API error {status}: {body}"));
    }

    let parsed: TranscriptionResponse =
        serde_json::from_str(&body).map_err(|e| format!("JSON parse error: {e}, body: {body}"))?;

    Ok(parsed.text)
}

//
// -------------------------------------------------------------
// File-based persistence for Zustand (read/write state.json)
// -------------------------------------------------------------
fn state_file_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve app data dir: {e}"))?;

    Ok(dir.join("state.json"))
}

#[command]
async fn read_data_file(app: tauri::AppHandle) -> Result<String, String> {
    let path = state_file_path(&app)?;

    if !path.exists() {
        return Ok("{}".into());
    }

    fs::read_to_string(path).map_err(|e| format!("Failed to read file: {e}"))
}

#[command]
async fn write_data_file(app: tauri::AppHandle, contents: String) -> Result<(), String> {
    let path = state_file_path(&app)?;

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create dirs: {e}"))?;
    }

    fs::write(path, contents).map_err(|e| format!("Failed to write file: {e}"))
}

//
// -------------------------------------------------------------
// Tauri Entry
// -------------------------------------------------------------
#[tauri::command]
fn save_to_downloads(filename: String, content: String) -> Result<String, String> {
    let home = std::env::var("HOME").map_err(|e| format!("HOME env not set: {}", e))?;
    let path = std::path::PathBuf::from(&home)
        .join("Downloads")
        .join(&filename);
    std::fs::write(&path, content.as_bytes())
        .map_err(|e| format!("Write failed to {}: {}", path.display(), e))?;
    Ok(path.display().to_string())
}

#[tauri::command]
fn reveal_in_finder(path: String) -> Result<(), String> {
    std::process::Command::new("open")
        .arg("-R")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("Failed to open Finder: {}", e))?;
    Ok(())
}

// -------------------------------------------------------------
// Knowledge file storage:
//   ~/Documents/Claude/Projects/Me & My Work/05. Knowledge/
// Sits beside the artifacts folder in the same project tree.
// -------------------------------------------------------------

fn knowledge_dir() -> Result<std::path::PathBuf, String> {
    let home = std::env::var("HOME").map_err(|e| format!("HOME env not set: {}", e))?;
    let dir = std::path::PathBuf::from(&home)
        .join("Documents")
        .join("Claude")
        .join("Projects")
        .join("Me & My Work")
        .join("05. Knowledge");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create Knowledge dir: {}", e))?;
    Ok(dir)
}

#[tauri::command]
fn save_knowledge_file(filename: String, data: Vec<u8>) -> Result<String, String> {
    let dir = knowledge_dir()?;
    let desired = dir.join(&filename);

    // Avoid overwriting: append a counter suffix if the file already exists
    let final_path = if !desired.exists() {
        desired
    } else {
        let stem = std::path::Path::new(&filename)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&filename)
            .to_string();
        let ext = std::path::Path::new(&filename)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        let mut counter = 1u32;
        loop {
            let candidate = if ext.is_empty() {
                dir.join(format!("{} ({})", stem, counter))
            } else {
                dir.join(format!("{} ({}).{}", stem, counter, ext))
            };
            if !candidate.exists() {
                break candidate;
            }
            counter += 1;
        }
    };

    std::fs::write(&final_path, &data)
        .map_err(|e| format!("Failed to write file: {}", e))?;
    Ok(final_path.to_string_lossy().to_string())
}

#[tauri::command]
fn read_knowledge_file(path: String) -> Result<Vec<u8>, String> {
    std::fs::read(&path).map_err(|e| format!("Failed to read file: {}", e))
}

#[tauri::command]
fn delete_knowledge_file(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if p.exists() {
        std::fs::remove_file(p).map_err(|e| format!("Failed to delete file: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
fn open_knowledge_file(path: String) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("Failed to open file: {}", e))?;
    Ok(())
}

// -------------------------------------------------------------
// Task attachment: save a file to app_data_dir/attachments/{task_id}/{filename}
// Returns the absolute path so the frontend can open it later.
// -------------------------------------------------------------
#[tauri::command]
async fn save_attachment(app: tauri::AppHandle, task_id: String, filename: String, data: Vec<u8>) -> Result<String, String> {
    let dir = app.path().app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?
        .join("attachments")
        .join(&task_id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create attachments dir: {}", e))?;
    let path = dir.join(&filename);
    std::fs::write(&path, &data).map_err(|e| format!("Failed to write attachment: {}", e))?;
    Ok(path.to_string_lossy().to_string())
}

// -------------------------------------------------------------
// Artifact file storage:
//   ~/Documents/Claude/Projects/Me & My Work/13. Artifacts/
// Artifacts sit beside the numbered folders that already hold the rest of the
// work. KEEP IN SYNC with ARTIFACTS_DIR_SEGMENTS in mcp-server/src/index.ts —
// two processes write here (this app and the MCP server) and they must agree.
// -------------------------------------------------------------

fn artifacts_dir() -> Result<std::path::PathBuf, String> {
    let home = std::env::var("HOME").map_err(|e| format!("HOME env not set: {}", e))?;
    let dir = std::path::PathBuf::from(&home)
        .join("Documents")
        .join("Claude")
        .join("Projects")
        .join("Me & My Work")
        .join("13. Artifacts");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create Artifacts dir: {}", e))?;
    Ok(dir)
}

#[tauri::command]
fn save_artifact_file(filename: String, content: String) -> Result<String, String> {
    let dir = artifacts_dir()?;
    let desired = dir.join(&filename);

    // Overwrite if file already exists (artifact updates should replace)
    std::fs::write(&desired, content.as_bytes())
        .map_err(|e| format!("Failed to write artifact file: {}", e))?;
    Ok(desired.to_string_lossy().to_string())
}

// -------------------------------------------------------------
// Claude Code slash command sync: writes to ~/.claude/commands/
// -------------------------------------------------------------
#[tauri::command]
fn write_claude_command(filename: String, content: String) -> Result<String, String> {
    let home = std::env::var("HOME").map_err(|e| format!("HOME env not set: {}", e))?;
    let dir = std::path::PathBuf::from(&home).join(".claude").join("commands");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create ~/.claude/commands: {}", e))?;
    let path = dir.join(&filename);
    std::fs::write(&path, content.as_bytes()).map_err(|e| format!("Write failed: {}", e))?;
    Ok(path.display().to_string())
}

// -------------------------------------------------------------
// Open an artifact in a window of its own.
//
// Preparing a talk is a TWO-SCREEN job: the track on one screen, the thing
// you are talking over on the other. The Ball is a single window, so routing
// to the Library tab to show an artifact HIDES the talk track — exactly the
// thing you need in front of you while you present. So the artifact is
// written out and handed to the OS, which gives a real draggable window that
// can live on the second screen while The Ball stays put.
// -------------------------------------------------------------
fn temp_html_path(filename: &str) -> Result<std::path::PathBuf, String> {
    let dir = std::env::temp_dir().join("theball-artifacts");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create temp dir: {}", e))?;

    // The name comes from an artifact or talk-track title, which is free text:
    // a "/" in it would write outside this directory.
    let safe: String = filename
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c == ' ' { c } else { '-' })
        .collect();
    let stem = safe.trim().trim_matches('-');
    let stem = if stem.is_empty() { "artifact" } else { stem };
    Ok(dir.join(format!("{}.html", stem)))
}

/// Write a page out WITHOUT opening it, so a page that links to others can be
/// assembled first and opened once. Returns the path to link to.
#[tauri::command]
fn write_temp_html(filename: String, html: String) -> Result<String, String> {
    let path = temp_html_path(&filename)?;
    std::fs::write(&path, html.as_bytes())
        .map_err(|e| format!("Failed to write page: {}", e))?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn open_html_window(filename: String, html: String) -> Result<String, String> {
    let path = temp_html_path(&filename)?;
    std::fs::write(&path, html.as_bytes())
        .map_err(|e| format!("Failed to write artifact: {}", e))?;
    std::process::Command::new("open")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("Failed to open artifact window: {}", e))?;
    Ok(path.to_string_lossy().to_string())
}


fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_log::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            #[cfg(debug_assertions)]
            {
                let window = app.get_webview_window("main").unwrap();
                window
                    .eval("window.__TAURI_INTERNALS__.openDevTools()")
                    .unwrap();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            transcribe_audio,
            read_data_file,
            write_data_file,
            save_to_downloads,
            reveal_in_finder,
            save_knowledge_file,
            read_knowledge_file,
            delete_knowledge_file,
            open_knowledge_file,
            save_attachment,
            save_artifact_file,
            write_claude_command,
            open_html_window,
            write_temp_html
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tauri application");
}
