use std::fs;
use std::path::PathBuf;
use serde::Serialize;
use tauri::command;

use crate::error::AppError;

/// A custom brush-head asset (需求7): a grayscale alpha mask loaded from a PNG in
/// the brush-heads directory. `name` is the file stem (shown in the dropdown),
/// `data` is a row-major w*h grayscale coverage buffer (0..255).
#[derive(Serialize)]
pub struct BrushHead {
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

/// The brush-heads directory: `<app_config_dir>/brushes`, created if missing.
/// We resolve it relative to the executable's parent so a portable install keeps
/// its brushes alongside it; falls back to LOCALAPPDATA/Capix/brushes.
fn brushes_dir() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            let d = parent.join("brushes");
            return d;
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        return PathBuf::from(local).join("Capix").join("brushes");
    }
    PathBuf::from("brushes")
}

/// Return the brush-heads directory path (creating it if needed) so the UI can
/// show it / open it.
#[command]
pub fn brush_heads_dir() -> Result<String, AppError> {
    let dir = brushes_dir();
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
    }
    Ok(dir.to_string_lossy().to_string())
}

/// Scan the brush-heads directory for PNGs and return each as a grayscale mask.
/// A black-on-white or white-on-black PNG both work: we take the luminance and
/// treat brightness as coverage (brighter = more paint), matching how PS brush
/// tip images are authored (white = full).
#[command]
pub fn list_brush_heads() -> Result<Vec<BrushHead>, AppError> {
    let dir = brushes_dir();
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
        return Ok(vec![]);
    }
    let mut heads = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        let mut paths: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("png"))
                    .unwrap_or(false)
            })
            .collect();
        paths.sort();
        for path in paths {
            if let Ok(img) = image::open(&path) {
                let luma = img.to_luma_alpha8();
                let (w, h) = (luma.width(), luma.height());
                // Coverage = luminance * alpha (so a transparent PNG with a dark
                // shape on transparency also works).
                let data: Vec<u8> = luma
                    .pixels()
                    .map(|p| ((p[0] as u16 * p[1] as u16) / 255) as u8)
                    .collect();
                let name = path
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "brush".into());
                heads.push(BrushHead { name, width: w, height: h, data });
            }
        }
    }
    Ok(heads)
}

/// Open the brush-heads directory in the OS file manager (需求7).
#[command]
pub fn open_brush_heads_dir() -> Result<(), AppError> {
    let dir = brushes_dir();
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| AppError::Io(e.to_string()))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = &dir;
    }
    Ok(())
}
