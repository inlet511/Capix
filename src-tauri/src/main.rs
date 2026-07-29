// Always use the Windows GUI subsystem so no console window is spawned, even in
// debug builds. Server/startup diagnostics are surfaced in the in-app log
// (see `get_server_log`) instead of stdout/stderr.
#![windows_subsystem = "windows"]

use capix_lib::ai_server::{self, CommandResponse, PendingMap, ServerLog, DEFAULT_PORT};
use capix_lib::commands::{brushes, capix_io, fonts, image_io};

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

/// Return the accumulated server log lines for display in the in-app log panel.
#[tauri::command]
fn get_server_log(log: tauri::State<ServerLog>) -> Vec<String> {
    log.snapshot()
}

fn main() {
    let pending = PendingMap::default();
    let server_log = ServerLog::default();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(pending.clone())
        .manage(server_log.clone())
        .setup(move |app| {
            let handle = app.handle().clone();
            let port = std::env::var("CAPIX_PORT")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(DEFAULT_PORT);
            ai_server::start(handle, pending.clone(), server_log.clone(), port);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            image_io::load_image,
            image_io::save_image,
            image_io::save_image_ex,
            capix_io::save_capix,
            capix_io::load_capix,
            fonts::list_system_fonts,
            brushes::list_brush_heads,
            brushes::brush_heads_dir,
            brushes::open_brush_heads_dir,
            get_server_log,
            ai_command_result,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Capix");
}
