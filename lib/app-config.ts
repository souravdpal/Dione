import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { APP_SECRET_KEYS, BUILTIN_IMAGE_PROVIDERS, type AppSecretKey, type BuiltinImageProvider } from "@/interface/settings";

/**
 * Instance-wide settings that used to come from `.env`. The file is created on first use,
 * holds secrets, and is edited only through Settings by the admin (see lib/app-admin.ts).
 * This module must stay free of Prisma: proxy.ts reaches it through lib/auth/jwt.ts.
 */
export interface AppConfig {
  authSecret: string;
  adminUserId: number | null;
  hostPcAccess: boolean;
  stockfishPath: string;
  bingKey: string;
  bingEndpoint: string;
  googleKey: string;
  googleCx: string;
  unsplashKey: string;
  pexelsKey: string;
  clipEndpoint: string;
  clipKey: string;
  disabledProviders: BuiltinImageProvider[];
}

let configPath = path.join(process.cwd(), "data", "config.json");
let cache: { mtimeMs: number; config: AppConfig } | null = null;

export function appConfigPath(): string {
  return configPath;
}

/** Points the store at another file; for tests. */
export function setAppConfigFileForTests(file: string) {
  configPath = file;
  cache = null;
}

const text = (value: unknown, max = 4096) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function normalize(raw: Record<string, unknown>): AppConfig {
  const admin = Number(raw.adminUserId);
  const disabled = Array.isArray(raw.disabledProviders) ? raw.disabledProviders : [];
  const config: AppConfig = {
    authSecret: text(raw.authSecret, 512),
    adminUserId: Number.isSafeInteger(admin) && admin > 0 ? admin : null,
    hostPcAccess: raw.hostPcAccess === true,
    stockfishPath: text(raw.stockfishPath, 1024),
    bingKey: "",
    bingEndpoint: text(raw.bingEndpoint, 1024),
    googleKey: "",
    googleCx: text(raw.googleCx, 256),
    unsplashKey: "",
    pexelsKey: "",
    clipEndpoint: text(raw.clipEndpoint, 1024),
    clipKey: "",
    disabledProviders: BUILTIN_IMAGE_PROVIDERS.filter((id) => disabled.includes(id)),
  };
  for (const key of APP_SECRET_KEYS) config[key] = text(raw[key], 1024);
  return config;
}

/** One-time import so an existing install keeps its sign-ins and keys when `.env` goes away. */
function fromLegacyEnvironment(): AppConfig {
  const env = process.env;
  const legacySecret = env.JWT_SECRET?.trim() || env.AUTH_SECRET?.trim() || "";
  const owner = Number(env.HINA_PC_OWNER_USER_ID?.trim());
  const ownerSet = Number.isSafeInteger(owner) && owner > 0;
  const disableFlags: Record<BuiltinImageProvider, string | undefined> = {
    ddgs: env.HINA_DISABLE_DDGS,
    "bing-direct": env.HINA_DISABLE_BING_DIRECT,
    wikimedia: env.HINA_DISABLE_WIKIMEDIA,
    openverse: env.HINA_DISABLE_OPENVERSE,
    alphacoders: env.HINA_DISABLE_ALPHACODERS,
  };
  return normalize({
    authSecret: legacySecret.length >= 32 && legacySecret !== "hina-local-dev-jwt-secret-change-in-env" ? legacySecret : crypto.randomBytes(32).toString("hex"),
    adminUserId: ownerSet ? owner : null,
    hostPcAccess: ownerSet,
    stockfishPath: env.STOCKFISH_PATH,
    bingKey: env.BING_IMAGE_SEARCH_API_KEY,
    bingEndpoint: env.BING_IMAGE_SEARCH_ENDPOINT,
    googleKey: env.GOOGLE_CSE_API_KEY,
    googleCx: env.GOOGLE_CSE_CX,
    unsplashKey: env.UNSPLASH_ACCESS_KEY,
    pexelsKey: env.PEXELS_API_KEY,
    clipEndpoint: env.HINA_CLIP_ENDPOINT,
    clipKey: env.HINA_CLIP_API_KEY,
    disabledProviders: BUILTIN_IMAGE_PROVIDERS.filter((id) => disableFlags[id] === "1"),
  });
}

function writeConfig(config: AppConfig, exclusive = false) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const body = JSON.stringify(config, null, 2) + "\n";
  if (exclusive) {
    fs.writeFileSync(configPath, body, { mode: 0o600, flag: "wx" });
    return;
  }
  const temp = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, body, { mode: 0o600 });
  fs.renameSync(temp, configPath);
}

export function readAppConfig(): AppConfig {
  let stat: fs.Stats | null = null;
  try {
    stat = fs.statSync(configPath);
  } catch {
    try {
      writeConfig(fromLegacyEnvironment(), true);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    stat = fs.statSync(configPath);
  }
  if (cache && cache.mtimeMs === stat.mtimeMs) return cache.config;
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(fs.readFileSync(configPath, "utf-8")) as Record<string, unknown>;
  } catch {}
  let config = normalize(raw);
  if (!config.authSecret) {
    config = { ...config, authSecret: crypto.randomBytes(32).toString("hex") };
    writeConfig(config);
    stat = fs.statSync(configPath);
  }
  cache = { mtimeMs: stat.mtimeMs, config };
  return config;
}

export function updateAppConfig(change: (current: AppConfig) => AppConfig): AppConfig {
  const next = normalize({ ...change(readAppConfig()) });
  writeConfig(next);
  cache = null;
  return readAppConfig();
}

export function appSecretStatus(config: AppConfig): Record<AppSecretKey, boolean> {
  return Object.fromEntries(APP_SECRET_KEYS.map((key) => [key, Boolean(config[key])])) as Record<AppSecretKey, boolean>;
}

/** Passed to the chess skill and engine worker, which fall back to finding stockfish on PATH. */
export function stockfishEnv(): Record<string, string> {
  const configured = readAppConfig().stockfishPath;
  return configured ? { STOCKFISH_PATH: configured } : {};
}
