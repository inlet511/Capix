//! Local HTTP control server for AI / third-party automation.
//!
//! Binds to 127.0.0.1 only (loopback — not reachable from other machines) and
//! accepts commands as JSON (`{command,args}`) or a single text/plain line
//! (`name key=value ...`). Each request is forwarded to the frontend via a Tauri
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
/// Keep at most this many server log lines in memory (oldest dropped).
const LOG_CAP: usize = 500;

/// In-memory ring of server log lines, surfaced to the frontend via the
/// `get_server_log` command. With `windows_subsystem = "windows"` there is no
/// console to print to, so startup/bind messages land here instead.
#[derive(Clone, Default)]
pub struct ServerLog(Arc<Mutex<Vec<String>>>);

impl ServerLog {
    pub fn push(&self, msg: impl Into<String>) {
        let mut v = self.0.lock().unwrap();
        v.push(msg.into());
        if v.len() > LOG_CAP {
            let excess = v.len() - LOG_CAP;
            v.drain(0..excess);
        }
    }
    pub fn snapshot(&self) -> Vec<String> {
        self.0.lock().unwrap().clone()
    }
}

/// A command dispatched from HTTP to the frontend.
///
/// Two shapes, distinguished by `line`:
///   - JSON body: `command`/`args` are filled, `line` is None.
///   - text/plain body: `line` holds the raw single-line command
///     (`name key=value ...`) and the frontend parses it via the shared syntax.
#[derive(Clone, Serialize)]
pub struct CommandRequest {
    pub id: String,
    pub command: String,
    pub args: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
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
pub fn start(app: AppHandle, pending: PendingMap, log: ServerLog, port: u16) {
    std::thread::spawn(move || {
        let addr = format!("127.0.0.1:{port}");
        let server = match tiny_http::Server::http(&addr) {
            Ok(s) => s,
            Err(e) => {
                log.push(format!("[ai_server] failed to bind {addr}: {e}"));
                return;
            }
        };
        log.push(format!("[ai_server] listening on http://{addr}"));

        for mut request in server.incoming_requests() {
            let method = request.method().clone();
            let url = request.url().to_string();

            // GET / — simple health/info endpoint.
            if method == tiny_http::Method::Get && url == "/" {
                let body = r#"{"name":"Capix","status":"ok","endpoint":"POST /command — JSON {command,args} or text/plain 'name key=value'"}"#;
                let _ = request.respond(json_response(200, body));
                continue;
            }

            // POST /command — dispatch a command. Body is either JSON
            // (`{command,args}`) or a single text/plain line (`name key=value ...`),
            // chosen by Content-Type.
            if method == tiny_http::Method::Post && url == "/command" {
                let is_text = is_text_plain(&request);
                let mut content = String::new();
                if request.as_reader().read_to_string(&mut content).is_err() {
                    let _ = request.respond(json_response(400, r#"{"ok":false,"error":"cannot read body"}"#));
                    continue;
                }

                let req = if is_text {
                    let line = content.trim();
                    if line.is_empty() {
                        let _ = request.respond(json_response(400, r#"{"ok":false,"error":"empty command line"}"#));
                        continue;
                    }
                    // Frontend parses the line via the shared single-line syntax.
                    CommandRequest {
                        id: String::new(),
                        command: String::new(),
                        args: Value::Null,
                        line: Some(line.to_string()),
                    }
                } else {
                    match serde_json::from_str::<HttpCommand>(&content) {
                        Ok(c) => CommandRequest {
                            id: String::new(),
                            command: c.command,
                            args: c.args,
                            line: None,
                        },
                        Err(e) => {
                            let msg = format!(r#"{{"ok":false,"error":"invalid JSON: {}"}}"#, escape(&e.to_string()));
                            let _ = request.respond(json_response(400, &msg));
                            continue;
                        }
                    }
                };

                let resp = dispatch(&app, &pending, req);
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
fn dispatch(app: &AppHandle, pending: &PendingMap, mut req: CommandRequest) -> CommandResponse {
    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = channel();
    pending.insert(id.clone(), tx);

    req.id = id.clone();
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

/// True when the request's Content-Type is text/plain (case-insensitive),
/// selecting the single-line command syntax over JSON.
fn is_text_plain(request: &tiny_http::Request) -> bool {
    request.headers().iter().any(|h| {
        h.field.equiv("Content-Type") && h.value.as_str().to_ascii_lowercase().contains("text/plain")
    })
}

fn json_response(status: u16, body: &str) -> tiny_http::Response<std::io::Cursor<Vec<u8>>> {
    let header = tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap();
    tiny_http::Response::from_string(body).with_status_code(status).with_header(header)
}

fn escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', " ")
}
