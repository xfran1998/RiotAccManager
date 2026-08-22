//! Riot Client detection, process management and launching.
//!
//! Process helpers shell out to `taskkill`/`tasklist` (same approach as
//! RiotSwitcher) so we don't need extra crates. The polling helpers block;
//! call them from a blocking task, never from the async runtime directly.

use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const CLIENT_EXE: &str = "RiotClientServices.exe";

/// Every process that can hold a lock on the session files.
pub const PROCESS_NAMES: &[&str] = &[
    "RiotClientServices.exe",
    "RiotClientUx.exe",
    "RiotClientUxRender.exe",
    "LeagueClient.exe",
    "LeagueClientUx.exe",
    "LeagueClientUxRender.exe",
    "LeagueofLegends.exe",
    "VALORANT.exe",
    "VALORANT-Win64-Shipping.exe",
];

const KILL_TIMEOUT: Duration = Duration::from_secs(10);
const POLL_INTERVAL: Duration = Duration::from_millis(250);

/// Tries to locate the Riot Client install dir from
/// `%ProgramData%\Riot Games\RiotClientInstalls.json`.
pub fn detect_riot_client_dir() -> Option<PathBuf> {
    let program_data = std::env::var("ProgramData").ok()?;
    let installs_path = Path::new(&program_data)
        .join("Riot Games")
        .join("RiotClientInstalls.json");
    let raw = std::fs::read_to_string(installs_path).ok()?;
    let json: serde_json::Value = serde_json::from_str(&raw).ok()?;

    for key in ["rc_default", "rc_live", "rc_beta"] {
        if let Some(exe) = json.get(key).and_then(|v| v.as_str()) {
            let exe_path = PathBuf::from(exe);
            if exe_path.is_file() {
                return exe_path.parent().map(|p| p.to_path_buf());
            }
        }
    }
    None
}

/// Returns true if `dir` looks like a valid Riot Client install.
pub fn is_valid_client_dir(dir: &Path) -> bool {
    dir.join(CLIENT_EXE).is_file()
}

/// Force-kills every known Riot process (single taskkill invocation).
pub fn kill_all() {
    let mut cmd = Command::new("taskkill");
    cmd.args(["/F", "/T"]);
    for name in PROCESS_NAMES {
        cmd.arg("/IM").arg(name);
    }
    cmd.creation_flags(CREATE_NO_WINDOW);
    // taskkill exits non-zero when nothing matched; that's fine.
    let _ = cmd.output();
}

/// Process that proves a product actually launched.
pub fn product_process(product: &str) -> Option<&'static str> {
    match product {
        "league_of_legends" => Some("LeagueClient.exe"),
        "valorant" => Some("VALORANT.exe"),
        _ => None,
    }
}

/// Returns true while the given process is alive. Blocking.
pub fn is_running(process_name: &str) -> bool {
    let output = Command::new("tasklist")
        .args(["/FI", &format!("IMAGENAME eq {process_name}"), "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(output) = output else { return false };
    String::from_utf8_lossy(&output.stdout)
        .to_lowercase()
        .contains(&process_name.to_lowercase())
}

/// Returns true while any known Riot process is still alive. Blocking.
pub fn any_running() -> bool {
    let output = Command::new("tasklist")
        .args(["/FO", "CSV", "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(output) = output else { return false };
    let listing = String::from_utf8_lossy(&output.stdout).to_lowercase();
    PROCESS_NAMES
        .iter()
        .any(|name| listing.contains(&name.to_lowercase()))
}

/// Polls until every known process is gone or the timeout elapses. Blocking.
pub fn wait_until_all_dead() -> bool {
    let start = Instant::now();
    while start.elapsed() < KILL_TIMEOUT {
        if !any_running() {
            return true;
        }
        std::thread::sleep(POLL_INTERVAL);
    }
    false
}

/// Credentials for the Riot Client's local REST API, parsed from its
/// lockfile (`name:pid:port:password:protocol`).
pub struct LocalApi {
    pub port: u16,
    pub password: String,
}

/// Reads the Riot Client lockfile. Only exists while the client runs.
pub fn read_lockfile() -> Option<LocalApi> {
    let local = std::env::var("LOCALAPPDATA").ok()?;
    let path = Path::new(&local).join("Riot Games/Riot Client/Config/lockfile");
    let raw = std::fs::read_to_string(path).ok()?;
    let parts: Vec<&str> = raw.trim().split(':').collect();
    if parts.len() < 5 {
        return None;
    }
    Some(LocalApi {
        port: parts[2].parse().ok()?,
        password: parts[3].to_string(),
    })
}

/// Calls the Riot Client local API via the system curl (ships with
/// Windows 10+, avoids pulling a TLS stack; the API uses a self-signed
/// cert, hence -k). Returns "body\nHTTP <code>". A JSON body is piped
/// through stdin so secrets never appear on the command line.
fn call_local_api(
    api: &LocalApi,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> Result<String, String> {
    use std::io::Write;
    use std::process::Stdio;

    let url = format!("https://127.0.0.1:{}{}", api.port, path);
    let mut cmd = Command::new("curl");
    cmd.args([
        "-s", "-k",
        "-u", &format!("riot:{}", api.password),
        "-X", method,
        "-H", "Content-Type: application/json",
        "-w", "\nHTTP %{http_code}",
    ]);
    if body.is_some() {
        cmd.args(["--data", "@-"]);
        cmd.stdin(Stdio::piped());
    }
    cmd.arg(&url)
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("no se pudo ejecutar curl: {e}"))?;
    if let Some(body) = body {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(body.as_bytes());
        }
    }
    let output = child
        .wait_with_output()
        .map_err(|e| format!("curl no terminó: {e}"))?;
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// True when the client has a valid RSO authorization (player logged in).
pub fn is_authorized(api: &LocalApi) -> bool {
    call_local_api(api, "GET", "/rso-auth/v1/authorization", None)
        .map(|r| r.contains("accessToken"))
        .unwrap_or(false)
}

/// True when the client's login flow currently carries an hCaptcha
/// challenge. Modern Riot Clients present one on every password login,
/// which cannot be solved headless — so this gates the auto-login attempt.
pub fn captcha_required(api: &LocalApi) -> bool {
    call_local_api(api, "GET", "/rso-authenticator/v1/authentication", None)
        .map(|r| r.contains("hcaptcha") && r.contains("\"data\""))
        .unwrap_or(false)
}

/// Result of an automatic credential login attempt.
pub enum LoginOutcome {
    Submitted(String),
    CaptchaRequired(String),
    InvalidCredentials(String),
}

/// Submits username+password through the legacy RSO endpoint — the one
/// classic account switchers use, which takes no captcha field. (The newer
/// `riot-identity-login` endpoint always demands a captcha token, so it is
/// useless headless.) Success is confirmed afterwards by polling
/// `is_authorized`, not by this response alone.
pub fn credential_login(
    api: &LocalApi,
    username: &str,
    password: &str,
) -> Result<LoginOutcome, String> {
    // Older flow expects an authorization session to exist; ignore errors,
    // newer clients create it on demand.
    let _ = call_local_api(
        api,
        "POST",
        "/rso-auth/v2/authorizations",
        Some(&serde_json::json!({
            "clientId": "riot-client",
            "trustLevels": ["always_trusted"],
        }).to_string()),
    );

    let body = serde_json::json!({
        "username": username,
        "password": password,
        "persistLogin": true,
    })
    .to_string();
    let response = call_local_api(api, "PUT", "/rso-auth/v1/session/credentials", Some(&body))?;
    let lower = response.to_lowercase();
    if lower.contains("captcha") {
        Ok(LoginOutcome::CaptchaRequired(response))
    } else if lower.contains("auth_failure")
        || lower.contains("invalid_credentials")
        || lower.contains("credentials are incorrect")
    {
        Ok(LoginOutcome::InvalidCredentials(response))
    } else {
        Ok(LoginOutcome::Submitted(response))
    }
}

/// Presses "Play" through the Riot Client local API. The endpoint is not
/// listed in the client's swagger but is what the Play button uses.
/// Returns "body\nHTTP <code>".
pub fn launch_product_via_api(
    api: &LocalApi,
    product: &str,
    patchline: &str,
) -> Result<String, String> {
    call_local_api(
        api,
        "POST",
        &format!("/product-launcher/v1/products/{product}/patchlines/{patchline}"),
        None,
    )
}

/// True when a launch_product_via_api response means the game is actually
/// launching (HTTP 2xx, no error body). This doubles as the reliable
/// "session is valid" probe — pressing Play only succeeds when logged in.
pub fn launch_succeeded(response: &str) -> bool {
    let has_2xx = response.contains("HTTP 200")
        || response.contains("HTTP 201")
        || response.contains("HTTP 204");
    has_2xx && !response.contains("errorCode")
}

/// Launches the Riot Client, optionally straight into a product.
pub fn launch_client(client_dir: &Path, product: Option<&str>) -> Result<(), String> {
    let exe = client_dir.join(CLIENT_EXE);
    if !exe.is_file() {
        return Err(format!("No se encontró {CLIENT_EXE} en {}", client_dir.display()));
    }
    let mut cmd = Command::new(&exe);
    if let Some(product) = product {
        cmd.arg(format!("--launch-product={product}"));
        cmd.arg("--launch-patchline=live");
    }
    cmd.spawn()
        .map_err(|e| format!("No se pudo lanzar el Riot Client: {e}"))?;
    Ok(())
}
