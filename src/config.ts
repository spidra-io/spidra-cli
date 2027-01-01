import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

/** The API host. SPIDRA_API_URL points the CLI at another server (a local backend, a test double). */
export function apiBaseUrl(): string {
  const raw = process.env.SPIDRA_API_URL?.trim() || "https://api.spidra.io";
  return raw.replace(/\/+$/, "").replace(/\/api$/, "");
}

/**
 * Where the CLI keeps its files: SPIDRA_CONFIG_DIR if set, else the platform's config folder
 * ($XDG_CONFIG_HOME/spidra or ~/.config/spidra; %APPDATA%\spidra on Windows).
 */
export function configDir(): string {
  if (process.env.SPIDRA_CONFIG_DIR) return process.env.SPIDRA_CONFIG_DIR;
  if (process.platform === "win32" && process.env.APPDATA) return join(process.env.APPDATA, "spidra");
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "spidra");
}

export const credentialsPath = () => join(configDir(), "credentials.json");
export const pendingLoginPath = () => join(configDir(), "pending-login.json");

export interface StoredCredentials {
  apiKey: string;
  /** "login": a key made by `spidra login`, revoked on logout. "key": a key the user pasted, left alone on logout. */
  source: "login" | "key";
  savedAt: string;
}

export interface PendingLogin {
  deviceCode: string;
  userCode: string;
  interval: number;
  expiresAt: string;
  apiUrl: string;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (err: any) {
    if (err?.code === "ENOENT") return null;
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

/**
 * Writes a secret file so no other user can read it at any point: the folder is 0700, the file is written under a
 * temporary name with mode 0600 and renamed into place, so a crash never leaves a half-written file behind.
 */
async function writeSecretJson(file: string, value: unknown): Promise<void> {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(dir, 0o700);
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await rename(temp, file);
  } catch (err) {
    await rm(temp, { force: true });
    throw err;
  }
}

export async function readCredentials(): Promise<StoredCredentials | null> {
  const value = await readJson<StoredCredentials>(credentialsPath());
  return value && typeof value.apiKey === "string" && value.apiKey ? value : null;
}

export const saveCredentials = (creds: StoredCredentials) => writeSecretJson(credentialsPath(), creds);
export const deleteCredentials = () => rm(credentialsPath(), { force: true });

export async function readPendingLogin(): Promise<PendingLogin | null> {
  const value = await readJson<PendingLogin>(pendingLoginPath());
  return value && typeof value.deviceCode === "string" ? value : null;
}

export const savePendingLogin = (pending: PendingLogin) => writeSecretJson(pendingLoginPath(), pending);
export const deletePendingLogin = () => rm(pendingLoginPath(), { force: true });

export type KeySource = { apiKey: string; from: "env" } | { apiKey: string; from: "file"; stored: StoredCredentials };

/** The key to use: SPIDRA_API_KEY wins over the saved one, so CI and one-off runs never touch the file. */
export async function resolveApiKey(): Promise<KeySource | null> {
  const fromEnv = process.env.SPIDRA_API_KEY?.trim();
  if (fromEnv) return { apiKey: fromEnv, from: "env" };
  const stored = await readCredentials();
  return stored ? { apiKey: stored.apiKey, from: "file", stored } : null;
}

/** "spd_live_abcd…wxyz": enough to tell keys apart, never enough to use one. */
export function maskKey(key: string): string {
  if (key.length <= 12) return "****";
  return `${key.slice(0, 8)}…${key.slice(-4)}`;
}
