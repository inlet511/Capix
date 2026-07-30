use image::{DynamicImage, GenericImageView, ImageFormat};
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{PngEncoder, CompressionType, FilterType as PngFilterType};
use image::{ImageEncoder, ExtendedColorType};
use serde::Deserialize;
use std::fs::File;
use std::io::BufWriter;
use std::path::Path;
use tauri::command;
use tauri::ipc::Response;

use crate::error::AppError;

// load_image returns a binary IPC response (no JSON overhead for large pixel
// arrays). Layout: [width: u32 LE][height: u32 LE][RGBA bytes...].
// The JS side reads it as ArrayBuffer and unpacks the header manually.
#[command]
pub fn load_image(path: String) -> Result<Response, String> {
    load_image_inner(&path).map_err(|e| e.to_string())
}

fn load_image_inner(path: &str) -> Result<Response, AppError> {
    let img = image::open(Path::new(path))?;
    let (width, height) = img.dimensions();
    let rgba = img.to_rgba8();
    let pixels = rgba.into_raw();

    // Pack [width u32 LE][height u32 LE][pixels...]
    let mut buf = Vec::with_capacity(8 + pixels.len());
    buf.extend_from_slice(&width.to_le_bytes());
    buf.extend_from_slice(&height.to_le_bytes());
    buf.extend_from_slice(&pixels);

    Ok(Response::new(buf))
}

#[command]
pub fn save_image(
    path: String,
    width: u32,
    height: u32,
    pixels: Vec<u8>,
) -> Result<(), String> {
    save_image_inner(&path, width, height, &pixels)
        .map_err(|e| e.to_string())
}

fn save_image_inner(
    path: &str,
    width: u32,
    height: u32,
    pixels: &[u8],
) -> Result<(), AppError> {
    let format = match Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => ImageFormat::Jpeg,
        "webp" => ImageFormat::WebP,
        _ => ImageFormat::Png,
    };
    let img = DynamicImage::ImageRgba8(
        image::RgbaImage::from_raw(width, height, pixels.to_vec())
            .ok_or_else(|| AppError::Encode("Invalid pixel data".into()))?,
    );
    img.save_with_format(Path::new(path), format)
        .map_err(|e| AppError::Encode(e.to_string()))?;
    Ok(())
}

/// Rich export options (需求6). Mirrors a subset of Photoshop's export dialogs.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    pub format: String,            // "png" | "jpeg" | "webp"
    #[serde(default)]
    pub jpeg_quality: Option<u8>,  // 1..=100 (JPEG)
    #[serde(default)]
    pub png_color: Option<String>, // "rgba" | "rgb" | "gray" (PNG)
    #[serde(default)]
    pub png_compression: Option<String>, // "fast" | "default" | "best" (PNG)
    #[serde(default)]
    pub background: Option<String>,// "#rrggbb" to flatten alpha over (JPEG needs this)
    #[serde(default)]
    pub scale: Option<f32>,        // output scale multiplier (0..=1+), default 1
}

#[command]
pub fn save_image_ex(
    path: String,
    width: u32,
    height: u32,
    pixels: Vec<u8>,
    options: ExportOptions,
) -> Result<(), String> {
    save_image_ex_inner(&path, width, height, pixels, &options)
        .map_err(|e| e.to_string())
}

fn parse_hex(hex: &str) -> (u8, u8, u8) {
    let h = hex.trim_start_matches('#');
    let r = u8::from_str_radix(h.get(0..2).unwrap_or("ff"), 16).unwrap_or(255);
    let g = u8::from_str_radix(h.get(2..4).unwrap_or("ff"), 16).unwrap_or(255);
    let b = u8::from_str_radix(h.get(4..6).unwrap_or("ff"), 16).unwrap_or(255);
    (r, g, b)
}

fn save_image_ex_inner(
    path: &str,
    width: u32,
    height: u32,
    pixels: Vec<u8>,
    opt: &ExportOptions,
) -> Result<(), AppError> {
    let mut img = DynamicImage::ImageRgba8(
        image::RgbaImage::from_raw(width, height, pixels)
            .ok_or_else(|| AppError::Encode("Invalid pixel data".into()))?,
    );

    // Optional resample.
    let scale = opt.scale.unwrap_or(1.0);
    if scale > 0.0 && (scale - 1.0).abs() > f32::EPSILON {
        let nw = ((width as f32) * scale).round().max(1.0) as u32;
        let nh = ((height as f32) * scale).round().max(1.0) as u32;
        img = img.resize_exact(nw, nh, image::imageops::FilterType::Lanczos3);
    }

    let file = File::create(Path::new(path))?;
    let mut w = BufWriter::new(file);
    let (ow, oh) = img.dimensions();

    match opt.format.to_lowercase().as_str() {
        "jpeg" | "jpg" => {
            // JPEG has no alpha: flatten over the chosen background (default white).
            let (br, bg_, bb) = opt.background.as_deref().map(parse_hex).unwrap_or((255, 255, 255));
            let rgba = img.to_rgba8();
            let mut rgb = image::RgbImage::new(ow, oh);
            for (dst, src) in rgb.pixels_mut().zip(rgba.pixels()) {
                let a = src[3] as f32 / 255.0;
                dst[0] = (src[0] as f32 * a + br as f32 * (1.0 - a)).round() as u8;
                dst[1] = (src[1] as f32 * a + bg_ as f32 * (1.0 - a)).round() as u8;
                dst[2] = (src[2] as f32 * a + bb as f32 * (1.0 - a)).round() as u8;
            }
            let q = opt.jpeg_quality.unwrap_or(90).clamp(1, 100);
            let mut enc = JpegEncoder::new_with_quality(&mut w, q);
            enc.encode(&rgb, ow, oh, ExtendedColorType::Rgb8)
                .map_err(|e| AppError::Encode(e.to_string()))?;
        }
        "webp" => {
            // image crate's WebP encoder is lossless; save via format.
            img.write_to(&mut w, ImageFormat::WebP)
                .map_err(|e| AppError::Encode(e.to_string()))?;
        }
        _ => {
            // PNG with color type + compression options.
            let comp = match opt.png_compression.as_deref() {
                Some("fast") => CompressionType::Fast,
                Some("best") => CompressionType::Best,
                _ => CompressionType::Default,
            };
            let enc = PngEncoder::new_with_quality(&mut w, comp, PngFilterType::Adaptive);
            match opt.png_color.as_deref() {
                Some("rgb") => {
                    let rgb = img.to_rgb8();
                    enc.write_image(&rgb, ow, oh, ExtendedColorType::Rgb8)
                        .map_err(|e| AppError::Encode(e.to_string()))?;
                }
                Some("gray") => {
                    let g = img.to_luma8();
                    enc.write_image(&g, ow, oh, ExtendedColorType::L8)
                        .map_err(|e| AppError::Encode(e.to_string()))?;
                }
                _ => {
                    let rgba = img.to_rgba8();
                    enc.write_image(&rgba, ow, oh, ExtendedColorType::Rgba8)
                        .map_err(|e| AppError::Encode(e.to_string()))?;
                }
            }
        }
    }
    Ok(())
}
