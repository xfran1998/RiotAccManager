//! Profile database + per-profile backup of the Riot Client session files.
//!
//! A "profile" is just a folder with copies of the files that carry the
//! Riot login/session state. Switching accounts = swapping those files
//! while no Riot process is running. No password is ever stored.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// A session file (or dir) that must be swapped per profile.
/// `lockfile` is intentionally excluded — it is transient and restoring
/// a stale one breaks the client.
struct SessionEntry {
    /// File/dir name inside the profile backup folder.
    backup_name: &'static str,
    base: Base,
    rel_path: &'static str,
    is_dir: bool,
}

enum Base {
    LocalAppData,
    InstallDir,
}

const SESSION_ENTRIES: &[SessionEntry] = &[
    SessionEntry {
        backup_name: "RiotGamesPrivateSettings.yaml",
        base: Base::LocalAppData,
        rel_path: "Riot Games/Riot Client/Data/RiotGamesPrivateSettings.yaml",
        is_dir: false,
    },
    SessionEntry {
        backup_name: "Sessions",
        base: Base::LocalAppData,
        rel_path: "Riot Games/Riot Client/Data/Sessions",
        is_dir: true,
    },
    SessionEntry {
        backup_name: "RiotClientSettings.yaml",
        base: Base::LocalAppData,
        rel_path: "Riot Games/Riot Client/Config/RiotClientSettings.yaml",
        is_dir: false,
    },
    SessionEntry {
        backup_name: "client.config.yaml",
        base: Base::InstallDir,
        rel_path: "Config/client.config.yaml",
        is_dir: false,
    },
    SessionEntry {
        backup_name: "client.settings.yaml",
        base: Base::InstallDir,
        rel_path: "Config/client.settings.yaml",
        is_dir: false,
    },
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    /// Product to auto-launch: "league_of_legends", "valorant", or null (just the client).
    #[serde(default)]
    pub product: Option<String>,
    /// False until the profile has been launched once (needs manual login).
    #[serde(default)]
    pub logged_in: bool,
    /// Server (folder) this profile belongs to. Backfilled to the first
    /// server on startup when missing.
    #[serde(default)]
    pub server_id: Option<String>,
    /// True when user+password are stored in the Windows Credential
    /// Manager for automatic re-login (the secret itself never lives here).
    #[serde(default)]
    pub has_credentials: bool,
}

/// A "server" is just an ordered folder for grouping profiles (EUW, NA…).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Server {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Settings {
    #[serde(default)]
    pub riot_client_dir: Option<String>,
    /// Profile that owns the session currently living in the Riot Client files.
    #[serde(default)]
    pub active_profile: Option<String>,
    /// Ordered list of servers (folders). Never empty after ensure_defaults.
    #[serde(default)]
    pub servers: Vec<Server>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct ProfilesFile {
    profiles: Vec<Profile>,
}

/// All persistent state, rooted at the app data dir.
#[derive(Clone)]
pub struct Store {
    root: PathBuf,
}

impl Store {
    pub fn new(root: PathBuf) -> Self {
        Store { root }
    }

    /// Appends a timestamped line to debug.log (and mirrors it to stdout).
    pub fn log(&self, msg: &str) {
        let line = format!("[{}] {}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f"), msg);
        println!("{line}");
        if let Ok(mut file) = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.root.join("debug.log"))
        {
            use std::io::Write;
            let _ = writeln!(file, "{line}");
        }
    }

    fn profiles_file(&self) -> PathBuf {
        self.root.join("profiles.json")
    }

    fn settings_file(&self) -> PathBuf {
        self.root.join("settings.json")
    }

    fn profile_dir(&self, id: &str) -> PathBuf {
        self.root.join("profiles").join(id)
    }

    pub fn load_profiles(&self) -> Vec<Profile> {
        read_json(&self.profiles_file())
            .map(|f: ProfilesFile| f.profiles)
            .unwrap_or_default()
    }

    fn save_profiles(&self, profiles: &[Profile]) -> Result<(), String> {
        write_json(&self.profiles_file(), &ProfilesFile { profiles: profiles.to_vec() })
    }

    pub fn load_settings(&self) -> Settings {
        read_json(&self.settings_file()).unwrap_or_default()
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<(), String> {
        write_json(&self.settings_file(), settings)
    }

    /* ── Credentials (Windows Credential Manager via keyring) ── */

    fn credential_entry(id: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new("RiotAccManager", id)
            .map_err(|e| format!("No se pudo acceder al almacén de credenciales: {e}"))
    }

    pub fn set_credentials(&self, id: &str, username: &str, password: &str) -> Result<(), String> {
        let username = username.trim();
        if username.is_empty() || password.is_empty() {
            return Err("Usuario y contraseña no pueden estar vacíos.".into());
        }
        if username.contains('\n') {
            return Err("El usuario no puede contener saltos de línea.".into());
        }
        Self::credential_entry(id)?
            .set_password(&format!("{username}\n{password}"))
            .map_err(|e| format!("No se pudieron guardar las credenciales: {e}"))?;
        self.set_has_credentials(id, true)?;
        self.log(&format!("credentials[{id}]: guardadas en el Credential Manager"));
        Ok(())
    }

    pub fn get_credentials(&self, id: &str) -> Option<(String, String)> {
        let secret = Self::credential_entry(id).ok()?.get_password().ok()?;
        let (user, pass) = secret.split_once('\n')?;
        Some((user.to_string(), pass.to_string()))
    }

    pub fn delete_credentials(&self, id: &str) -> Result<(), String> {
        if let Ok(entry) = Self::credential_entry(id) {
            let _ = entry.delete_credential();
        }
        self.set_has_credentials(id, false)?;
        self.log(&format!("credentials[{id}]: eliminadas"));
        Ok(())
    }

    fn set_has_credentials(&self, id: &str, value: bool) -> Result<(), String> {
        let mut profiles = self.load_profiles();
        let profile = profiles
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| format!("Perfil '{id}' no encontrado."))?;
        profile.has_credentials = value;
        self.save_profiles(&profiles)
    }

    /// Guarantees at least one server (EUW) exists and every profile points
    /// to a valid server. Call once at startup.
    pub fn ensure_defaults(&self) -> Result<(), String> {
        let mut settings = self.load_settings();
        if settings.servers.is_empty() {
            settings.servers.push(Server {
                id: uuid::Uuid::new_v4().to_string(),
                name: "EUW".to_string(),
            });
            self.save_settings(&settings)?;
        }
        let valid: Vec<String> = settings.servers.iter().map(|s| s.id.clone()).collect();
        let first = valid[0].clone();

        let mut profiles = self.load_profiles();
        let mut dirty = false;
        for profile in profiles.iter_mut() {
            let ok = profile.server_id.as_ref().is_some_and(|id| valid.contains(id));
            if !ok {
                profile.server_id = Some(first.clone());
                dirty = true;
            }
        }
        if dirty {
            self.save_profiles(&profiles)?;
        }
        Ok(())
    }

    pub fn add_server(&self, name: &str) -> Result<Settings, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("El nombre del servidor no puede estar vacío.".into());
        }
        let mut settings = self.load_settings();
        if settings.servers.iter().any(|s| s.name.eq_ignore_ascii_case(name)) {
            return Err(format!("Ya existe un servidor llamado '{name}'."));
        }
        settings.servers.push(Server {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.to_string(),
        });
        self.save_settings(&settings)?;
        Ok(settings)
    }

    pub fn rename_server(&self, id: &str, name: &str) -> Result<Settings, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("El nombre del servidor no puede estar vacío.".into());
        }
        let mut settings = self.load_settings();
        if settings
            .servers
            .iter()
            .any(|s| s.id != id && s.name.eq_ignore_ascii_case(name))
        {
            return Err(format!("Ya existe un servidor llamado '{name}'."));
        }
        let server = settings
            .servers
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| format!("Servidor '{id}' no encontrado."))?;
        server.name = name.to_string();
        self.save_settings(&settings)?;
        Ok(settings)
    }

    /// Deletes a server; its profiles move to the first remaining server.
    pub fn delete_server(&self, id: &str) -> Result<Settings, String> {
        let mut settings = self.load_settings();
        if settings.servers.len() <= 1 {
            return Err("No puedes borrar el último servidor.".into());
        }
        let before = settings.servers.len();
        settings.servers.retain(|s| s.id != id);
        if settings.servers.len() == before {
            return Err(format!("Servidor '{id}' no encontrado."));
        }
        self.save_settings(&settings)?;

        let fallback = settings.servers[0].id.clone();
        let mut profiles = self.load_profiles();
        let mut dirty = false;
        for profile in profiles.iter_mut() {
            if profile.server_id.as_deref() == Some(id) {
                profile.server_id = Some(fallback.clone());
                dirty = true;
            }
        }
        if dirty {
            self.save_profiles(&profiles)?;
        }
        Ok(settings)
    }

    /// Reorders servers to match `ids`; unknown ids are ignored and missing
    /// ones keep their relative order at the end.
    pub fn reorder_servers(&self, ids: &[String]) -> Result<Settings, String> {
        let mut settings = self.load_settings();
        settings.servers = reorder_by_ids(std::mem::take(&mut settings.servers), ids, |s| &s.id);
        self.save_settings(&settings)?;
        Ok(settings)
    }

    /// Reorders the profile list to match `ids` (same semantics as servers).
    pub fn reorder_profiles(&self, ids: &[String]) -> Result<Vec<Profile>, String> {
        let profiles = reorder_by_ids(self.load_profiles(), ids, |p| &p.id);
        self.save_profiles(&profiles)?;
        Ok(profiles)
    }

    pub fn set_profile_server(&self, id: &str, server_id: &str) -> Result<(), String> {
        let settings = self.load_settings();
        if !settings.servers.iter().any(|s| s.id == server_id) {
            return Err(format!("Servidor '{server_id}' no encontrado."));
        }
        let mut profiles = self.load_profiles();
        let profile = profiles
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| format!("Perfil '{id}' no encontrado."))?;
        profile.server_id = Some(server_id.to_string());
        self.save_profiles(&profiles)
    }

    pub fn add_profile(
        &self,
        name: &str,
        product: Option<String>,
        server_id: Option<String>,
    ) -> Result<Profile, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("El nombre del perfil no puede estar vacío.".into());
        }
        let mut profiles = self.load_profiles();
        if profiles.iter().any(|p| p.name.eq_ignore_ascii_case(name)) {
            return Err(format!("Ya existe un perfil llamado '{name}'."));
        }
        let settings = self.load_settings();
        let server_id = server_id
            .filter(|id| settings.servers.iter().any(|s| &s.id == id))
            .or_else(|| settings.servers.first().map(|s| s.id.clone()));
        let profile = Profile {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.to_string(),
            product,
            logged_in: false,
            server_id,
            has_credentials: false,
        };
        fs::create_dir_all(self.profile_dir(&profile.id))
            .map_err(|e| format!("No se pudo crear la carpeta del perfil: {e}"))?;
        profiles.push(profile.clone());
        self.save_profiles(&profiles)?;
        Ok(profile)
    }

    pub fn update_profile(
        &self,
        id: &str,
        name: Option<String>,
        product: Option<Option<String>>,
        logged_in: Option<bool>,
    ) -> Result<Profile, String> {
        let mut profiles = self.load_profiles();
        let profile = profiles
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| format!("Perfil '{id}' no encontrado."))?;
        if let Some(name) = name {
            let name = name.trim().to_string();
            if name.is_empty() {
                return Err("El nombre del perfil no puede estar vacío.".into());
            }
            profile.name = name;
        }
        if let Some(product) = product {
            profile.product = product;
        }
        if let Some(logged_in) = logged_in {
            profile.logged_in = logged_in;
        }
        let updated = profile.clone();
        self.save_profiles(&profiles)?;
        Ok(updated)
    }

    pub fn delete_profile(&self, id: &str) -> Result<(), String> {
        let mut profiles = self.load_profiles();
        let before = profiles.len();
        profiles.retain(|p| p.id != id);
        if profiles.len() == before {
            return Err(format!("Perfil '{id}' no encontrado."));
        }
        self.save_profiles(&profiles)?;

        let dir = self.profile_dir(id);
        if dir.is_dir() {
            remove_dir_retry(&dir)?;
        }
        if let Ok(entry) = Self::credential_entry(id) {
            let _ = entry.delete_credential();
        }

        let mut settings = self.load_settings();
        if settings.active_profile.as_deref() == Some(id) {
            settings.active_profile = None;
            self.save_settings(&settings)?;
        }
        Ok(())
    }

    /// Copies the live Riot Client session files into the profile's backup folder.
    /// Returns non-fatal warnings (e.g. a token-less live file that was NOT
    /// allowed to overwrite a good backup).
    pub fn save_session(&self, id: &str, riot_client_dir: &Path) -> Result<Vec<String>, String> {
        let backup_dir = self.profile_dir(id);
        fs::create_dir_all(&backup_dir)
            .map_err(|e| format!("No se pudo crear la carpeta de backup: {e}"))?;

        let mut warnings = Vec::new();
        self.log(&format!("save_session[{id}]: inicio (riot_dir={})", riot_client_dir.display()));
        for entry in SESSION_ENTRIES {
            let Some(source) = resolve_live_path(entry, riot_client_dir) else {
                self.log(&format!("save[{}]: base no resoluble, saltado", entry.backup_name));
                continue;
            };
            let dest = backup_dir.join(entry.backup_name);

            // Safeguard: never overwrite a good session backup with a
            // token-less private settings file (the client writes the token
            // a few seconds after login; a too-early switch captures a stub).
            if entry.backup_name == PRIVATE_SETTINGS_FILE {
                let src_size = file_size(&source);
                let dest_size = file_size(&dest);
                if src_size < MIN_TOKEN_FILE_SIZE && dest_size >= MIN_TOKEN_FILE_SIZE {
                    self.log(&format!(
                        "save[{}]: PROTEGIDO — el fichero en vivo ({src_size} bytes) no tiene token; \
                         se conserva el backup anterior ({dest_size} bytes)",
                        entry.backup_name
                    ));
                    warnings.push(
                        "La sesión en vivo no tenía el token de login (¿cambio demasiado rápido \
                         tras iniciar sesión?). Se ha conservado el backup anterior del perfil."
                            .to_string(),
                    );
                    continue;
                }
            }

            if entry.is_dir {
                if !source.is_dir() {
                    self.log(&format!("save[{}]: NO EXISTE {}", entry.backup_name, source.display()));
                    continue;
                }
                if dest.is_dir() {
                    remove_dir_retry(&dest)?;
                }
                copy_dir_recursive(&source, &dest)
                    .map_err(|e| format!("Error copiando '{}': {e}", entry.backup_name))?;
                self.log(&format!(
                    "save[{}]: dir copiado ({} entradas)",
                    entry.backup_name,
                    fs::read_dir(&dest).map(|d| d.count()).unwrap_or(0)
                ));
            } else {
                if !source.is_file() {
                    self.log(&format!("save[{}]: NO EXISTE {}", entry.backup_name, source.display()));
                    continue;
                }
                fs::copy(&source, &dest)
                    .map_err(|e| format!("Error copiando '{}': {e}", entry.backup_name))?;
                self.log(&format!(
                    "save[{}]: copiado {} ({})",
                    entry.backup_name,
                    source.display(),
                    describe_file(&source)
                ));
            }
        }
        self.log(&format!("save_session[{id}]: fin ({} avisos)", warnings.len()));
        Ok(warnings)
    }

    /// Writes the profile's backup over the live Riot Client files. Files the
    /// profile never backed up are removed so no stale session data survives.
    pub fn restore_session(&self, id: &str, riot_client_dir: &Path) -> Result<(), String> {
        let backup_dir = self.profile_dir(id);

        self.log(&format!("restore_session[{id}]: inicio (backup={})", backup_dir.display()));
        for entry in SESSION_ENTRIES {
            let Some(dest) = resolve_live_path(entry, riot_client_dir) else {
                self.log(&format!("restore[{}]: base no resoluble, saltado", entry.backup_name));
                continue;
            };
            let source = backup_dir.join(entry.backup_name);
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("No se pudo crear '{}': {e}", parent.display()))?;
            }
            if entry.is_dir {
                if dest.is_dir() {
                    remove_dir_retry(&dest)?;
                }
                if source.is_dir() {
                    copy_dir_recursive(&source, &dest)
                        .map_err(|e| format!("Error restaurando '{}': {e}", entry.backup_name))?;
                    self.log(&format!("restore[{}]: dir restaurado", entry.backup_name));
                } else {
                    self.log(&format!("restore[{}]: sin backup, dir en vivo eliminado", entry.backup_name));
                }
            } else if source.is_file() {
                fs::copy(&source, &dest)
                    .map_err(|e| format!("Error restaurando '{}': {e}", entry.backup_name))?;
                self.log(&format!(
                    "restore[{}]: restaurado ({})",
                    entry.backup_name,
                    describe_file(&source)
                ));
            } else if dest.is_file() {
                fs::remove_file(&dest)
                    .map_err(|e| format!("Error limpiando '{}': {e}", entry.backup_name))?;
                self.log(&format!("restore[{}]: sin backup, fichero en vivo eliminado", entry.backup_name));
            } else {
                self.log(&format!("restore[{}]: sin backup ni fichero en vivo", entry.backup_name));
            }
        }
        self.log(&format!("restore_session[{id}]: fin"));
        Ok(())
    }
}

/// Stable reorder: items follow the order of `ids`; items not mentioned
/// keep their relative order at the end; unknown ids are ignored.
fn reorder_by_ids<T>(items: Vec<T>, ids: &[String], key: impl Fn(&T) -> &String) -> Vec<T> {
    let mut remaining: Vec<Option<T>> = items.into_iter().map(Some).collect();
    let mut ordered = Vec::with_capacity(remaining.len());
    for id in ids {
        if let Some(slot) = remaining.iter_mut().find(|s| s.as_ref().is_some_and(|i| key(i) == id)) {
            ordered.push(slot.take().unwrap());
        }
    }
    ordered.extend(remaining.into_iter().flatten());
    ordered
}

const PRIVATE_SETTINGS_FILE: &str = "RiotGamesPrivateSettings.yaml";

/// Below this size the private settings file has no login token
/// (observed: ~484 bytes logged-out vs ~2500 bytes with token).
const MIN_TOKEN_FILE_SIZE: u64 = 1024;

fn file_size(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

/// "1234 bytes, mtime hace 12s" — enough to tell a fresh session token from a stale one.
fn describe_file(path: &Path) -> String {
    let Ok(meta) = fs::metadata(path) else { return "sin metadatos".into() };
    let age = meta
        .modified()
        .ok()
        .and_then(|m| m.elapsed().ok())
        .map(|d| format!("mtime hace {}s", d.as_secs()))
        .unwrap_or_else(|| "mtime desconocido".into());
    format!("{} bytes, {}", meta.len(), age)
}

fn resolve_live_path(entry: &SessionEntry, riot_client_dir: &Path) -> Option<PathBuf> {
    match entry.base {
        Base::LocalAppData => {
            let local = std::env::var("LOCALAPPDATA").ok()?;
            Some(Path::new(&local).join(entry.rel_path))
        }
        Base::InstallDir => Some(riot_client_dir.join(entry.rel_path)),
    }
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let raw = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    fs::write(path, raw).map_err(|e| format!("No se pudo escribir {}: {e}", path.display()))
}

fn copy_dir_recursive(source: &Path, dest: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dest)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let dest_path = dest.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir_recursive(&entry.path(), &dest_path)?;
        } else {
            fs::copy(entry.path(), &dest_path)?;
        }
    }
    Ok(())
}

/// remove_dir_all with retries: the OS can hold a brief lock right after
/// the Riot processes die.
fn remove_dir_retry(path: &Path) -> Result<(), String> {
    for attempt in 0..3 {
        match fs::remove_dir_all(path) {
            Ok(()) => return Ok(()),
            Err(_) if !path.exists() => return Ok(()),
            Err(e) if attempt == 2 => {
                return Err(format!("No se pudo borrar '{}': {e}", path.display()));
            }
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(100)),
        }
    }
    Ok(())
}
