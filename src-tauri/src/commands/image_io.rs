use image::{DynamicImage, GenericImageView, ImageFormat};
use serde::Serialize;
use std::path::Path;
use tauri::command;

use crate::error::AppError;

#[derive(Serialize)]
pub struct ImageData {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>, // RGBA flat array
}

#[command]
pub fn load_image(path: String) -> Result<ImageData, String> {
    load_image_inner(&path).map_err(|e| e.to_string())
}

fn load_image_inner(path: &str) -> Result<ImageData, AppError> {
    let img = image::open(Path::new(path))?;
    let (width, height) = img.dimensions();
    let rgba = img.to_rgba8();
    Ok(ImageData {
        width,
        height,
        pixels: rgba.into_raw(),
    })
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
