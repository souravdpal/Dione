"use client";
import { useEffect, useState } from "react";
import { Check, ExternalLink, KeyRound, Lock, Save } from "lucide-react";
import { HinaLogo } from "../brand/HinaLogo";

type GithubIdentity = { botName: string; username: string; email: string; coAuthor: string; appId: string };

const EMPTY_IDENTITY: GithubIdentity = { botName: "Dione", username: "", email: "", coAuthor: "", appId: "" };

export function GithubSettingsPanel() {
  const [identity, setIdentity] = useState<GithubIdentity>(EMPTY_IDENTITY);
  const [hasToken, setHasToken] = useState(false);
  const [hasAppKey, setHasAppKey] = useState(false);
  const [token, setToken] = useState<string | null>("");
  const [appKey, setAppKey] = useState<string | null>("");
  const [canEdit, setCanEdit] = useState(true);
  const [status, setStatus] = useState<{ tone: "ok" | "error" | "busy"; text: string } | null>(null);

  useEffect(() => {
    fetch("/api/github/config", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: Partial<GithubIdentity> & { hasToken?: boolean; hasAppKey?: boolean; canEdit?: boolean }) => {
        setIdentity({
          botName: typeof d.botName === "string" && d.botName ? d.botName : "Dione",
          username: typeof d.username === "string" ? d.username : "",
          email: typeof d.email === "string" ? d.email : "",
          coAuthor: typeof d.coAuthor === "string" ? d.coAuthor : "",
          appId: typeof d.appId === "string" ? d.appId : "",
        });
        setHasToken(d.hasToken === true);
        setHasAppKey(d.hasAppKey === true);
        setCanEdit(d.canEdit !== false);
      })
      .catch(() => {});
  }, []);

  const update = (key: keyof GithubIdentity, value: string) => {
    setIdentity((prev) => ({ ...prev, [key]: value }));
    setStatus(null);
  };

  const save = async () => {
    setStatus({ tone: "busy", text: "Saving…" });
    try {
      const r = await fetch("/api/github/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          botName: identity.botName.trim() || "Dione",
          username: identity.username.trim(),
          email: identity.email.trim(),
          coAuthor: identity.coAuthor.trim(),
          appId: identity.appId.trim(),
          ...(token !== "" ? { token } : {}),
          ...(appKey !== "" ? { appPrivateKey: appKey } : {}),
        }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; hasToken?: boolean; hasAppKey?: boolean };
      if (!r.ok || !d.ok) throw new Error(d.error || "Save failed");
      if (typeof d.hasToken === "boolean") setHasToken(d.hasToken);
      if (typeof d.hasAppKey === "boolean") setHasAppKey(d.hasAppKey);
      setToken("");
      setAppKey("");
      setStatus({ tone: "ok", text: "Bot identity saved" });
      setTimeout(() => setStatus((s) => (s?.tone === "ok" ? null : s)), 2500);
    } catch (error) {
      setStatus({ tone: "error", text: error instanceof Error ? error.message : "Save failed" });
    }
  };

  const cls =
    "w-full rounded-xl border border-white/10 bg-[#0b0b12] px-3 py-2 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-violet-400/60 disabled:opacity-50";
  const labelCls = "mb-1 block text-[11px] font-medium text-zinc-400";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <HinaLogo size={30} />
          <div>
            <h2 className="text-sm font-semibold text-white">GitHub Identity</h2>
            <p className="text-[11px] text-zinc-400">Name and trailer Dione uses for branches, commits, and pull requests.</p>
          </div>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${hasToken ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200" : "border-white/10 bg-white/5 text-zinc-400"}`}>
          {hasToken ? <Lock className="h-3 w-3" /> : <KeyRound className="h-3 w-3" />}
          {hasToken ? "Token stored on host" : hasAppKey ? "Uses GitHub App credentials" : "Not connected"}
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-3.5 text-xs text-zinc-300">
        <span>Install the DioneSystem GitHub App on the repositories Dione may access.</span>
        <a
          href="https://github.com/apps/dionesystem"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-white/10"
        >
          Manage repos <ExternalLink className="h-3 w-3" />
        </a>
      </div>

      {!canEdit && (
        <p className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100">
          Only the admin account can change this machine-wide identity.
        </p>
      )}

      <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className={labelCls} htmlFor="gh-bot-name">Bot display name</label>
            <input id="gh-bot-name" className={cls} disabled={!canEdit} value={identity.botName} onChange={(e) => update("botName", e.target.value)} placeholder="Dione" />
          </div>
          <div>
            <label className={labelCls} htmlFor="gh-username">Git username</label>
            <input id="gh-username" className={cls} disabled={!canEdit} value={identity.username} onChange={(e) => update("username", e.target.value)} placeholder="username" autoComplete="off" />
          </div>
          <div>
            <label className={labelCls} htmlFor="gh-email">Git email</label>
            <input id="gh-email" className={cls} disabled={!canEdit} value={identity.email} onChange={(e) => update("email", e.target.value)} placeholder="you@example.com" autoComplete="off" />
          </div>
        </div>
        <div>
          <label className={labelCls} htmlFor="gh-coauthor">Co-authored-by trailer (optional)</label>
          <input
            id="gh-coauthor"
            className={cls}
            disabled={!canEdit}
            value={identity.coAuthor}
            onChange={(e) => update("coAuthor", e.target.value)}
            placeholder="Your Name <you@example.com>"
          />
          <p className="mt-1.5 text-[10px] text-zinc-500">
            Credits you on every commit Dione makes. Use your noreply address from GitHub → Settings → Emails.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className={labelCls} htmlFor="gh-token">Account token</label>
            <input
              id="gh-token"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              className={`${cls} font-mono`}
              disabled={!canEdit}
              value={token ?? ""}
              onChange={(e) => { setToken(e.target.value); setStatus(null); }}
              placeholder={token === null ? "Will be removed on save" : hasToken ? "Saved · type to replace" : "github_pat_… or ghp_…"}
            />
            <p className="mt-1.5 text-[10px] text-zinc-500">
              A personal access token for the account Dione commits as. Needed for forks; preferred over the App because commits are not labelled [bot].
              {hasToken && canEdit && (
                <button type="button" onClick={() => { setToken(token === null ? "" : null); setStatus(null); }} className="ml-1.5 underline-offset-2 hover:text-rose-300 hover:underline">
                  {token === null ? "Keep saved token" : "Remove saved token"}
                </button>
              )}
            </p>
          </div>
          <div>
            <label className={labelCls} htmlFor="gh-app-id">GitHub App ID (optional)</label>
            <input id="gh-app-id" inputMode="numeric" className={`${cls} font-mono`} disabled={!canEdit} value={identity.appId} onChange={(e) => update("appId", e.target.value)} placeholder="123456" autoComplete="off" />
          </div>
          <div>
            <label className={labelCls} htmlFor="gh-app-key">GitHub App private key</label>
            <textarea
              id="gh-app-key"
              rows={2}
              spellCheck={false}
              className={`${cls} font-mono`}
              disabled={!canEdit}
              value={appKey ?? ""}
              onChange={(e) => { setAppKey(e.target.value); setStatus(null); }}
              placeholder={appKey === null ? "Will be removed on save" : hasAppKey ? "Saved · paste to replace" : "-----BEGIN RSA PRIVATE KEY-----"}
            />
            {hasAppKey && canEdit && (
              <button type="button" onClick={() => { setAppKey(appKey === null ? "" : null); setStatus(null); }} className="mt-1 text-[10px] text-zinc-500 underline-offset-2 hover:text-rose-300 hover:underline">
                {appKey === null ? "Keep saved key" : "Remove saved key"}
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between pt-1">
          <span aria-live="polite" className={`text-[11px] ${status?.tone === "error" ? "text-rose-300" : status?.tone === "ok" ? "text-emerald-300" : "text-zinc-400"}`}>
            {status?.tone === "ok" && <Check className="mr-1 inline h-3 w-3" />}
            {status?.text}
          </span>
          <button
            type="submit"
            disabled={!canEdit || status?.tone === "busy"}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-black transition hover:bg-zinc-200 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" /> Save identity
          </button>
        </div>
      </form>
    </div>
  );
}
