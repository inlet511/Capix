//! Local HTTP control server for AI / third-party automation.
//!
//! Binds to 127.0.0.1 only (loopback — not reachable from other machines) and
//! accepts JSON commands. Each request is forwarded to the frontend via a Tauri
//! event; the frontend executes it against the live editor and calls back the
//! `ai_command_result` command, which unblocks the waiting HTTP handler.
//!
//! Security: there is intentionally no auth by default so local tools can drive
//! the app freely. Loopback binding is the only boundary. Do not expose this
//! port beyond localhost.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const DEFAULT_PORT: u16 = 8787;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// A command dispatched from HTTP to the frontend.
#[derive(Clone, Serialize)]
pub struct CommandRequest {
    pub id: String,
    pub command: String,
    pub args: Value,
}

/// The result posted back by the frontend.
#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct CommandResponse {
    pub ok: bool,
    #[serde(default)]
    pub result: Value,
    #[serde(default)]
    pub error: Option<String>,
}

/// Shared table of in-flight requests: request id -> result sender.
#[derive(Clone, Default)]
pub struct PendingMap(Arc<Mutex<HashMap<String, Sender<CommandResponse>>>>);

impl PendingMap {
    pub fn insert(&self, id: String, tx: Sender<CommandResponse>) {
        self.0.lock().unwrap().insert(id, tx);
    }
    pub fn take(&self, id: &str) -> Option<Sender<CommandResponse>> {
        self.0.lock().unwrap().remove(id)
    }
}

/// Called by the frontend (via Tauri command) to deliver a command result.
pub fn deliver_result(pending: &PendingMap, id: &str, resp: CommandResponse) {
    if let Some(tx) = pending.take(id) {
        let _ = tx.send(resp);
    }
}

#[derive(Deserialize)]
struct HttpCommand {
    command: String,
    #[serde(default)]
    args: Value,
}

/// Spawn the HTTP server on a background thread.
pub fn start(app: AppHandle, pending: PendingMap, port: u16) {
    std::thread::spawn(move || {
        let addr = format!("127.0.0.1:{port}");
        let server = match tiny_http::Server::http(&addr) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[ai_server] failed to bind {addr}: {e}");
                return;
            }
        };
        eprintln!("[ai_server] listening on http://{addr}");

        for mut request in server.incoming_requests() {
            let method = request.method().clone();
            let url = request.url().to_string();

            // GET / — simple health/info endpoint.
            if method == tiny_http::Method::Get && url == "/" {
                let body = r#"{"name":"Capix","status":"ok","endpoint":"POST /command {command,args}"}"#;
                let _ = request.respond(json_response(200, body));
                continue;
            }

            // POST /command — dispatch a command.
            if method == tiny_http::Method::Post && url == "/command" {
                let mut content = String::new();
                if request.as_reader().read_to_string(&mut content).is_err() {
                    let _ = request.respond(json_response(400, r#"{"ok":false,"error":"cannot read body"}"#));
                    continue;
                }
                let parsed: Result<HttpCommand, _> = serde_json::from_str(&content);
                let cmd = match parsed {
                    Ok(c) => c,
                    Err(e) => {
                        let msg = format!(r#"{{"ok":false,"error":"invalid JSON: {}"}}"#, escape(&e.to_string()));
                        let _ = request.respond(json_response(400, &msg));
                        continue;
                    }
                };

                let resp = dispatch(&app, &pending, cmd.command, cmd.args);
                let body = serde_json::to_string(&resp)
                    .unwrap_or_else(|_| r#"{"ok":false,"error":"serialize failed"}"#.to_string());
                let status = if resp.ok { 200 } else { 400 };
                let _ = request.respond(json_response(status, &body));
                continue;
            }

            let _ = request.respond(json_response(404, r#"{"ok":false,"error":"not found"}"#));
        }
    });
}

/// Forward a command to the frontend and block until it responds (or times out).
fn dispatch(app: &AppHandle, pending: &PendingMap, command: String, args: Value) -> CommandResponse {
    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = channel();
    pending.insert(id.clone(), tx);

    let req = CommandRequest { id: id.clone(), command, args };
    if let Err(e) = app.emit("ai-command", req) {
        pending.take(&id);
        return CommandResponse {
            ok: false,
            result: Value::Null,
            error: Some(format!("emit failed: {e}")),
        };
    }

    match rx.recv_timeout(REQUEST_TIMEOUT) {
        Ok(resp) => resp,
        Err(_) => {
            pending.take(&id);
            CommandResponse {
                ok: false,
                result: Value::Null,
                error: Some("frontend did not respond (timeout)".into()),
            }
        }
    }
}

fn json_response(status: u16, body: &str) -> tiny_http::Response<std::io::Cursor<Vec<u8>>> {
    let header = tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap();
    tiny_http::Response::from_string(body).with_status_code(status).with_header(header)
}

fn escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', " ")
}
