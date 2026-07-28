use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use serde::Serialize;
use tauri::command;

use crate::error::AppError;

/// A font entry: `label` is shown in the dropdown, `family` is passed to CSS font-family.
/// For most fonts label == family. For fonts where multiple weights share one family name
/// (e.g. Alibaba PuHuiTi), label = "Alibaba PuHuiTi 2.0 55 Regular" while
/// family = "Alibaba PuHuiTi 2.0" so the browser can actually locate the typeface.
#[derive(Serialize, Clone)]
pub struct FontEntry {
    pub label: String,
    pub family: String,
}

/// List all font faces from the system and user font directories.
/// Returns entries sorted by label.
#[command]
pub fn list_system_fonts() -> Result<Vec<FontEntry>, AppError> {
    #[cfg(target_os = "windows")]
    {
        // BTreeMap keyed by label ensures sort + dedup.
        let mut map: BTreeMap<String, FontEntry> = BTreeMap::new();

        let system_fonts = PathBuf::from("C:\\Windows\\Fonts");
        if system_fonts.exists() {
            scan_font_dir(&system_fonts, &mut map);
        }

        if let Ok(local_data) = std::env::var("LOCALAPPDATA") {
            let user_fonts = PathBuf::from(local_data).join("Microsoft\\Windows\\Fonts");
            if user_fonts.exists() {
                scan_font_dir(&user_fonts, &mut map);
            }
        }

        Ok(map.into_values().collect())
    }

    #[cfg(not(target_os = "windows"))]
    {
        Ok(vec![])
    }
}

fn scan_font_dir(dir: &Path, map: &mut BTreeMap<String, FontEntry>) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if let Some(ext) = path.extension() {
                let ext_lower = ext.to_string_lossy().to_lowercase();
                match ext_lower.as_str() {
                    "ttf" | "otf" => {
                        if let Some(e) = extract_font_entry(&path, 0) {
                            map.insert(e.label.clone(), e);
                        }
                    }
                    "ttc" => {
                        for face_index in 0..16 {
                            match extract_font_entry(&path, face_index) {
                                Some(e) => { map.insert(e.label.clone(), e); }
                                None => break,
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }
}

/// Extract a FontEntry from a font file.
///
/// `family` (CSS font-family) = name ID 1, preferring platform 1 enc 0 (Mac Roman /
/// ASCII) so we always get the Latin name. Chromium matches fonts by family name, so
/// this must match what the OS registered.
///
/// `label` (dropdown display) = family + " " + subfamily (ID 2) when the subfamily is
/// not a plain weight word that would duplicate the family entry (Regular / Normal /
/// Plain / Roman). This way "Arial Bold" and "Arial" become two distinct entries,
/// and all three Alibaba PuHuiTi weights appear separately.
fn extract_font_entry(path: &Path, face_index: u32) -> Option<FontEntry> {
    let data = fs::read(path).ok()?;
    let face = ttf_parser::Face::parse(&data, face_index).ok()?;

    // Collect name records, preferring platform=1 enc=0 (Mac Roman, ASCII-safe),
    // then falling back to platform=3 enc=1 (Windows Unicode).
    let mut id1_mac: Option<String> = None;
    let mut id2_mac: Option<String> = None;
    let mut id1_win: Option<String> = None;
    let mut id2_win: Option<String> = None;

    for name in face.names() {
        if let Some(s) = name.to_string() {
            match (name.name_id, name.platform_id) {
                (1, ttf_parser::PlatformId::Macintosh) if id1_mac.is_none() => id1_mac = Some(s),
                (2, ttf_parser::PlatformId::Macintosh) if id2_mac.is_none() => id2_mac = Some(s),
                (1, ttf_parser::PlatformId::Windows)   if id1_win.is_none() => id1_win = Some(s),
                (2, ttf_parser::PlatformId::Windows)   if id2_win.is_none() => id2_win = Some(s),
                _ => {}
            }
        }
    }

    // Prefer Mac Roman names (always ASCII/Latin); fall back to Windows Unicode.
    let family = id1_mac.or(id1_win)?;
    let subfamily = id2_mac.or(id2_win).unwrap_or_default();

    // Build the display label. Skip subfamily if it's just a plain/default weight word
    // since those don't add distinguishing information.
    let plain = matches!(
        subfamily.to_lowercase().as_str(),
        "regular" | "normal" | "plain" | "roman" | ""
    );
    let label = if plain {
        family.clone()
    } else {
        format!("{} {}", family, subfamily)
    };

    Some(FontEntry { label, family })
}
