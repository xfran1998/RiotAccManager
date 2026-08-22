import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import * as api from "./api";
import type { Product, Profile, Server, Settings, SwitchProgress } from "./types";
import { PRODUCT_LABELS } from "./types";
import {
  CARD_BACKGROUNDS,
  getProfileBackground,
  resolveBg,
  setProfileBackground,
} from "./backgrounds";
import "./App.css";

const STAGE_LABELS: Record<SwitchProgress["stage"], string> = {
  closing: "Cerrando cliente…",
  saving: "Guardando sesión…",
  restoring: "Restaurando sesión…",
  launching: "Lanzando…",
  done: "Listo",
};

const WARNING_DISMISSED_KEY = "warning-dismissed";
const SELECTED_SERVER_KEY = "selected-server";

type View = "accounts" | "add" | "settings";

type Busy =
  | { kind: "idle" }
  | { kind: "switching"; profileId: string; progress: SwitchProgress | null }
  | { kind: "stopping"; progress: SwitchProgress | null };

/* ── Iconos (SVG de trazo, rejilla 24px) ── */

const IconHome = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
    <path d="M3 11 L12 4 L21 11 V20 H14 V14 H10 V20 H3 Z" />
  </svg>
);

const IconPlus = ({ size = 22 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

const IconGear = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
    <circle cx="12" cy="12" r="3.2" />
    <path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2-1.2L14.2 3h-4.4l-.4 2.7a7 7 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2 1.2l.4 2.7h4.4l.4-2.7a7 7 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.06-.4.1-.8.1-1.2Z" />
  </svg>
);

const IconPlay = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
    <path d="M7 4 L20 12 L7 20 Z" />
  </svg>
);

const IconStop = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <rect x="6" y="6" width="12" height="12" rx="1.5" />
  </svg>
);

const IconCheck = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M4 12.5 L9.5 18 L20 6.5" />
  </svg>
);

const IconPencil = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
    <path d="M16.5 3.5 a2.12 2.12 0 0 1 3 3 L7 19 L3 20 L4 16 Z" />
  </svg>
);

const IconClose = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5">
    <line x1="3" y1="3" x2="11" y2="11" />
    <line x1="11" y1="3" x2="3" y2="11" />
  </svg>
);

const IconMinimize = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5">
    <line x1="2" y1="7" x2="12" y2="7" />
  </svg>
);

const IconFolder = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
    <path d="M3 7 V19 H21 V9 H12 L10 7 Z" />
    <path d="M3 7 V5 H9 L11 7" />
  </svg>
);

const IconWarn = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
    <path d="M12 3 L22 20 H2 Z" />
    <line x1="12" y1="10" x2="12" y2="14" />
    <circle cx="12" cy="17" r="0.6" />
  </svg>
);

const IconShield = () => (
  <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
    <path d="M12 3 L4 6 V11 C4 16 7.5 19.5 12 21 C16.5 19.5 20 16 20 11 V6 Z" />
    <path d="M9 12 L11 14 L15 9.5" />
  </svg>
);

export default function App() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [view, setView] = useState<View>("accounts");
  const [busy, setBusy] = useState<Busy>({ kind: "idle" });
  const [riotRunning, setRiotRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loginNeeded, setLoginNeeded] = useState<{
    profileName: string;
    hasCredentials: boolean;
  } | null>(null);
  const [editing, setEditing] = useState<Profile | null>(null);
  const [showAddServer, setShowAddServer] = useState(false);
  const [editingServers, setEditingServers] = useState(false);
  const [selectedServer, setSelectedServer] = useState<string | null>(() =>
    localStorage.getItem(SELECTED_SERVER_KEY),
  );
  // Drag & drop: qué se arrastra (chip de servidor o tarjeta) y sobre qué
  // chip está suspendida una tarjeta.
  const [dragServerId, setDragServerId] = useState<string | null>(null);
  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [dropChipId, setDropChipId] = useState<string | null>(null);
  const errorTimer = useRef<number | undefined>(undefined);

  const refresh = useCallback(async () => {
    const [p, s] = await Promise.all([api.listProfiles(), api.getSettings()]);
    setProfiles(p);
    setSettings(s);
  }, []);

  useEffect(() => {
    refresh().catch((e) => showError(String(e)));
  }, [refresh]);

  useEffect(() => {
    const unlisten = listen<SwitchProgress>("switch-progress", (event) => {
      setBusy((prev) =>
        prev.kind === "idle" ? prev : { ...prev, progress: event.payload },
      );
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Avisos asíncronos del backend (login automático, sesión renovada…)
  useEffect(() => {
    const unlisten = listen<{ message: string }>("switch-notice", (event) => {
      setNotice(event.payload.message);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Sesión caducada: el cliente pide login manual (captcha o sin credenciales).
  useEffect(() => {
    const unlisten = listen<{ profileName: string; hasCredentials: boolean }>(
      "login-needed",
      (event) => {
        setLoginNeeded(event.payload);
      },
    );
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const running = await api.isRiotRunning();
        if (!cancelled) setRiotRunning(running);
      } catch {
        /* ignore */
      }
    };
    poll();
    const id = window.setInterval(poll, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [busy.kind]);

  function showError(message: string) {
    setError(message);
    window.clearTimeout(errorTimer.current);
    errorTimer.current = window.setTimeout(() => setError(null), 8000);
  }

  async function handleSwitch(profile: Profile) {
    if (busy.kind !== "idle") return;
    setNotice(null);
    setLoginNeeded(null);
    setBusy({ kind: "switching", profileId: profile.id, progress: null });
    try {
      const warnings = await api.switchProfile(profile.id);
      if (warnings.length > 0) {
        setNotice(warnings.join(" "));
      } else if (!profile.logged_in) {
        setNotice(
          `Primera vez con «${profile.name}»: inicia sesión en el cliente con “Mantener la sesión iniciada” marcada. Después, tu sesión se guardará sola al cambiar de cuenta.`,
        );
      }
      await refresh();
    } catch (e) {
      showError(String(e));
    } finally {
      setBusy({ kind: "idle" });
    }
  }

  async function handleStop() {
    if (busy.kind !== "idle") return;
    setBusy({ kind: "stopping", progress: null });
    try {
      const warnings = await api.stopClient();
      if (warnings.length > 0) setNotice(warnings.join(" "));
      setRiotRunning(false);
    } catch (e) {
      showError(String(e));
    } finally {
      setBusy({ kind: "idle" });
    }
  }

  async function handleDelete(profile: Profile) {
    if (!window.confirm(`¿Eliminar el perfil «${profile.name}» y su sesión guardada?`)) return;
    try {
      await api.deleteProfile(profile.id);
      setEditing(null);
      await refresh();
    } catch (e) {
      showError(String(e));
    }
  }

  async function handlePickClientDir(): Promise<boolean> {
    try {
      const dir = await open({
        directory: true,
        title: "Selecciona la carpeta del Riot Client",
      });
      if (typeof dir === "string") {
        const s = await api.setRiotClientDir(dir);
        setSettings(s);
        return true;
      }
    } catch (e) {
      showError(String(e));
    }
    return false;
  }

  function selectServer(id: string) {
    setSelectedServer(id);
    localStorage.setItem(SELECTED_SERVER_KEY, id);
  }

  async function handleRenameServer(id: string, name: string) {
    try {
      setSettings(await api.renameServer(id, name));
    } catch (e) {
      showError(String(e));
    }
  }

  async function handleDeleteServer(server: Server) {
    const count = profiles.filter((p) => p.server_id === server.id).length;
    const suffix =
      count > 0 ? ` Sus ${count} cuenta(s) se moverán al primer servidor.` : "";
    if (!window.confirm(`¿Eliminar el servidor «${server.name}»?${suffix}`)) return;
    try {
      setSettings(await api.deleteServer(server.id));
      await refresh();
    } catch (e) {
      showError(String(e));
    }
  }

  /* ── Drag & drop: reordenar chips de servidor ── */

  function handleServerDragOver(overId: string) {
    if (!dragServerId || dragServerId === overId || !settings) return;
    const fromIdx = settings.servers.findIndex((s) => s.id === dragServerId);
    const toIdx = settings.servers.findIndex((s) => s.id === overId);
    if (fromIdx < 0 || toIdx < 0) return;
    const next = [...settings.servers];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setSettings({ ...settings, servers: next });
  }

  async function handleServerDragEnd() {
    setDragServerId(null);
    if (!settings) return;
    try {
      setSettings(await api.reorderServers(settings.servers.map((s) => s.id)));
    } catch (e) {
      showError(String(e));
    }
  }

  /* ── Drag & drop: reordenar tarjetas y moverlas de servidor ── */

  function handleCardDragOver(overId: string) {
    if (!dragCardId || dragCardId === overId) return;
    setProfiles((prev) => {
      const fromIdx = prev.findIndex((p) => p.id === dragCardId);
      const toIdx = prev.findIndex((p) => p.id === overId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  }

  async function handleCardDragEnd() {
    const cardId = dragCardId;
    setDragCardId(null);
    setDropChipId(null);
    if (!cardId) return;
    try {
      setProfiles(await api.reorderProfiles(profiles.map((p) => p.id)));
    } catch (e) {
      showError(String(e));
    }
  }

  async function handleDropCardOnServer(serverId: string) {
    const cardId = dragCardId;
    setDropChipId(null);
    if (!cardId) return;
    const card = profiles.find((p) => p.id === cardId);
    if (!card || card.server_id === serverId) return;
    try {
      await api.setProfileServer(cardId, serverId);
      await refresh();
    } catch (e) {
      showError(String(e));
    }
  }

  const activeId = settings?.active_profile ?? null;
  const switching = busy.kind === "switching" ? busy : null;
  const idle = busy.kind === "idle";
  const firstRun = settings !== null && settings.riot_client_dir === null;
  const appWindow = getCurrentWindow();

  const servers = settings?.servers ?? [];
  const currentServer = servers.some((s) => s.id === selectedServer)
    ? (selectedServer as string)
    : (servers[0]?.id ?? null);
  const visibleProfiles = profiles.filter((p) => p.server_id === currentServer);

  return (
    <div className="app">
      <div className="titlebar" data-tauri-drag-region>
        {!firstRun && (
          <>
            <div className="wordmark">
              <span className="wordmark-riot">RIOT</span>
              <span className="wordmark-rest">ACC MANAGER</span>
            </div>
            <span className="version">v0.1.0</span>
          </>
        )}
        <div className="titlebar-spacer" data-tauri-drag-region />
        <button className="win-btn" title="Minimizar" onClick={() => appWindow.minimize()}>
          <IconMinimize />
        </button>
        <button className="win-btn close" title="Cerrar" onClick={() => appWindow.close()}>
          <IconClose />
        </button>
      </div>

      {firstRun ? (
        <FirstRun onPick={handlePickClientDir} clientDir={settings?.riot_client_dir ?? null} />
      ) : (
        <div className="body">
          <nav className="rail">
            <button
              className={`rail-btn ${view === "accounts" ? "active" : ""}`}
              title="Cuentas"
              onClick={() => setView("accounts")}
            >
              <IconHome />
            </button>
            <button
              className={`rail-btn ${view === "add" ? "active" : ""}`}
              title="Añadir cuenta"
              onClick={() => setView("add")}
            >
              <IconPlus />
            </button>
            <button
              className={`rail-btn ${view === "settings" ? "active" : ""}`}
              title="Ajustes"
              onClick={() => setView("settings")}
            >
              <IconGear />
            </button>
          </nav>

          {view === "accounts" && (
            <div className="content">
              <div className="view-header">
                <h1 className="view-title">Cuentas</h1>
                <div className="server-row">
                  {servers.map((server) => {
                    const count = profiles.filter((p) => p.server_id === server.id).length;
                    if (editingServers) {
                      return (
                        <ServerChipEditor
                          key={server.id}
                          server={server}
                          canDelete={servers.length > 1}
                          onRename={(name) => handleRenameServer(server.id, name)}
                          onDelete={() => handleDeleteServer(server)}
                        />
                      );
                    }
                    return (
                      <div
                        key={server.id}
                        role="button"
                        tabIndex={0}
                        className={`server-chip ${server.id === currentServer ? "selected" : ""} ${
                          server.id === dragServerId ? "dragging" : ""
                        } ${server.id === dropChipId ? "drop-target" : ""}`}
                        draggable={idle}
                        onClick={() => selectServer(server.id)}
                        onDragStart={(e) => {
                          setDragServerId(server.id);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onDragEnd={handleServerDragEnd}
                        onDragOver={(e) => {
                          e.preventDefault();
                          if (dragServerId) handleServerDragOver(server.id);
                          else if (dragCardId) setDropChipId(server.id);
                        }}
                        onDragLeave={() => {
                          if (dropChipId === server.id) setDropChipId(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (dragCardId) handleDropCardOnServer(server.id);
                        }}
                      >
                        <span className="server-chip-name">{server.name}</span>
                        <span className="server-chip-count">{count}</span>
                      </div>
                    );
                  })}
                  <button
                    className="server-chip chip-add"
                    title="Añadir servidor"
                    onClick={() => setShowAddServer(true)}
                  >
                    <IconPlus size={14} />
                  </button>
                  <button
                    className={`server-chip chip-add ${editingServers ? "active" : ""}`}
                    title={editingServers ? "Terminar edición" : "Editar servidores"}
                    onClick={() => setEditingServers((v) => !v)}
                  >
                    {editingServers ? <IconCheck /> : <IconPencil />}
                  </button>
                </div>
                <span className="spacer" />
                <button
                  className="btn btn-ghost"
                  disabled={!idle || !riotRunning}
                  onClick={handleStop}
                  title="Cierra el cliente y guarda la sesión actual"
                >
                  <IconStop />
                  Detener cliente
                </button>
              </div>

              <div className="grid">
                {visibleProfiles.map((profile) => {
                  const isActive = profile.id === activeId;
                  const isSwitchingThis = switching?.profileId === profile.id;
                  const locked = !idle && !isSwitchingThis;
                  const bg = getProfileBackground(profile.id);
                  return (
                    <article
                      key={profile.id}
                      className={`card ${isSwitchingThis ? "switching" : ""} ${locked ? "locked" : ""} ${!profile.logged_in && !isSwitchingThis ? "pending" : ""} ${
                        profile.id === dragCardId ? "dragging" : ""
                      }`}
                      style={{ background: bg.css }}
                      draggable={idle}
                      onDragStart={(e) => {
                        setDragCardId(profile.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onDragEnd={handleCardDragEnd}
                      onDragOver={(e) => {
                        if (dragCardId) {
                          e.preventDefault();
                          handleCardDragOver(profile.id);
                        }
                      }}
                    >
                      <div className="card-main">
                        <div>
                          <div className="card-name-row">
                            <h2 className="card-name">{profile.name}</h2>
                            <button
                              className="card-edit"
                              title="Editar perfil"
                              onClick={() => setEditing(profile)}
                            >
                              <IconPencil />
                            </button>
                          </div>
                          {isSwitchingThis ? (
                            <span className="card-sub progress">
                              {switching?.progress
                                ? `${STAGE_LABELS[switching.progress.stage]} ${switching.progress.percent}%`
                                : "Preparando…"}
                            </span>
                          ) : isActive ? (
                            <span className="card-sub active">Sesión activa</span>
                          ) : profile.logged_in ? (
                            <span className="card-sub">Sesión guardada</span>
                          ) : (
                            <span className="card-sub pending">Requiere iniciar sesión una vez</span>
                          )}
                        </div>
                        {isSwitchingThis ? (
                          <div className="card-bar">
                            <div
                              className="card-bar-fill"
                              style={{ width: `${switching?.progress?.percent ?? 5}%` }}
                            />
                          </div>
                        ) : (
                          <span className="card-product">
                            {profile.product ? PRODUCT_LABELS[profile.product] : "Riot Client"}
                          </span>
                        )}
                      </div>
                      {isSwitchingThis ? (
                        <div className="card-action neutral">
                          <IconStop size={18} />
                        </div>
                      ) : (
                        <button
                          className="card-action"
                          title={isActive ? "Relanzar" : "Entrar con esta cuenta"}
                          disabled={!idle}
                          onClick={() => handleSwitch(profile)}
                        >
                          <IconPlay />
                        </button>
                      )}
                    </article>
                  );
                })}

                <button className="card-add" disabled={!idle} onClick={() => setView("add")}>
                  <IconPlus size={18} />
                  Añadir cuenta
                </button>
              </div>

              {visibleProfiles.length === 0 && (
                <p className="empty-hint">
                  Crea un perfil por cada cuenta. Al lanzarlo por primera vez, inicia
                  sesión con <strong>“Mantener la sesión iniciada”</strong> marcada — a
                  partir de ahí el cambio de cuenta es de un clic y sin contraseñas.
                </p>
              )}

              <div className="statusbar">
                {switching ? (
                  <>
                    <span className="dot busy" />
                    <span>
                      Cambiando a{" "}
                      <strong>
                        {profiles.find((p) => p.id === switching.profileId)?.name ?? "…"}
                      </strong>{" "}
                      — el resto de tarjetas quedan bloqueadas hasta terminar
                    </span>
                  </>
                ) : busy.kind === "stopping" ? (
                  <>
                    <span className="dot busy" />
                    <span>
                      {busy.progress ? STAGE_LABELS[busy.progress.stage] : "Cerrando cliente…"}
                    </span>
                  </>
                ) : (
                  <>
                    <span className={`dot ${riotRunning ? "on" : "off"}`} />
                    <span>{riotRunning ? "Riot Client en ejecución" : "Riot Client cerrado"}</span>
                  </>
                )}
                <span className="spacer" />
                <span className="statusbar-path">{settings?.riot_client_dir ?? ""}</span>
              </div>
            </div>
          )}

          {view === "add" && (
            <AddView
              nextNumber={profiles.length + 1}
              disabled={!idle}
              servers={servers}
              defaultServerId={currentServer}
              onCancel={() => setView("accounts")}
              onCreate={async (name, product, bgId, serverId) => {
                const created = await api.addProfile(name, product, serverId ?? undefined);
                setProfileBackground(created.id, bgId);
                if (serverId) selectServer(serverId);
                await refresh();
                setView("accounts");
              }}
              onError={showError}
            />
          )}

          {view === "settings" && (
            <SettingsView
              settings={settings}
              profileCount={profiles.length}
              onPickClientDir={handlePickClientDir}
              onDeleteAll={async () => {
                for (const p of profiles) {
                  await api.deleteProfile(p.id);
                }
                await refresh();
              }}
              onError={showError}
            />
          )}
        </div>
      )}

      {notice && (
        <div className="toast toast-notice" role="status">
          <span>{notice}</span>
          <button onClick={() => setNotice(null)}>
            <IconClose size={12} />
          </button>
        </div>
      )}
      {error && (
        <div className="toast toast-error" role="alert">
          <span>{error}</span>
          <button onClick={() => setError(null)}>
            <IconClose size={12} />
          </button>
        </div>
      )}

      {loginNeeded && (
        <LoginAssistModal
          profileName={loginNeeded.profileName}
          hasCredentials={loginNeeded.hasCredentials}
          profileId={profiles.find((p) => p.name === loginNeeded.profileName)?.id ?? null}
          onClose={() => setLoginNeeded(null)}
          onError={showError}
        />
      )}

      {editing && (
        <EditModal
          profile={editing}
          servers={servers}
          onClose={() => setEditing(null)}
          onSubmit={async (name, product, serverId) => {
            await api.updateProfile(editing.id, name, product);
            if (serverId && serverId !== editing.server_id) {
              await api.setProfileServer(editing.id, serverId);
            }
            setEditing(null);
            await refresh();
          }}
          onDelete={() => handleDelete(editing)}
          onError={showError}
        />
      )}

      {showAddServer && (
        <ServerModal
          onClose={() => setShowAddServer(false)}
          onSubmit={async (name) => {
            const s = await api.addServer(name);
            setSettings(s);
            const created = s.servers.find((srv) => srv.name === name.trim());
            if (created) selectServer(created.id);
            setShowAddServer(false);
          }}
          onError={showError}
        />
      )}
    </div>
  );
}

/* ── Añadir cuenta ── */

const PRODUCT_OPTIONS = [
  ["league_of_legends", "League of Legends"],
  ["valorant", "VALORANT"],
  [null, "Solo cliente"],
] as const;

interface AddViewProps {
  nextNumber: number;
  disabled: boolean;
  servers: Server[];
  defaultServerId: string | null;
  onCancel: () => void;
  onCreate: (
    name: string,
    product: Product,
    bgId: string,
    serverId: string | null,
  ) => Promise<void>;
  onError: (message: string) => void;
}

function AddView({
  nextNumber,
  disabled,
  servers,
  defaultServerId,
  onCancel,
  onCreate,
  onError,
}: AddViewProps) {
  const [name, setName] = useState("");
  const [product, setProduct] = useState<Product>("league_of_legends");
  const [serverId, setServerId] = useState<string | null>(defaultServerId);
  const [bgId, setBgId] = useState(CARD_BACKGROUNDS[0].id);
  const [saving, setSaving] = useState(false);
  const [warningDismissed, setWarningDismissed] = useState(
    () => localStorage.getItem(WARNING_DISMISSED_KEY) === "1",
  );

  const autoName = `Cuenta ${nextNumber}`;
  const finalName = name.trim() || autoName;
  const bg = resolveBg(bgId);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving || disabled) return;
    setSaving(true);
    try {
      await onCreate(finalName, product, bgId, serverId);
    } catch (e) {
      onError(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="content" onSubmit={submit}>
      <h1 className="view-title">Añadir cuenta</h1>
      <div className="form-columns">
        <div className="form-col">
          {!warningDismissed && (
            <div className="banner-warn">
              <span style={{ color: "var(--warn)", flexShrink: 0, marginTop: 1 }}>
                <IconWarn />
              </span>
              <div style={{ flexGrow: 1 }}>
                <div className="banner-warn-title">
                  Marca «Mantener la sesión iniciada» al entrar
                </div>
                <div className="banner-warn-body">
                  La primera vez tendrás que iniciar sesión manualmente en el cliente
                  de Riot. Sin esa casilla, la sesión no se puede guardar.
                </div>
              </div>
              <button
                type="button"
                className="banner-close"
                title="No volver a mostrar"
                onClick={() => {
                  localStorage.setItem(WARNING_DISMISSED_KEY, "1");
                  setWarningDismissed(true);
                }}
              >
                <IconClose />
              </button>
            </div>
          )}

          <div className="field">
            <span className="field-label">Nombre del perfil</span>
            <input
              autoFocus
              className="text-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={autoName}
              maxLength={40}
            />
            <span className="field-hint">Si lo dejas vacío se llamará «{autoName}»</span>
          </div>

          <div className="field">
            <span className="field-label">Juego a lanzar</span>
            <div className="segmented">
              {PRODUCT_OPTIONS.map(([value, label]) => (
                <button
                  type="button"
                  key={String(value)}
                  className={`segment ${product === value ? "selected" : ""}`}
                  onClick={() => setProduct(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <span className="field-label">Servidor</span>
            <div className="segmented">
              {servers.map((server) => (
                <button
                  type="button"
                  key={server.id}
                  className={`segment ${serverId === server.id ? "selected" : ""}`}
                  onClick={() => setServerId(server.id)}
                >
                  {server.name}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <span className="field-label">Fondo de la tarjeta</span>
            <div className="bg-grid">
              {CARD_BACKGROUNDS.map((b) => (
                <button
                  type="button"
                  key={b.id}
                  className={`bg-swatch ${b.id === bgId ? "selected" : ""}`}
                  style={{ background: b.css }}
                  title={b.id}
                  onClick={() => setBgId(b.id)}
                />
              ))}
              <CustomColorSwatch
                current={bgId.startsWith("#") ? bgId : null}
                onPick={setBgId}
              />
            </div>
          </div>

          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={saving || disabled}>
              {saving ? "Creando…" : "Crear perfil"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={onCancel}>
              Cancelar
            </button>
          </div>
        </div>

        <div className="preview-col">
          <span className="field-label">Vista previa</span>
          <div className="card pending" style={{ background: bg.css, flexShrink: 0 }}>
            <div className="card-main">
              <div>
                <div className="card-name-row">
                  <h2 className="card-name">{finalName}</h2>
                </div>
                <span className="card-sub pending">Requiere iniciar sesión una vez</span>
              </div>
              <span className="card-product">
                {product ? PRODUCT_LABELS[product] : "Riot Client"}
              </span>
            </div>
            <div className="card-action neutral">
              <IconPlay />
            </div>
          </div>
          <span className="field-hint" style={{ lineHeight: 1.5 }}>
            Así se verá la tarjeta en la pantalla de cuentas. El primer inicio de
            sesión se hace en el cliente de Riot; después el cambio es de un clic.
          </span>
        </div>
      </div>
    </form>
  );
}

/* ── Ajustes ── */

interface SettingsViewProps {
  settings: Settings | null;
  profileCount: number;
  onPickClientDir: () => Promise<boolean>;
  onDeleteAll: () => Promise<void>;
  onError: (message: string) => void;
}

function SettingsView({
  settings,
  profileCount,
  onPickClientDir,
  onDeleteAll,
  onError,
}: SettingsViewProps) {
  const [confirmingDeleteAll, setConfirmingDeleteAll] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function deleteAll() {
    setDeleting(true);
    try {
      await onDeleteAll();
    } catch (e) {
      onError(String(e));
    } finally {
      setDeleting(false);
      setConfirmingDeleteAll(false);
    }
  }

  return (
    <div className="content">
      <h1 className="view-title">Ajustes</h1>
      <div className="settings-list">
        <div className="setting-row">
          <div className="setting-info">
            <span className="setting-title">Cliente de Riot</span>
            <span className="setting-desc" title={settings?.riot_client_dir ?? undefined}>
              {settings?.riot_client_dir ?? "No detectado"}
            </span>
          </div>
          <button className="btn btn-ghost" onClick={() => onPickClientDir()}>
            Cambiar carpeta
          </button>
        </div>

        <div className="setting-row soon">
          <div className="setting-info">
            <span className="setting-title">
              Vanguard <span className="tag-soon">Próximamente</span>
            </span>
            <span className="setting-desc">
              Controla el servicio anti-trampas sin salir de la app
            </span>
          </div>
        </div>

        <div className="setting-row soon">
          <div className="setting-info">
            <span className="setting-title">
              Compartir configuración del juego <span className="tag-soon">Próximamente</span>
            </span>
            <span className="setting-desc">
              Usa los mismos ajustes in-game (game.cfg, teclas, HUD) en todos los perfiles
            </span>
          </div>
        </div>

        <div className="setting-row soon">
          <div className="setting-info">
            <span className="setting-title">
              Bandeja del sistema <span className="tag-soon">Próximamente</span>
            </span>
            <span className="setting-desc">Cerrar y minimizar a la bandeja</span>
          </div>
        </div>

        <div className="setting-row danger">
          <div className="setting-info">
            <span className="setting-title">Borrar todos los perfiles</span>
            <span className="setting-desc">
              Elimina los perfiles y sus sesiones guardadas. No afecta a tus cuentas de Riot.
            </span>
          </div>
          {confirmingDeleteAll ? (
            <>
              <button className="btn btn-ghost" onClick={() => setConfirmingDeleteAll(false)}>
                Cancelar
              </button>
              <button className="btn btn-danger" disabled={deleting} onClick={deleteAll}>
                {deleting ? "Borrando…" : `Sí, borrar ${profileCount}`}
              </button>
            </>
          ) : (
            <button
              className="btn btn-danger"
              disabled={profileCount === 0}
              onClick={() => setConfirmingDeleteAll(true)}
            >
              Borrar todo
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── Primer arranque ── */

interface FirstRunProps {
  clientDir: string | null;
  onPick: () => Promise<boolean>;
}

function FirstRun({ clientDir, onPick }: FirstRunProps) {
  const [pickError, setPickError] = useState<string | null>(null);

  async function pick() {
    setPickError(null);
    try {
      await onPick();
    } catch (e) {
      setPickError(String(e));
    }
  }

  return (
    <div className="firstrun">
      <div className="firstrun-emblem" style={{ color: "var(--accent-hi)" }}>
        <IconShield />
      </div>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
        <div className="firstrun-title">
          <span className="wordmark-riot">RIOT</span>
          <span className="wordmark-rest">ACC MANAGER</span>
        </div>
        <span className="firstrun-sub">
          Para empezar, indica dónde está instalado el cliente de Riot. Solo hará
          falta una vez.
        </span>
      </div>
      <div className="firstrun-picker">
        <div className="firstrun-row">
          <div className={`firstrun-path ${clientDir ? "chosen" : ""}`}>
            <span style={{ color: "var(--text-mid)", flexShrink: 0, display: "flex" }}>
              <IconFolder />
            </span>
            <span>{clientDir ?? "Carpeta del Riot Client sin seleccionar"}</span>
          </div>
          <button className="btn btn-ghost" style={{ padding: "12px 20px" }} onClick={pick}>
            Examinar…
          </button>
        </div>
        {pickError && (
          <div className="firstrun-error">
            <IconWarn />
            {pickError}
          </div>
        )}
      </div>
      <span className="firstrun-note">
        Normalmente: C:\Riot Games\Riot Client — se detecta sola si existe
      </span>
    </div>
  );
}

/* ── Editar perfil ── */

interface EditModalProps {
  profile: Profile;
  servers: Server[];
  onClose: () => void;
  onSubmit: (name: string, product: Product, serverId: string | null) => Promise<void>;
  onDelete: () => void;
  onError: (message: string) => void;
}

function EditModal({ profile, servers, onClose, onSubmit, onDelete, onError }: EditModalProps) {
  const [name, setName] = useState(profile.name);
  const [product, setProduct] = useState<Product>(profile.product);
  const [serverId, setServerId] = useState<string | null>(profile.server_id);
  const [bgId, setBgId] = useState(() => getProfileBackground(profile.id).id);
  const [saving, setSaving] = useState(false);
  const [hasCreds, setHasCreds] = useState(profile.has_credentials);
  const [credUser, setCredUser] = useState("");
  const [credPass, setCredPass] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim() || saving) return;
    if ((credUser.trim() !== "") !== (credPass !== "")) {
      onError("Para guardar credenciales rellena usuario y contraseña.");
      return;
    }
    setSaving(true);
    try {
      setProfileBackground(profile.id, bgId);
      if (credUser.trim() && credPass) {
        await api.setProfileCredentials(profile.id, credUser.trim(), credPass);
      }
      await onSubmit(name.trim(), product, serverId);
    } catch (e) {
      onError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function removeCredentials() {
    try {
      await api.deleteProfileCredentials(profile.id);
      setHasCreds(false);
      setCredUser("");
      setCredPass("");
    } catch (e) {
      onError(String(e));
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2 className="modal-title">Editar perfil</h2>
        <div className="field">
          <span className="field-label">Nombre del perfil</span>
          <input
            autoFocus
            className="text-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
          />
        </div>
        <div className="field">
          <span className="field-label">Juego a lanzar</span>
          <div className="segmented">
            {PRODUCT_OPTIONS.map(([value, label]) => (
              <button
                type="button"
                key={String(value)}
                className={`segment ${product === value ? "selected" : ""}`}
                onClick={() => setProduct(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="field-label">Servidor</span>
          <div className="segmented">
            {servers.map((server) => (
              <button
                type="button"
                key={server.id}
                className={`segment ${serverId === server.id ? "selected" : ""}`}
                onClick={() => setServerId(server.id)}
              >
                {server.name}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="field-label">Login automático (opcional)</span>
          {hasCreds && !credUser && !credPass ? (
            <div className="creds-saved">
              <span>
                Credenciales guardadas en el Administrador de credenciales de
                Windows. Se usarán solas si la sesión caduca.
              </span>
              <button type="button" className="btn btn-ghost btn-small" onClick={removeCredentials}>
                Eliminar
              </button>
            </div>
          ) : (
            <>
              <div className="creds-row">
                <input
                  className="text-input"
                  value={credUser}
                  onChange={(e) => setCredUser(e.target.value)}
                  placeholder="Usuario de Riot"
                  autoComplete="off"
                />
                <input
                  className="text-input"
                  type="password"
                  value={credPass}
                  onChange={(e) => setCredPass(e.target.value)}
                  placeholder="Contraseña"
                  autoComplete="new-password"
                />
              </div>
              <span className="field-hint">
                Se guardan cifradas en el Administrador de credenciales de Windows,
                nunca en ficheros de la app. Si la sesión guardada caduca, la app
                entrará sola con ellas{hasCreds ? " (sobrescribirá las actuales)" : ""}.
              </span>
            </>
          )}
        </div>
        <div className="field">
          <span className="field-label">Fondo de la tarjeta</span>
          <div className="bg-grid">
            {CARD_BACKGROUNDS.map((b) => (
              <button
                type="button"
                key={b.id}
                className={`bg-swatch ${b.id === bgId ? "selected" : ""}`}
                style={{ background: b.css }}
                onClick={() => setBgId(b.id)}
              />
            ))}
            <CustomColorSwatch
              current={bgId.startsWith("#") ? bgId : null}
              onPick={setBgId}
            />
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn btn-danger" onClick={onDelete}>
            Eliminar
          </button>
          <span className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={!name.trim() || saving}>
            {saving ? "Guardando…" : "Guardar"}
          </button>
        </div>
      </form>
    </div>
  );
}

/* ── Login asistido (sesión caducada / captcha) ── */

interface LoginAssistModalProps {
  profileName: string;
  hasCredentials: boolean;
  profileId: string | null;
  onClose: () => void;
  onError: (message: string) => void;
}

function LoginAssistModal({
  profileName,
  hasCredentials,
  profileId,
  onClose,
  onError,
}: LoginAssistModalProps) {
  const [creds, setCreds] = useState<{ user: string; pass: string } | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [copied, setCopied] = useState<"user" | "pass" | null>(null);

  async function reveal() {
    if (!profileId) return;
    setRevealing(true);
    try {
      const result = await api.revealProfileCredentials(profileId);
      if (result) setCreds({ user: result[0], pass: result[1] });
    } catch (e) {
      onError(String(e));
    } finally {
      setRevealing(false);
    }
  }

  async function copy(value: string, which: "user" | "pass") {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(which);
      window.setTimeout(() => setCopied(null), 1500);
    } catch (e) {
      onError(String(e));
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2 className="modal-title">Inicia sesión en «{profileName}»</h2>
        <p className="assist-text">
          La sesión guardada de esta cuenta caducó y Riot exige resolver un captcha,
          que solo puede completarse en el cliente. Introduce las credenciales en la
          ventana de Riot, marca <strong>«Mantener la sesión iniciada»</strong> y
          resuelve el captcha. A partir de ahí, los próximos cambios volverán a ser
          automáticos.
        </p>

        {hasCredentials && profileId && (
          <div className="assist-creds">
            {creds ? (
              <>
                <div className="assist-cred-row">
                  <span className="assist-cred-label">Usuario</span>
                  <code className="assist-cred-value">{creds.user}</code>
                  <button
                    className="btn btn-ghost btn-small"
                    onClick={() => copy(creds.user, "user")}
                  >
                    {copied === "user" ? "Copiado" : "Copiar"}
                  </button>
                </div>
                <div className="assist-cred-row">
                  <span className="assist-cred-label">Contraseña</span>
                  <code className="assist-cred-value">{"•".repeat(creds.pass.length)}</code>
                  <button
                    className="btn btn-ghost btn-small"
                    onClick={() => copy(creds.pass, "pass")}
                  >
                    {copied === "pass" ? "Copiado" : "Copiar"}
                  </button>
                </div>
              </>
            ) : (
              <button className="btn btn-ghost" disabled={revealing} onClick={reveal}>
                {revealing ? "Cargando…" : "Mostrar credenciales guardadas para copiar"}
              </button>
            )}
          </div>
        )}

        <div className="modal-actions">
          <span className="spacer" />
          <button className="btn btn-primary" onClick={onClose}>
            Entendido
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Añadir servidor ── */

interface ServerModalProps {
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
  onError: (message: string) => void;
}

function ServerModal({ onClose, onSubmit, onError }: ServerModalProps) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      await onSubmit(name.trim());
    } catch (e) {
      onError(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2 className="modal-title">Nuevo servidor</h2>
        <div className="field">
          <span className="field-label">Nombre del servidor</span>
          <input
            autoFocus
            className="text-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="p. ej. EUW, NA, KR…"
            maxLength={20}
          />
          <span className="field-hint">
            Los servidores funcionan como carpetas para organizar tus cuentas
          </span>
        </div>
        <div className="modal-actions">
          <span className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={!name.trim() || saving}>
            {saving ? "Guardando…" : "Crear"}
          </button>
        </div>
      </form>
    </div>
  );
}

/* ── Swatch de color personalizado (abre el selector nativo) ── */

interface CustomColorSwatchProps {
  current: string | null;
  onPick: (hex: string) => void;
}

function CustomColorSwatch({ current, onPick }: CustomColorSwatchProps) {
  return (
    <label
      className={`bg-swatch custom ${current ? "selected" : ""}`}
      title="Color personalizado"
      style={current ? { background: resolveBg(current).css } : undefined}
    >
      <input
        type="color"
        value={current ?? "#4a3a5d"}
        onChange={(e) => onPick(e.target.value)}
      />
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3 a9 9 0 1 0 0 18 c1.4 0 2 -1 1.4 -2.2 c-.5 -1 .2 -2.3 1.6 -2.3 H17.5 A4.5 4.5 0 0 0 21 12 A9 9 0 0 0 12 3 Z" />
        <circle cx="8" cy="10.5" r="0.8" />
        <circle cx="12" cy="8" r="0.8" />
        <circle cx="16" cy="10.5" r="0.8" />
      </svg>
    </label>
  );
}

/* ── Chip de servidor en modo edición (renombrar inline + borrar) ── */

interface ServerChipEditorProps {
  server: Server;
  canDelete: boolean;
  onRename: (name: string) => void;
  onDelete: () => void;
}

function ServerChipEditor({ server, canDelete, onRename, onDelete }: ServerChipEditorProps) {
  const [name, setName] = useState(server.name);

  function commit() {
    const trimmed = name.trim();
    if (!trimmed) {
      setName(server.name);
      return;
    }
    if (trimmed !== server.name) onRename(trimmed);
  }

  return (
    <div className="server-chip editing">
      <input
        className="server-chip-input"
        value={name}
        maxLength={20}
        style={{ width: `${Math.max(name.length, 3)}ch` }}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") setName(server.name);
        }}
      />
      <button
        className="server-chip-del"
        title={canDelete ? "Eliminar servidor" : "No puedes borrar el último servidor"}
        disabled={!canDelete}
        onClick={onDelete}
      >
        <IconClose size={11} />
      </button>
    </div>
  );
}
