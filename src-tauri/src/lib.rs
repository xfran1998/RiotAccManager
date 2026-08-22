mod profiles;
mod riot;

use profiles::{Profile, Settings, Store};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager, State};

struct AppState {
    store: Store,
}

fn emit_progress(app: &AppHandle, stage: &str, percent: u8) {
    let _ = app.emit("switch-progress", serde_json::json!({ "stage": stage, "percent": percent }));
}

/// Riot Client dir from settings, falling back to auto-detection (which is
/// then persisted).
fn resolve_client_dir(store: &Store) -> Result<PathBuf, String> {
    let mut settings = store.load_settings();
    if let Some(dir) = &settings.riot_client_dir {
        let path = PathBuf::from(dir);
        if riot::is_valid_client_dir(&path) {
            return Ok(path);
        }
    }
    let detected = riot::detect_riot_client_dir()
        .ok_or("No se encontró el Riot Client. Configura la ruta en los ajustes.")?;
    settings.riot_client_dir = Some(detected.to_string_lossy().to_string());
    store.save_settings(&settings)?;
    Ok(detected)
}

#[tauri::command]
fn get_settings(state: State<AppState>) -> Settings {
    let mut settings = state.store.load_settings();
    // Surface auto-detection in the UI without requiring a switch first.
    if settings.riot_client_dir.is_none() {
        if let Ok(dir) = resolve_client_dir(&state.store) {
            settings.riot_client_dir = Some(dir.to_string_lossy().to_string());
        }
    }
    settings
}

#[tauri::command]
fn set_riot_client_dir(state: State<AppState>, dir: String) -> Result<Settings, String> {
    let path = PathBuf::from(&dir);
    if !riot::is_valid_client_dir(&path) {
        return Err(format!(
            "'{dir}' no parece una instalación válida del Riot Client (falta {}).",
            riot::CLIENT_EXE
        ));
    }
    let mut settings = state.store.load_settings();
    settings.riot_client_dir = Some(dir);
    state.store.save_settings(&settings)?;
    Ok(settings)
}

#[tauri::command]
fn list_profiles(state: State<AppState>) -> Vec<Profile> {
    state.store.load_profiles()
}

#[tauri::command]
fn add_profile(
    state: State<AppState>,
    name: String,
    product: Option<String>,
    server_id: Option<String>,
) -> Result<Profile, String> {
    state.store.add_profile(&name, product, server_id)
}

#[tauri::command]
fn add_server(state: State<AppState>, name: String) -> Result<Settings, String> {
    state.store.add_server(&name)
}

#[tauri::command]
fn rename_server(state: State<AppState>, id: String, name: String) -> Result<Settings, String> {
    state.store.rename_server(&id, &name)
}

#[tauri::command]
fn delete_server(state: State<AppState>, id: String) -> Result<Settings, String> {
    state.store.delete_server(&id)
}

#[tauri::command]
fn reorder_servers(state: State<AppState>, ids: Vec<String>) -> Result<Settings, String> {
    state.store.reorder_servers(&ids)
}

#[tauri::command]
fn reorder_profiles(state: State<AppState>, ids: Vec<String>) -> Result<Vec<Profile>, String> {
    state.store.reorder_profiles(&ids)
}

#[tauri::command]
fn set_profile_credentials(
    state: State<AppState>,
    id: String,
    username: String,
    password: String,
) -> Result<(), String> {
    state.store.set_credentials(&id, &username, &password)
}

#[tauri::command]
fn delete_profile_credentials(state: State<AppState>, id: String) -> Result<(), String> {
    state.store.delete_credentials(&id)
}

/// Returns the stored username+password for the UI to reveal/copy on an
/// explicit user action (assisted login when captcha blocks auto-login).
#[tauri::command]
fn reveal_profile_credentials(
    state: State<AppState>,
    id: String,
) -> Result<Option<(String, String)>, String> {
    Ok(state.store.get_credentials(&id))
}

#[tauri::command]
fn set_profile_server(
    state: State<AppState>,
    id: String,
    server_id: String,
) -> Result<(), String> {
    state.store.set_profile_server(&id, &server_id)
}

#[tauri::command]
fn update_profile(
    state: State<AppState>,
    id: String,
    name: Option<String>,
    product: Option<Option<String>>,
) -> Result<Profile, String> {
    state.store.update_profile(&id, name, product, None)
}

#[tauri::command]
fn delete_profile(state: State<AppState>, id: String) -> Result<(), String> {
    state.store.delete_profile(&id)
}

#[tauri::command]
fn is_riot_running() -> bool {
    riot::any_running()
}

fn emit_notice(app: &AppHandle, message: &str) {
    let _ = app.emit("switch-notice", serde_json::json!({ "message": message }));
}

/// The saved session expired and headless login isn't possible (captcha or
/// no stored credentials). Ask the UI to prompt the user to finish login in
/// the client — offering to reveal/copy stored credentials when we have them.
fn emit_login_needed(app: &AppHandle, profile_name: &str, has_credentials: bool) {
    let _ = app.emit(
        "login-needed",
        serde_json::json!({ "profileName": profile_name, "hasCredentials": has_credentials }),
    );
}

/// Post-launch babysitter. The Riot Client ignores --launch-product when
/// the restored session is still validating at boot (race on the game:play
/// permission), so this thread does the follow-up work over the local API:
///
/// 1. Waits for the lockfile and checks the RSO authorization.
/// 2. If the saved session expired and the profile has stored credentials,
///    submits them (as the login form would). Riot may demand a captcha,
///    which cannot be solved headless — the user is notified instead.
/// 3. Once authorized, presses "Play" via the product-launcher endpoint
///    until the game process appears.
fn spawn_post_launch(
    app: AppHandle,
    store: profiles::Store,
    product: Option<String>,
    profile_name: String,
    credentials: Option<(String, String)>,
) {
    std::thread::spawn(move || {
        let game_process = product.as_deref().and_then(riot::product_process);
        let start = std::time::Instant::now();
        let deadline = start + std::time::Duration::from_secs(90);
        // Grace period: right after launch, `is_authorized` is briefly false
        // while the restored session validates. Only conclude the session is
        // expired if it's STILL unauthorized past this window — otherwise a
        // normal, valid launch gets misdiagnosed as expired and Play never
        // fires.
        // Grace before concluding the session expired: right after launch the
        // session is still restoring, so early Play failures are expected.
        let expiry_grace = std::time::Duration::from_secs(24);
        let mut login_attempts = 0u8;
        let mut play_failures = 0u8;
        let mut renewed = false;
        let mut prompted = false;

        while std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_secs(4));

            if let Some(game_process) = game_process {
                if riot::is_running(game_process) {
                    store.log(&format!("post_launch: {game_process} en marcha, listo"));
                    return;
                }
            }
            if !riot::is_running(riot::CLIENT_EXE) {
                store.log("post_launch: el Riot Client ya no está corriendo, se aborta");
                return;
            }
            let Some(api) = riot::read_lockfile() else {
                store.log("post_launch: lockfile aún no disponible, esperando…");
                continue;
            };

            // Pressing Play is the action AND the login probe: the endpoint
            // only succeeds when the session is valid. This is why it can't be
            // gated behind a separate auth check (which is unreliable).
            let logged_in = if let Some(product) = product.as_deref() {
                match riot::launch_product_via_api(&api, product, "live") {
                    Ok(resp) => {
                        let ok = riot::launch_succeeded(&resp);
                        store.log(&format!(
                            "post_launch: Play {} → {}",
                            if ok { "OK" } else { "falló" },
                            resp.replace('\n', " | ")
                        ));
                        ok
                    }
                    Err(e) => {
                        store.log(&format!("post_launch: error llamando a la API local: {e}"));
                        false
                    }
                }
            } else {
                // "Solo cliente": no Play to press, fall back to the auth check.
                let ok = riot::is_authorized(&api);
                if ok {
                    store.log("post_launch: cliente logueado, sin producto que lanzar");
                    return;
                }
                ok
            };

            if logged_in {
                play_failures = 0;
                if login_attempts > 0 && !renewed {
                    renewed = true;
                    emit_notice(&app, &format!(
                        "Sesión de «{profile_name}» renovada automáticamente con las credenciales guardadas."
                    ));
                }
                continue; // Game is launching; the top of the loop will catch it.
            }

            // Not logged in. Wait out the grace period + a couple of confirming
            // failures before concluding the saved session expired.
            play_failures = play_failures.saturating_add(1);
            if start.elapsed() < expiry_grace || play_failures < 2 || prompted {
                continue;
            }

            let captcha = riot::captcha_required(&api);
            match &credentials {
                Some((user, pass)) if !captcha && login_attempts < 2 => {
                    login_attempts += 1;
                    store.log(&format!(
                        "post_launch: sin captcha, intento de login automático {login_attempts}"
                    ));
                    match riot::credential_login(&api, user, pass) {
                        Ok(riot::LoginOutcome::Submitted(r)) => {
                            store.log(&format!("post_launch: login enviado → {}", r.replace('\n', " | ")));
                            play_failures = 0; // give the login a chance before re-counting
                        }
                        Ok(riot::LoginOutcome::CaptchaRequired(_))
                        | Ok(riot::LoginOutcome::InvalidCredentials(_)) => {
                            prompted = true;
                            emit_login_needed(&app, &profile_name, true);
                        }
                        Err(e) => store.log(&format!("post_launch: error en login: {e}")),
                    }
                }
                creds => {
                    prompted = true;
                    store.log(&format!(
                        "post_launch: login manual requerido (captcha={captcha}, credenciales={})",
                        creds.is_some()
                    ));
                    emit_login_needed(&app, &profile_name, creds.is_some());
                }
            }
        }
        store.log("post_launch: tiempo agotado");
    });
}

/// Full account switch: kill Riot, save the active profile's session,
/// restore the target profile's session, relaunch the client.
/// Returns non-fatal warnings to surface in the UI.
#[tauri::command]
async fn switch_profile(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let store = &state.store;

        let client_dir = resolve_client_dir(store)?;
        let profiles = store.load_profiles();
        let target = profiles
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| format!("Perfil '{id}' no encontrado."))?
            .clone();

        let settings_before = store.load_settings();
        store.log(&format!(
            "switch_profile: destino='{}' ({id}), activo_previo={:?}, riot_corriendo={}",
            target.name,
            settings_before.active_profile,
            riot::any_running()
        ));

        emit_progress(&app, "closing", 10);
        riot::kill_all();
        if !riot::wait_until_all_dead() {
            store.log("switch_profile: TIMEOUT cerrando procesos de Riot");
            return Err("No se pudieron cerrar los procesos de Riot a tiempo.".into());
        }
        store.log("switch_profile: procesos de Riot cerrados");
        // Grace period: the client can still be flushing files right after dying.
        std::thread::sleep(std::time::Duration::from_millis(500));

        let mut warnings = Vec::new();
        let mut settings = store.load_settings();
        if let Some(active) = settings.active_profile.clone() {
            if active != id && profiles.iter().any(|p| p.id == active) {
                emit_progress(&app, "saving", 35);
                let prev_name = profiles
                    .iter()
                    .find(|p| p.id == active)
                    .map(|p| p.name.clone())
                    .unwrap_or_default();
                warnings.extend(
                    store
                        .save_session(&active, &client_dir)?
                        .into_iter()
                        .map(|w| format!("«{prev_name}»: {w}")),
                );
            } else {
                store.log(&format!(
                    "switch_profile: no se guarda sesión previa (activo={active}, destino={id})"
                ));
            }
        } else {
            store.log("switch_profile: sin perfil activo previo, no se guarda nada");
        }

        emit_progress(&app, "restoring", 60);
        store.restore_session(&id, &client_dir)?;

        emit_progress(&app, "launching", 85);
        riot::launch_client(&client_dir, target.product.as_deref())?;
        store.log(&format!(
            "switch_profile: cliente lanzado (producto={:?})",
            target.product
        ));
        spawn_post_launch(
            app.clone(),
            store.clone(),
            target.product.clone(),
            target.name.clone(),
            store.get_credentials(&id),
        );

        settings.active_profile = Some(id.clone());
        store.save_settings(&settings)?;
        store.update_profile(&id, None, None, Some(true))?;

        emit_progress(&app, "done", 100);
        Ok(warnings)
    })
    .await
    .map_err(|e| format!("Fallo interno: {e}"))?
}

/// Closes the Riot Client and saves the active profile's session.
/// Returns non-fatal warnings to surface in the UI.
#[tauri::command]
async fn stop_client(app: AppHandle) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let store = &state.store;

        let settings = store.load_settings();
        store.log(&format!(
            "stop_client: activo={:?}, riot_corriendo={}",
            settings.active_profile,
            riot::any_running()
        ));

        emit_progress(&app, "closing", 20);
        riot::kill_all();
        if !riot::wait_until_all_dead() {
            store.log("stop_client: TIMEOUT cerrando procesos de Riot");
            return Err("No se pudieron cerrar los procesos de Riot a tiempo.".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(500));

        let mut warnings = Vec::new();
        if let Some(active) = &settings.active_profile {
            if let Ok(client_dir) = resolve_client_dir(store) {
                emit_progress(&app, "saving", 60);
                warnings = store.save_session(active, &client_dir)?;
            }
        }
        emit_progress(&app, "done", 100);
        Ok(warnings)
    })
    .await
    .map_err(|e| format!("Fallo interno: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let store = Store::new(data_dir);
            store.ensure_defaults().map_err(|e| -> Box<dyn std::error::Error> { e.into() })?;
            app.manage(AppState { store });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            set_riot_client_dir,
            list_profiles,
            add_profile,
            update_profile,
            delete_profile,
            add_server,
            rename_server,
            delete_server,
            reorder_servers,
            reorder_profiles,
            set_profile_server,
            set_profile_credentials,
            delete_profile_credentials,
            reveal_profile_credentials,
            is_riot_running,
            switch_profile,
            stop_client,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
