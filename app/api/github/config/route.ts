import { NextResponse } from "next/server";
import fs from "node:fs";
import { getSessionUser } from "@/lib/auth/session";
import { canManageHostGithub as canWriteHostConfig, GITHUB_IDENTITY_PATH as CFG_PATH, readGithubIdentity as readCfg, type GithubIdentity as GithubCfg } from "@/lib/github-identity";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const c = readCfg();
  const canEdit = canWriteHostConfig(user.id);
  // Other accounts on a shared instance never see the host owner's personal identity.
  return NextResponse.json({
    ok: true,
    botName: canEdit ? c.botName || "Dione" : "Dione",
    username: canEdit ? c.username || "" : "",
    email: canEdit ? c.email || "" : "",
    coAuthor: canEdit ? c.coAuthor || "" : "",
    hasToken: Boolean(c.token && c.token.trim().length > 8),
    canEdit,
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  if (!canWriteHostConfig(user.id)) {
    return NextResponse.json({ ok: false, error: "Only the host owner can change the GitHub identity." }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as Partial<GithubCfg>;
  const prev = readCfg();
  const next: GithubCfg = {
    botName: String(body.botName ?? prev.botName ?? "Dione").trim().slice(0, 60) || "Dione",
    username: String(body.username ?? prev.username ?? "").trim().slice(0, 60),
    email: String(body.email ?? prev.email ?? "").trim().slice(0, 120),
    coAuthor: String(body.coAuthor ?? prev.coAuthor ?? "").trim().slice(0, 160),
    token:
      typeof body.token === "string" && body.token.trim()
        ? body.token.trim()
        : prev.token || "",
  };
  fs.writeFileSync(CFG_PATH, JSON.stringify(next, null, 2), { mode: 0o600 });
  try { fs.chmodSync(CFG_PATH, 0o600); } catch {}
  return NextResponse.json({ ok: true, hasToken: Boolean(next.token) });
}
