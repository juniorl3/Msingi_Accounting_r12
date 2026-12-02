// The provider API key. It is saved into the operating system's protected store by the Rust side and can never be read back here:
// this file can only save it, clear it and ask whether one exists.
import { invoke } from "@tauri-apps/api/core";
import type { ProviderId } from "./fiscalCore.ts";

const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
export async function keyIsSaved(provider: ProviderId): Promise<boolean> { if (provider === "none") return false; try { return await invoke<boolean>("fiscal_key_status", { provider }); } catch { return false; } }
export async function saveKey(provider: ProviderId, key: string): Promise<void> { try { await invoke("fiscal_key_save", { provider, key }); } catch (e) { throw new Error(msgOf(e)); } }
export async function clearKey(provider: ProviderId): Promise<void> { try { await invoke("fiscal_key_clear", { provider }); } catch (e) { throw new Error(msgOf(e)); } }
