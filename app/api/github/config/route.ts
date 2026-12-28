import { NextResponse } from "next/server";
import fs from "node:fs";
import { getSessionUser } from "@/lib/auth/session";
import { canManageHostGithub as canWriteHostConfig, GITHUB_IDENTITY_PATH as CFG_PATH, readGithubIdentity as readCfg, type GithubIdentity as GithubCfg } from "@/lib/github-identity";

type SecretField = "token" | "appPrivateKey";
type ConfigBody = Partial<Omit<GithubCfg, SecretField>> & Partial<Record<SecretField, string | null>>;

/** A string replaces the stored value, null removes it, anything else keeps it. */
function secret(next: unknown, previous: string | undefined, max: number): string | undefined {
  if (next === null) return undefined;
  if (typeof next === "string" && next.trim()) return next.trim().slice(0, max);
  return previous;
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const c = readCfg();
  const canEdit = await canWriteHostConfig(user.id);
  // Other accounts on a shared instance never see the admin's personal identity.
  return NextResponse.json({
    ok: true,
    botName: canEdit ? c.botName || "Dione" : "Dione",
    username: canEdit ? c.username || "" : "",
    email: canEdit ? c.email || "" : "",
    coAuthor: canEdit ? c.coAuthor || "" : "",
    appId: canEdit ? c.appId || "" : "",
    hasToken: Boolean(c.token && c.token.trim().length > 8),
    hasAppKey: Boolean(c.appPrivateKey),
    canEdit,
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  if (!(await canWriteHostConfig(user.id))) {
    return NextResponse.json({ ok: false, error: "Only the admin account can change the GitHub identity." }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as ConfigBody;
  const prev = readCfg();
  const appPrivateKey = secret(body.appPrivateKey, prev.appPrivateKey, 16_000);
  if (appPrivateKey && appPrivateKey !== prev.appPrivateKey && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(appPrivateKey)) {
    return NextResponse.json({ ok: false, error: "The GitHub App private key must be the PEM file's contents, starting with -----BEGIN RSA PRIVATE KEY-----." }, { status: 400 });
  }
  const appId = String(body.appId ?? prev.appId ?? "").trim().slice(0, 20);
  if (appId && !/^\d+$/.test(appId)) return NextResponse.json({ ok: false, error: "The GitHub App ID is a number." }, { status: 400 });
  const token = secret(body.token, prev.token, 400);
  const next: GithubCfg = {
    botName: String(body.botName ?? prev.botName ?? "Dione").trim().slice(0, 60) || "Dione",
    username: String(body.username ?? prev.username ?? "").trim().slice(0, 60),
    email: String(body.email ?? prev.email ?? "").trim().slice(0, 120),
    coAuthor: String(body.coAuthor ?? prev.coAuthor ?? "").trim().slice(0, 160),
    ...(token ? { token } : {}),
    ...(appId ? { appId } : {}),
    ...(appPrivateKey ? { appPrivateKey } : {}),
  };
  fs.writeFileSync(CFG_PATH, JSON.stringify(next, null, 2), { mode: 0o600 });
  try { fs.chmodSync(CFG_PATH, 0o600); } catch {}
  return NextResponse.json({ ok: true, hasToken: Boolean(next.token), hasAppKey: Boolean(next.appPrivateKey), appId: next.appId ?? "" });
}
