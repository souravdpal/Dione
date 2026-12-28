"use client";

import { useCallback, useEffect, useState } from "react";
import { Globe, RefreshCw } from "lucide-react";
import type { WorkspaceTreeResponse } from "@/interface/workspace";
import type { SkillGuiArtifact } from "../types";
import { HtmlArtifactPreview } from "../HtmlArtifactPreview";

const LOCAL_URL_RE = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{2,5}(?:\/[^\s]*)?$/i;
const isLocalReference = (value: string | null) => Boolean(value && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|data:)/i.test(value.trim()));

/**
 * Builds a self-contained document from a project HTML file: local stylesheets,
 * scripts, and images are inlined so it runs inside the CSP-locked preview frame.
 */
async function buildDocument(conversationId: string, entry: string) {
  const api = `/api/workspace/files?conversationId=${encodeURIComponent(conversationId)}`;
  const readText = async (relative: string) => {
    const response = await fetch(`${api}&path=${encodeURIComponent(relative)}`, { cache: "no-store" });
    const body = await response.json() as { content?: string; error?: string };
    if (!response.ok || typeof body.content !== "string") throw new Error(body.error || `Could not read ${relative}`);
    return body.content;
  };
  const resolve = (reference: string) => {
    const parts = (entry.includes("/") ? entry.slice(0, entry.lastIndexOf("/")) : "").split("/").filter(Boolean);
    for (const part of reference.split(/[?#]/)[0].split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") parts.pop(); else parts.push(part);
    }
    return parts.join("/");
  };
  const parsed = new DOMParser().parseFromString(await readText(entry), "text/html");
  const missing: string[] = [];
  await Promise.all([
    ...[...parsed.querySelectorAll<HTMLLinkElement>("link[rel~=stylesheet][href]")].filter((link) => isLocalReference(link.getAttribute("href"))).map(async (link) => {
      const relative = resolve(link.getAttribute("href")!);
      try {
        const style = parsed.createElement("style");
        style.textContent = await readText(relative);
        link.replaceWith(style);
      } catch { missing.push(relative); }
    }),
    ...[...parsed.querySelectorAll<HTMLScriptElement>("script[src]")].filter((script) => isLocalReference(script.getAttribute("src"))).map(async (script) => {
      const relative = resolve(script.getAttribute("src")!);
      try {
        const inline = parsed.createElement("script");
        if (script.type) inline.type = script.type;
        inline.textContent = (await readText(relative)).replace(/<\/script/gi, "<\\/script");
        script.replaceWith(inline);
      } catch { missing.push(relative); }
    }),
    ...[...parsed.querySelectorAll<HTMLImageElement>("img[src]")].filter((image) => isLocalReference(image.getAttribute("src"))).map(async (image) => {
      const relative = resolve(image.getAttribute("src")!);
      const response = await fetch(`${api}&path=${encodeURIComponent(relative)}&raw=1`, { cache: "no-store" }).catch(() => null);
      const body = response?.ok ? await response.json().catch(() => null) as { content?: string; mime?: string } | null : null;
      if (body?.content) image.setAttribute("src", `data:${body.mime};base64,${body.content}`);
      else missing.push(relative);
    }),
  ]);
  return { html: `<!doctype html>\n${parsed.documentElement.outerHTML}`, missing };
}

export function WorkspacePreview({ conversationId, active, entryRequest }: { conversationId: string; active: boolean; entryRequest?: { path: string; nonce: number } | null }) {
  const [htmlFiles, setHtmlFiles] = useState<string[]>([]);
  const [entry, setEntry] = useState("");
  const [url, setUrl] = useState("");
  const [mode, setMode] = useState<"file" | "url">("file");
  const [handledEntryRequest, setHandledEntryRequest] = useState(0);
  if (entryRequest && entryRequest.nonce !== handledEntryRequest) {
    setHandledEntryRequest(entryRequest.nonce);
    setEntry(entryRequest.path);
    setMode("file");
  }
  const [artifact, setArtifact] = useState<SkillGuiArtifact | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [frameNonce, setFrameNonce] = useState(0);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    void fetch(`/api/workspace/files?conversationId=${encodeURIComponent(conversationId)}`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() as Promise<WorkspaceTreeResponse> : null)
      .then((tree) => {
        if (!alive || !tree) return;
        const files = tree.entries.filter((item) => item.type === "file" && /\.html?$/i.test(item.path)).map((item) => item.path)
          .sort((a, b) => Number(/(^|\/)index\.html?$/i.test(b)) - Number(/(^|\/)index\.html?$/i.test(a)) || a.split("/").length - b.split("/").length || a.localeCompare(b));
        setHtmlFiles(files);
        setEntry((current) => current && files.includes(current) ? current : files[0] ?? "");
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [active, conversationId]);

  const render = useCallback(async () => {
    if (!entry) return;
    setError("");
    try {
      const built = await buildDocument(conversationId, entry);
      setMissing(built.missing);
      setArtifact({ kind: "html", label: entry, content: built.html, height: 640 });
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not build the preview."); }
  }, [conversationId, entry]);

  useEffect(() => {
    if (!active || mode !== "file" || !entry) return;
    const timer = window.setTimeout(() => void render(), 0);
    return () => window.clearTimeout(timer);
  }, [active, mode, entry, render]);

  const urlValid = LOCAL_URL_RE.test(url.trim());
  return <div className="flex h-full min-h-0 flex-col gap-2">
    <div className="flex shrink-0 flex-wrap items-center gap-2 text-[11px]">
      <div className="flex rounded-lg border border-zinc-200 p-0.5 dark:border-white/[0.08]">
        {(["file", "url"] as const).map((value) => <button key={value} type="button" onClick={() => setMode(value)} className={`rounded-md px-2 py-0.5 ${mode === value ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900" : "text-zinc-500"}`}>{value === "file" ? "Project file" : "Dev server"}</button>)}
      </div>
      {mode === "file" ? <>
        <select value={entry} onChange={(event) => setEntry(event.target.value)} aria-label="HTML file to preview" className="min-w-0 flex-1 rounded-md border border-zinc-200 bg-transparent px-2 py-1 font-mono text-[11px] dark:border-white/[0.08]">
          {!htmlFiles.length && <option value="">No .html files in the project</option>}
          {htmlFiles.map((file) => <option key={file} value={file}>{file}</option>)}
        </select>
        <button type="button" disabled={!entry} onClick={() => void render()} title="Reload preview" aria-label="Reload preview" className="rounded-md border border-zinc-200 p-1.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-40 dark:border-white/[0.08] dark:hover:bg-zinc-800"><RefreshCw className="h-3.5 w-3.5" /></button>
      </> : <>
        <label className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-zinc-200 px-2 py-1 dark:border-white/[0.08]">
          <Globe className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="http://127.0.0.1:3001" aria-label="Local dev server URL" className="min-w-0 flex-1 bg-transparent font-mono text-[11px] outline-none" />
        </label>
        <button type="button" disabled={!urlValid} onClick={() => setFrameNonce((value) => value + 1)} title="Reload" aria-label="Reload dev server preview" className="rounded-md border border-zinc-200 p-1.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-40 dark:border-white/[0.08] dark:hover:bg-zinc-800"><RefreshCw className="h-3.5 w-3.5" /></button>
      </>}
    </div>
    {error && <p className="text-[11px] text-rose-500">{error}</p>}
    {mode === "file" && missing.length > 0 && <p className="text-[10.5px] text-amber-600 dark:text-amber-400">Not found in the project: {missing.slice(0, 4).join(", ")}{missing.length > 4 ? "…" : ""}</p>}
    <div className="min-h-0 flex-1 overflow-auto">
      {mode === "file" ? (artifact ? <HtmlArtifactPreview key={`${artifact.label}:${artifact.content?.length}`} artifact={artifact} /> : <p className="p-4 text-xs text-zinc-500">{htmlFiles.length ? "Building the preview…" : "Add an index.html to the project, or switch to Dev server for a running app."}</p>)
        : urlValid ? <iframe key={frameNonce} src={url.trim()} title="Dev server preview" sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" className="h-full min-h-[480px] w-full rounded-xl border border-zinc-200 bg-white dark:border-white/[0.08]" />
          : <p className="p-4 text-xs text-zinc-500">Enter the localhost URL a workspace dev server printed in the terminal (for example <span className="font-mono">http://127.0.0.1:3001</span>). Only local addresses are allowed.</p>}
    </div>
    <p className="shrink-0 text-[10px] text-zinc-500">Previews run in a sandboxed frame with no access to Dione, your cookies, or the network{mode === "url" ? " origin of this app" : ""}. Buttons that call <span className="font-mono">window.dione.send</span> ask before doing anything.</p>
  </div>;
}
