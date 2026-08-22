import { invoke } from "@tauri-apps/api/core";
import type { Product, Profile, Settings } from "./types";

export const getSettings = () => invoke<Settings>("get_settings");

export const setRiotClientDir = (dir: string) =>
  invoke<Settings>("set_riot_client_dir", { dir });

export const listProfiles = () => invoke<Profile[]>("list_profiles");

export const addProfile = (name: string, product: Product, serverId?: string) =>
  invoke<Profile>("add_profile", { name, product, serverId: serverId ?? null });

export const addServer = (name: string) =>
  invoke<Settings>("add_server", { name });

export const renameServer = (id: string, name: string) =>
  invoke<Settings>("rename_server", { id, name });

export const deleteServer = (id: string) =>
  invoke<Settings>("delete_server", { id });

export const reorderServers = (ids: string[]) =>
  invoke<Settings>("reorder_servers", { ids });

export const reorderProfiles = (ids: string[]) =>
  invoke<Profile[]>("reorder_profiles", { ids });

export const setProfileServer = (id: string, serverId: string) =>
  invoke<void>("set_profile_server", { id, serverId });

export const setProfileCredentials = (id: string, username: string, password: string) =>
  invoke<void>("set_profile_credentials", { id, username, password });

export const deleteProfileCredentials = (id: string) =>
  invoke<void>("delete_profile_credentials", { id });

export const revealProfileCredentials = (id: string) =>
  invoke<[string, string] | null>("reveal_profile_credentials", { id });

// `product` distinguishes "not provided" (key omitted) from "clear" (null),
// matching the backend's Option<Option<String>>.
export const updateProfile = (id: string, name?: string, product?: Product) => {
  const args: Record<string, unknown> = { id };
  if (name !== undefined) args.name = name;
  if (product !== undefined) args.product = product;
  return invoke<Profile>("update_profile", args);
};

export const deleteProfile = (id: string) =>
  invoke<void>("delete_profile", { id });

export const isRiotRunning = () => invoke<boolean>("is_riot_running");

// Both return non-fatal warnings to show in the UI.
export const switchProfile = (id: string) =>
  invoke<string[]>("switch_profile", { id });

export const stopClient = () => invoke<string[]>("stop_client");
