#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use capix_lib::ai_server::{self, CommandResponse, PendingMap, DEFAULT_PORT};
use capix_lib::commands::{capix_io, fonts, image_io};

/// Called by the frontend to deliver the result of an AI command back to the
/// HTTP handler that is waiting on it.
#[tauri::command]
fn ai_command_result(
    pending: tauri::State<PendingMap>,
    id: String,
    response: CommandResponse,
) {
    ai_server::deliver_result(&pending, &id, response);
}

fn main() {
    let pending = PendingMap::default();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(pending.clone())
        .setup(move |app| {
            let handle = app.handle().clone();
            let port = std::env::var("CAPIX_PORT")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(DEFAULT_PORT);
            ai_server::start(handle, pending.clone(), port);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            image_io::load_image,
            image_io::save_image,
            capix_io::save_capix,
            capix_io::load_capix,
            fonts::list_system_fonts,
            ai_command_result,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Capix");
}
