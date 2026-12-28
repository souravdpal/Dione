import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { APP_SECRET_KEYS, BUILTIN_IMAGE_PROVIDERS, type AppSettingsUpdate, type AppSettingsView } from "@/interface/settings";
import { instanceAdminId } from "@/lib/app-admin";
import { appSecretStatus, readAppConfig, updateAppConfig, type AppConfig } from "@/lib/app-config";
import { getSessionUser } from "@/lib/auth/session";
import { prisma } from "@/lib/db";

function findStockfish(): string {
  const dirs = [...(process.env.PATH ?? "").split(path.delimiter), "/usr/local/bin", "/usr/bin", "/usr/games"];
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = path.join(dir, "stockfish");
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return "";
}

async function view(userId: number): Promise<AppSettingsView> {
  const adminId = await instanceAdminId();
  const config = readAppConfig();
  const isAdmin = adminId === userId;
  const admin = adminId ? await prisma.user.findUnique({ where: { id: adminId }, select: { email: true } }) : null;
  if (!isAdmin) {
    return {
      ok: true, isAdmin, adminEmail: admin?.email, hostPcAccess: false, stockfishPath: "", stockfishDetected: "",
      bingEndpoint: "", googleCx: "", clipEndpoint: "", disabledProviders: [],
      secrets: Object.fromEntries(APP_SECRET_KEYS.map((key) => [key, false])) as AppSettingsView["secrets"],
    };
  }
  return {
    ok: true,
    isAdmin,
    adminEmail: admin?.email,
    hostPcAccess: config.hostPcAccess,
    stockfishPath: config.stockfishPath,
    stockfishDetected: findStockfish(),
    bingEndpoint: config.bingEndpoint,
    googleCx: config.googleCx,
    clipEndpoint: config.clipEndpoint,
    disabledProviders: config.disabledProviders,
    secrets: appSecretStatus(config),
  };
}

function validUrl(value: string): boolean {
  if (!value) return true;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await view(user.id), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  if ((await instanceAdminId()) !== user.id) {
    return NextResponse.json({ ok: false, error: "Only the admin account can change these settings." }, { status: 403 });
  }
  const body = (await request.json().catch(() => null)) as AppSettingsUpdate | null;
  if (!body || typeof body !== "object") return NextResponse.json({ ok: false, error: "Invalid JSON request body" }, { status: 400 });

  const stockfishPath = typeof body.stockfishPath === "string" ? body.stockfishPath.trim() : undefined;
  if (stockfishPath) {
    let executable = false;
    try {
      fs.accessSync(stockfishPath, fs.constants.X_OK);
      executable = path.isAbsolute(stockfishPath) && fs.statSync(stockfishPath).isFile();
    } catch {}
    if (!executable) return NextResponse.json({ ok: false, error: `${stockfishPath} is not an executable file. Use an absolute path such as /usr/bin/stockfish, or leave it blank to search PATH.` }, { status: 400 });
  }
  for (const key of ["bingEndpoint", "clipEndpoint"] as const) {
    const value = body[key];
    if (typeof value === "string" && !validUrl(value.trim())) {
      return NextResponse.json({ ok: false, error: `${key === "bingEndpoint" ? "Bing endpoint" : "CLIP endpoint"} must be an http(s) URL.` }, { status: 400 });
    }
  }

  updateAppConfig((current) => {
    const next: AppConfig = { ...current };
    if (typeof body.hostPcAccess === "boolean") next.hostPcAccess = body.hostPcAccess;
    if (stockfishPath !== undefined) next.stockfishPath = stockfishPath;
    if (typeof body.bingEndpoint === "string") next.bingEndpoint = body.bingEndpoint.trim();
    if (typeof body.googleCx === "string") next.googleCx = body.googleCx.trim();
    if (typeof body.clipEndpoint === "string") next.clipEndpoint = body.clipEndpoint.trim();
    if (Array.isArray(body.disabledProviders)) next.disabledProviders = BUILTIN_IMAGE_PROVIDERS.filter((id) => body.disabledProviders!.includes(id));
    for (const key of APP_SECRET_KEYS) {
      const value = body[key];
      if (value === null) next[key] = "";
      else if (typeof value === "string" && value.trim()) next[key] = value.trim();
    }
    return next;
  });
  return NextResponse.json(await view(user.id));
}
