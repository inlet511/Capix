//! Native .capix document format (需求3).
//!
//! A .capix file is a ZIP archive:
//!   manifest.json     document metadata + per-layer metadata
//!   layers/<id>.png   one document-sized RGBA PNG per layer (lossless, and
//!                     PNG compresses mostly-transparent layers heavily)
//!
//! Reusing PNG via the `image` crate keeps the heavy pixel encode/decode in
//! Rust where it's fast, and the manifest stays human-inspectable + forward
//! compatible (bump `version`, add fields).

use std::io::{Cursor, Read, Write};

use image::{ImageFormat, RgbaImage};
use serde::{Deserialize, Serialize};
use tauri::command;
use zip::write::SimpleFileOptions;

use crate::error::AppError;

#[derive(Serialize, Deserialize)]
pub struct CapixLayer {
    pub id: String,
    pub name: String,
    pub visible: bool,
    pub locked: bool,
    pub opacity: f64,
    #[serde(rename = "blendMode")]
    pub blend_mode: String,
    // Layer styles (投影/描边/等). Opaque JSON — the Rust side just carries it
    // through into/out of the manifest without knowing its shape (the frontend
    // owns the schema). Null/absent when the layer has no styles.
    #[serde(default)]
    pub style: Option<serde_json::Value>,
    // RGBA flat buffer, document-sized. Carried in/out as the layer PNG; the
    // manifest uses the separate ManifestLayer struct, so this is never part of
    // manifest.json — but it MUST participate in (de)serialization of the
    // command payload, so no serde(skip) here.
    #[serde(default)]
    pub pixels: Vec<u8>,
}

#[derive(Serialize, Deserialize)]
pub struct CapixDoc {
    pub version: u32,
    pub width: u32,
    pub height: u32,
    #[serde(rename = "activeLayerId")]
    pub active_layer_id: Option<String>,
    pub layers: Vec<CapixLayer>,
}

/// Manifest layer entry (metadata only; pixels live in the PNG).
#[derive(Serialize, Deserialize)]
struct ManifestLayer {
    id: String,
    name: String,
    visible: bool,
    locked: bool,
    opacity: f64,
    #[serde(rename = "blendMode")]
    blend_mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    style: Option<serde_json::Value>,
    file: String,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    version: u32,
    width: u32,
    height: u32,
    #[serde(rename = "activeLayerId")]
    active_layer_id: Option<String>,
    layers: Vec<ManifestLayer>,
}

#[command]
pub fn save_capix(
    path: String,
    width: u32,
    height: u32,
    active_layer_id: Option<String>,
    layers: Vec<CapixLayer>,
) -> Result<(), String> {
    save_capix_inner(&path, width, height, active_layer_id, layers).map_err(|e| e.to_string())
}

fn save_capix_inner(
    path: &str,
    width: u32,
    height: u32,
    active_layer_id: Option<String>,
    layers: Vec<CapixLayer>,
) -> Result<(), AppError> {
    let file = std::fs::File::create(path)?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    let mut manifest_layers = Vec::with_capacity(layers.len());
    for layer in &layers {
        let fname = format!("layers/{}.png", layer.id);
        // Encode this layer's RGBA buffer to PNG bytes.
        let img = RgbaImage::from_raw(width, height, layer.pixels.clone())
            .ok_or_else(|| AppError::Capix(format!(
                "bad pixel buffer for layer {}: got {} bytes, need {}x{}x4={}",
                layer.id, layer.pixels.len(), width, height, width * height * 4,
            )))?;
        let mut png_bytes: Vec<u8> = Vec::new();
        img.write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
            .map_err(|e| AppError::Encode(e.to_string()))?;

        zip.start_file(&fname, opts)
            .map_err(|e| AppError::Capix(e.to_string()))?;
        zip.write_all(&png_bytes)?;

        manifest_layers.push(ManifestLayer {
            id: layer.id.clone(),
            name: layer.name.clone(),
            visible: layer.visible,
            locked: layer.locked,
            opacity: layer.opacity,
            blend_mode: layer.blend_mode.clone(),
            style: layer.style.clone(),
            file: fname,
        });
    }

    let manifest = Manifest {
        version: 1,
        width,
        height,
        active_layer_id,
        layers: manifest_layers,
    };
    let manifest_json =
        serde_json::to_vec_pretty(&manifest).map_err(|e| AppError::Capix(e.to_string()))?;
    zip.start_file("manifest.json", opts)
        .map_err(|e| AppError::Capix(e.to_string()))?;
    zip.write_all(&manifest_json)?;

    zip.finish().map_err(|e| AppError::Capix(e.to_string()))?;
    Ok(())
}

#[command]
pub fn load_capix(path: String) -> Result<CapixDoc, String> {
    load_capix_inner(&path).map_err(|e| e.to_string())
}

fn load_capix_inner(path: &str) -> Result<CapixDoc, AppError> {
    let file = std::fs::File::open(path)?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| AppError::Capix(e.to_string()))?;

    // Read manifest first.
    let manifest: Manifest = {
        let mut mf = archive
            .by_name("manifest.json")
            .map_err(|e| AppError::Capix(format!("missing manifest: {e}")))?;
        let mut buf = String::new();
        mf.read_to_string(&mut buf)?;
        serde_json::from_str(&buf).map_err(|e| AppError::Capix(e.to_string()))?
    };

    let mut layers = Vec::with_capacity(manifest.layers.len());
    for ml in &manifest.layers {
        // Read the layer PNG and decode to RGBA.
        let mut png_bytes: Vec<u8> = Vec::new();
        {
            let mut zf = archive
                .by_name(&ml.file)
                .map_err(|e| AppError::Capix(format!("missing layer {}: {e}", ml.file)))?;
            zf.read_to_end(&mut png_bytes)?;
        }
        let img = image::load_from_memory_with_format(&png_bytes, ImageFormat::Png)?;
        let rgba = img.to_rgba8();
        layers.push(CapixLayer {
            id: ml.id.clone(),
            name: ml.name.clone(),
            visible: ml.visible,
            locked: ml.locked,
            opacity: ml.opacity,
            blend_mode: ml.blend_mode.clone(),
            style: ml.style.clone(),
            pixels: rgba.into_raw(),
        });
    }

    Ok(CapixDoc {
        version: manifest.version,
        width: manifest.width,
        height: manifest.height,
        active_layer_id: manifest.active_layer_id,
        layers,
    })
}
