"use client";
import { useEffect, useState } from "react";
import { Check, Eye, EyeOff, Monitor, Save, ShieldAlert } from "lucide-react";
import { BUILTIN_IMAGE_PROVIDERS, type AppSecretKey, type AppSettingsUpdate, type AppSettingsView, type BuiltinImageProvider } from "@/interface/settings";

const PROVIDER_LABELS: Record<BuiltinImageProvider, string> = {
  ddgs: "DuckDuckGo",
  "bing-direct": "Bing (no key)",
  wikimedia: "Wikimedia Commons",
  openverse: "Openverse",
  alphacoders: "Alpha Coders",
};

const inputCls =
  "w-full rounded-xl border border-white/10 bg-[#0b0b12] px-3 py-2 text-xs text-white placeholder:text-zinc-500 outline-none transition focus:border-violet-400/60 disabled:opacity-50";
const labelCls = "mb-1 block text-[11px] font-medium text-zinc-400";
const hintCls = "mt-1 text-[10.5px] leading-relaxed text-zinc-500";

type Draft = Pick<AppSettingsView, "hostPcAccess" | "stockfishPath" | "bingEndpoint" | "googleCx" | "clipEndpoint" | "disabledProviders">;
type Status = { tone: "ok" | "error" | "busy"; text: string } | null;

function SecretField({ id, label, saved, value, onChange }: { id: AppSecretKey; label: string; saved: boolean; value: string | null | undefined; onChange: (value: string | null | undefined) => void }) {
  const [visible, setVisible] = useState(false);
  const removing = value === null;
  return (
    <div>
      <label className={labelCls} htmlFor={`app-${id}`}>{label}</label>
      <div className="relative">
        <input
          id={`app-${id}`}
          type={visible ? "text" : "password"}
          autoComplete="new-password"
          spellCheck={false}
          className={`${inputCls} pr-9 font-mono`}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value || undefined)}
          placeholder={removing ? "Will be removed on save" : saved ? "Saved · type to replace" : "Not set"}
        />
        <button type="button" onClick={() => setVisible((v) => !v)} aria-label={visible ? "Hide value" : "Show value"} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white">
          {visible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        </button>
      </div>
      {saved && (
        <button type="button" onClick={() => onChange(removing ? undefined : null)} className="mt-1 text-[10.5px] text-zinc-500 underline-offset-2 hover:text-rose-300 hover:underline">
          {removing ? "Keep saved key" : "Remove saved key"}
        </button>
      )}
    </div>
  );
}

export function AppSettingsPanel({ onSaved }: { onSaved?: (message: string) => void }) {
  const [data, setData] = useState<AppSettingsView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [secrets, setSecrets] = useState<Partial<Record<AppSecretKey, string | null>>>({});
  const [status, setStatus] = useState<Status>(null);

  const load = (view: AppSettingsView) => {
    setData(view);
    setDraft({
      hostPcAccess: view.hostPcAccess,
      stockfishPath: view.stockfishPath,
      bingEndpoint: view.bingEndpoint,
      googleCx: view.googleCx,
      clipEndpoint: view.clipEndpoint,
      disabledProviders: view.disabledProviders,
    });
    setSecrets({});
  };

  useEffect(() => {
    fetch("/api/settings/app", { cache: "no-store" })
      .then((r) => r.json() as Promise<AppSettingsView>)
      .then((view) => {
        if (!view.ok) throw new Error(view.error || "Could not load app settings.");
        load(view);
      })
      .catch((error: unknown) => setStatus({ tone: "error", text: error instanceof Error ? error.message : "Could not load app settings." }));
  }, []);

  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
    setStatus(null);
  };
  const setSecret = (key: AppSecretKey, value: string | null | undefined) => {
    setSecrets((prev) => {
      const next = { ...prev };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
    setStatus(null);
  };

  const setHostAccess = async (enabled: boolean) => {
    update("hostPcAccess", enabled);
    setStatus({ tone: "busy", text: enabled ? "Turning on computer access…" : "Turning off computer access…" });
    try {
      const body: AppSettingsUpdate = { hostPcAccess: enabled };
      const r = await fetch("/api/settings/app", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const view = (await r.json().catch(() => ({}))) as AppSettingsView;
      if (!r.ok || !view.ok) throw new Error(view.error || "Could not change computer access.");
      setData(view);
      setDraft((prev) => (prev ? { ...prev, hostPcAccess: view.hostPcAccess } : prev));
      const text = view.hostPcAccess ? "Computer access is on" : "Computer access is off";
      setStatus({ tone: "ok", text });
      onSaved?.(text);
      setTimeout(() => setStatus((s) => (s?.tone === "ok" ? null : s)), 2500);
    } catch (error) {
      update("hostPcAccess", !enabled);
      setStatus({ tone: "error", text: error instanceof Error ? error.message : "Could not change computer access." });
    }
  };

  const save = async () => {
    if (!draft) return;
    setStatus({ tone: "busy", text: "Saving…" });
    try {
      const body: AppSettingsUpdate = { ...draft, ...secrets };
      const r = await fetch("/api/settings/app", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const view = (await r.json().catch(() => ({}))) as AppSettingsView;
      if (!r.ok || !view.ok) throw new Error(view.error || "Save failed");
      load(view);
      setStatus({ tone: "ok", text: "Saved" });
      onSaved?.("App settings saved");
      setTimeout(() => setStatus((s) => (s?.tone === "ok" ? null : s)), 2500);
    } catch (error) {
      setStatus({ tone: "error", text: error instanceof Error ? error.message : "Save failed" });
    }
  };

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="flex items-start gap-2.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/5 text-zinc-200"><Monitor className="h-4 w-4" /></span>
        <div>
          <h2 className="text-sm font-semibold text-white">This Computer &amp; Admin</h2>
          <p className="text-[11px] text-zinc-400">Settings for this whole Dione install. Stored on this server, never in the browser.</p>
        </div>
      </div>
      {data && (
        <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${data.isAdmin ? "border-violet-400/35 bg-violet-500/15 text-violet-200" : "border-white/10 bg-white/5 text-zinc-400"}`}>
          {data.isAdmin ? "You are the admin" : "Admin only"}
        </span>
      )}
    </div>
  );

  if (!data || !draft) {
    return (
      <div className="space-y-4">
        {header}
        <p className={`text-[11px] ${status?.tone === "error" ? "text-rose-300" : "text-zinc-500"}`}>{status?.text ?? "Loading…"}</p>
      </div>
    );
  }

  if (!data.isAdmin) {
    return (
      <div className="space-y-4">
        {header}
        <p className="flex items-start gap-2 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Only the admin account{data.adminEmail ? ` (${data.adminEmail})` : ""} can change these. The admin is the first account created on this Dione.
        </p>
      </div>
    );
  }

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {header}

      <label className="relative flex cursor-pointer items-start gap-3 rounded-xl border border-white/10 bg-black/20 px-3 py-2.5">
        <input type="checkbox" checked={draft.hostPcAccess} disabled={status?.tone === "busy"} onChange={(e) => void setHostAccess(e.target.checked)} className="peer sr-only" />
        <span aria-hidden="true" className="relative mt-0.5 h-4 w-7 shrink-0 rounded-full bg-white/15 transition peer-checked:bg-violet-500 peer-focus-visible:ring-2 peer-focus-visible:ring-violet-400 after:absolute after:left-0.5 after:top-0.5 after:h-3 after:w-3 after:rounded-full after:bg-white after:transition peer-checked:after:translate-x-3" />
        <span>
          <span className="block text-xs text-zinc-100">Let my account use this computer</span>
          <span className="block text-[10.5px] text-zinc-500">
            Turns on the Host PC tools, read-only host folders, and desktop windows for GUI programs you run from the workspace. Only your account ({data.adminEmail}) gets this; other accounts never do. Saves as soon as you flip it.
          </span>
        </span>
      </label>

      <div>
        <label className={labelCls} htmlFor="app-stockfish">Stockfish path (chess)</label>
        <input id="app-stockfish" className={`${inputCls} font-mono`} spellCheck={false} value={draft.stockfishPath} onChange={(e) => update("stockfishPath", e.target.value)} placeholder={data.stockfishDetected || "/usr/bin/stockfish"} />
        <p className={hintCls}>{data.stockfishDetected ? `Found ${data.stockfishDetected}. Leave blank to use it.` : "Stockfish was not found on PATH. Install it or enter the executable's absolute path."}</p>
      </div>

      <div className="space-y-3 rounded-xl border border-white/10 bg-black/20 p-3.5">
        <div>
          <span className="block text-xs font-medium text-zinc-100">Image search</span>
          <span className="block text-[10.5px] text-zinc-500">The built-in sources need no keys. Add keys to also search these services.</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {BUILTIN_IMAGE_PROVIDERS.map((id) => {
            const enabled = !draft.disabledProviders.includes(id);
            return (
              <button
                key={id}
                type="button"
                aria-pressed={enabled}
                onClick={() => update("disabledProviders", enabled ? [...draft.disabledProviders, id] : draft.disabledProviders.filter((p) => p !== id))}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[10.5px] font-medium transition ${enabled ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-100" : "border-white/10 bg-white/5 text-zinc-500 line-through"}`}
              >
                {enabled && <Check className="h-3 w-3" />} {PROVIDER_LABELS[id]}
              </button>
            );
          })}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <SecretField id="bingKey" label="Bing Image Search key" saved={data.secrets.bingKey} value={secrets.bingKey} onChange={(v) => setSecret("bingKey", v)} />
          <div>
            <label className={labelCls} htmlFor="app-bing-endpoint">Bing endpoint (optional)</label>
            <input id="app-bing-endpoint" className={inputCls} value={draft.bingEndpoint} onChange={(e) => update("bingEndpoint", e.target.value)} placeholder="https://api.bing.microsoft.com/v7.0/images/search" />
          </div>
          <SecretField id="googleKey" label="Google Custom Search key" saved={data.secrets.googleKey} value={secrets.googleKey} onChange={(v) => setSecret("googleKey", v)} />
          <div>
            <label className={labelCls} htmlFor="app-google-cx">Google search engine ID (cx)</label>
            <input id="app-google-cx" className={`${inputCls} font-mono`} spellCheck={false} value={draft.googleCx} onChange={(e) => update("googleCx", e.target.value)} placeholder="Needed with the Google key" />
          </div>
          <SecretField id="unsplashKey" label="Unsplash access key" saved={data.secrets.unsplashKey} value={secrets.unsplashKey} onChange={(v) => setSecret("unsplashKey", v)} />
          <SecretField id="pexelsKey" label="Pexels API key" saved={data.secrets.pexelsKey} value={secrets.pexelsKey} onChange={(v) => setSecret("pexelsKey", v)} />
          <div>
            <label className={labelCls} htmlFor="app-clip-endpoint">CLIP scoring endpoint (optional)</label>
            <input id="app-clip-endpoint" className={inputCls} value={draft.clipEndpoint} onChange={(e) => update("clipEndpoint", e.target.value)} placeholder="https://…/score" />
            <p className={hintCls}>Re-ranks image results by how well they match the request.</p>
          </div>
          <SecretField id="clipKey" label="CLIP API key" saved={data.secrets.clipKey} value={secrets.clipKey} onChange={(v) => setSecret("clipKey", v)} />
        </div>
      </div>

      <p className={hintCls}>Sign-in security is handled automatically: Dione creates its own signing secret on first run and keeps it in <code className="text-zinc-300">data/config.json</code>.</p>

      <div className="flex items-center justify-between pt-1">
        <span aria-live="polite" className={`text-[11px] ${status?.tone === "error" ? "text-rose-300" : status?.tone === "ok" ? "text-emerald-300" : "text-zinc-400"}`}>
          {status?.tone === "ok" && <Check className="mr-1 inline h-3 w-3" />}
          {status?.text}
        </span>
        <button type="submit" disabled={status?.tone === "busy"} className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-black transition hover:bg-zinc-200 disabled:opacity-50">
          <Save className="h-3.5 w-3.5" /> Save app settings
        </button>
      </div>
    </form>
  );
}
