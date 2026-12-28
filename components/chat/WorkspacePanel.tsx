"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertCircle, Files, Gauge, Maximize2, Minimize2, RefreshCw, Search, SquarePen, X } from "lucide-react";
import type { ChatActionFile, SkillGuiArtifact } from "@/interface";
import type { ChatWorkspaceTab } from "@/interface/chat";
import { GUI_BRIDGE_SEND_EVENT } from "@/lib/ai/gui-bridge";
import { DiffCard } from "./DiffCard";
import { FileStatusBadge } from "./ActionCard";
import { WorkspaceCommit } from "./WorkspaceCommit";
import { IdeFiles, type IdeOpenRequest } from "./ide/IdeFiles";
import { WorkspaceTerminal } from "./ide/WorkspaceTerminal";
import { WorkspacePreview } from "./ide/WorkspacePreview";
import type { RunPlan } from "@/lib/workspace/run-plan";
import type { WorkspaceRunRequest } from "@/interface/workspace";
import { ProblemsPanel } from "./ide/ProblemsPanel";

type WorkspaceData = {
  manifest?: { files?: Record<string, { state?: string; size?: number; updatedAt?: string; originZip?: string }> };
  trees?: Record<string, Array<{ path: string; size: number; updatedAt: string }>>;
  containerStatus?: "running" | "stopped" | "not_created" | "unavailable";
};
type Tab = "Files" | "Changes" | "Terminal" | "Preview" | "Problems" | "System";
const TABS: Tab[] = ["Files", "Changes", "Terminal", "Preview", "Problems", "System"];
const TAB_FOR_CONTROL: Record<ChatWorkspaceTab, Tab> = { files: "Files", changes: "Changes", terminal: "Terminal", preview: "Preview", problems: "Problems", system: "System" };
/** Tabs that hold live state (open editors, a running command) stay mounted once visited. */
const PERSISTENT_TABS = new Set<Tab>(["Files", "Terminal", "Preview", "Problems"]);
const changeStates = new Set<string>(["modified", "added", "deleted"]);
const isChangeState = (state: string | undefined): state is ChatActionFile["status"] => changeStates.has(state ?? "");

export function WorkspacePanel({ open, tabRequest, onClose, conversationId, networkPolicy, onCount }: { open: boolean; tabRequest?: { tab: ChatWorkspaceTab; nonce: number } | null; onClose: () => void; conversationId: string; networkPolicy: string; onCount?: (count: number) => void }) {
  const [tab, setTab] = useState<Tab>("Files");
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set<Tab>(["Files"]));
  const [wide, setWide] = useState(false);
  const [handledTabRequest, setHandledTabRequest] = useState(0);
  const showTab = useCallback((next: Tab) => {
    setTab(next);
    setVisited((prior) => prior.has(next) ? prior : new Set(prior).add(next));
  }, []);
  if (tabRequest && tabRequest.nonce !== handledTabRequest) {
    setHandledTabRequest(tabRequest.nonce);
    showTab(TAB_FOR_CONTROL[tabRequest.tab]);
  }
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [error, setError] = useState("");
  const [selectedDiff, setSelectedDiff] = useState<SkillGuiArtifact | null>(null);
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [commitNonce, setCommitNonce] = useState(0);
  const [openRequest, setOpenRequest] = useState<IdeOpenRequest | null>(null);
  const [problemCount, setProblemCount] = useState<number | null>(null);
  const [runRequest, setRunRequest] = useState<WorkspaceRunRequest | null>(null);
  const [previewRequest, setPreviewRequest] = useState<{ path: string; nonce: number } | null>(null);
  useEffect(() => {
    if (!open || !conversationId) return;
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/workspace?conversationId=${encodeURIComponent(conversationId)}`, { cache: "no-store" });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Workspace unavailable");
        if (!active) return;
        setData(body);
        setError("");
        const manifestFiles = Object.values(body.manifest?.files ?? {}) as Array<{ state?: string }>;
        onCount?.(manifestFiles.filter((file) => ["modified", "added", "deleted", "exported"].includes(file.state ?? "")).length);
      } catch (reason) { if (active) setError(reason instanceof Error ? reason.message : "Workspace unavailable"); }
    };
    void refresh();
    const poll = tab === "Changes" ? window.setInterval(() => { if (!document.hidden) void refresh(); }, 5_000) : undefined;
    return () => { active = false; if (poll) window.clearInterval(poll); };
  }, [open, conversationId, nonce, tab, onCount]);
  const files = useMemo(() => Object.entries(data?.manifest?.files ?? {}), [data]);
  const changed = files.filter(([, file]) => isChangeState(file.state)).length;
  const changes = useMemo(() => files.flatMap(([name, item]) => name.startsWith("project/") && isChangeState(item.state) ? [{ path: name.slice("project/".length), status: item.state }] : []), [files]);
  const needle = query.trim().toLowerCase();
  const visibleChanges = changes.filter((change) => !needle || change.path.toLowerCase().includes(needle));
  const committable = changes.filter((change) => change.status !== "deleted" && selected.includes(change.path));
  const toggleSelected = (relative: string) => setSelected((prior) => prior.includes(relative) ? prior.filter((item) => item !== relative) : [...prior, relative]);
  const diskBytes = Object.values(data?.trees ?? {}).flat().reduce((sum, file) => sum + file.size, 0);
  const requestWide = useCallback(() => setWide(true), []);
  const askDione = useCallback((text: string) => {
    window.dispatchEvent(new CustomEvent(GUI_BRIDGE_SEND_EVENT, { detail: { text } }));
  }, []);
  const openInEditor = useCallback((path: string, line?: number, column?: number) => {
    showTab("Files");
    setWide(true);
    setOpenRequest({ path, line, column, nonce: Date.now() });
  }, [showTab]);
  const runFromEditor = useCallback((plan: Exclude<RunPlan, { kind: "none" }>) => {
    if (plan.kind === "preview") {
      setPreviewRequest({ path: plan.path, nonce: Date.now() });
      showTab("Preview");
      return;
    }
    setRunRequest({ id: Date.now(), command: plan.command, cwd: plan.cwd, background: plan.background, gui: plan.gui });
    showTab("Terminal");
  }, [showTab]);
  const runHandled = useCallback((id: number) => setRunRequest((current) => current?.id === id ? null : current), []);
  if (!open) return null;
  const openDiff = async (projectRelative: string) => {
    setSelectedDiff(null);
    const response = await fetch(`/api/workspace?conversationId=${encodeURIComponent(conversationId)}&path=${encodeURIComponent(projectRelative)}`, { cache: "no-store" });
    const body = await response.json();
    if (response.ok) setSelectedDiff({ kind: "diff", path: `project/${projectRelative}`, diff: body.diff ?? "", state: body.state });
  };
  const rebuild = async () => {
    setBusy(true);
    try {
      const response = await fetch("/api/workspace", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId, action: "rebuild" }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not rebuild workspace");
      setNonce((value) => value + 1);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not rebuild workspace"); }
    finally { setBusy(false); }
  };
  const setContainerAction = async (action: "recreate-container" | "destroy-container") => {
    if (action === "destroy-container" && !window.confirm("Remove this chat's Docker container? Workspace files will be kept.")) return;
    setBusy(true);
    try {
      const response = await fetch("/api/workspace", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId, action }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not update Docker workspace");
      setNonce((value) => value + 1);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update Docker workspace"); }
    finally { setBusy(false); }
  };
  const fillsHeight = tab === "Files" || tab === "Terminal" || tab === "Preview";
  const pane = (name: Tab, className: string, content: ReactNode) => (visited.has(name) || tab === name) && PERSISTENT_TABS.has(name)
    ? <div key={name} className={tab === name ? className : "hidden"}>{content}</div>
    : null;
  return <>
    <button aria-label="Close workspace panel" onClick={onClose} className="fixed inset-0 z-30 bg-black/20 backdrop-blur-[1px] md:hidden" />
    <aside className={`fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-zinc-200 bg-white shadow-2xl transition-[width] dark:border-white/[0.08] dark:bg-[#171719] md:relative md:z-10 md:shrink-0 md:max-w-none md:shadow-none ${wide ? "md:w-[min(1100px,58vw)]" : "max-w-[400px] md:w-[360px]"}`}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-zinc-200 px-4 dark:border-white/[0.06]">
        <Files className="h-4 w-4 text-zinc-500" /><h2 className="flex-1 text-sm font-semibold">Workspace <span className="ml-1 rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800">{changed}</span></h2>
        <button type="button" onClick={() => setWide((value) => !value)} aria-label={wide ? "Narrow the workspace" : "Widen the workspace into an editor"} title={wide ? "Narrow" : "Open as editor"} className="hidden rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 md:block">{wide ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}</button>
        <button type="button" onClick={() => setNonce((value) => value + 1)} aria-label="Refresh workspace" className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"><RefreshCw className="h-3.5 w-3.5" /></button>
        <button type="button" onClick={onClose} aria-label="Close workspace" className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"><X className="h-4 w-4" /></button>
      </header>
      <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-zinc-200 px-2 py-2 dark:border-white/[0.06]">{TABS.map((name) => <button key={name} onClick={() => showTab(name)} className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-medium ${tab === name ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900" : "text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}>{name}{name === "Problems" && problemCount ? <span className="ml-1 rounded-full bg-rose-500/15 px-1.5 text-[9.5px] text-rose-500">{problemCount}</span> : null}</button>)}</nav>
      {tab === "Changes" && (
        <div className="shrink-0 border-b border-zinc-200 px-3 py-2 dark:border-white/[0.06]">
          <label className="flex items-center gap-2 rounded-lg border border-zinc-200 px-2.5 py-1.5 focus-within:border-zinc-400 dark:border-white/[0.08] dark:focus-within:border-white/20">
            <Search className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search changed files" aria-label="Search changed files" className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-zinc-400" />
            {query && <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"><X className="h-3.5 w-3.5" /></button>}
          </label>
        </div>
      )}
      <div className={`min-h-0 flex-1 p-3 ${fillsHeight ? "flex flex-col overflow-hidden" : "overflow-y-auto"}`}>
        {error && <div className="mb-3 flex shrink-0 gap-2 rounded-lg bg-rose-50 p-2.5 text-xs text-rose-700 dark:bg-rose-950/30 dark:text-rose-300"><AlertCircle className="h-4 w-4 shrink-0" />{error}</div>}
        {pane("Files", "min-h-0 flex-1", <IdeFiles conversationId={conversationId} active={open && tab === "Files"} wide={wide} onRequestWide={requestWide} openRequest={openRequest} onRun={runFromEditor} />)}
        {pane("Terminal", "min-h-0 flex-1", <WorkspaceTerminal conversationId={conversationId} active={open && tab === "Terminal"} onAskDione={askDione} runRequest={runRequest} onRunHandled={runHandled} />)}
        {pane("Preview", "min-h-0 flex-1", <WorkspacePreview conversationId={conversationId} active={open && tab === "Preview"} entryRequest={previewRequest} />)}
        {pane("Problems", "", <ProblemsPanel conversationId={conversationId} active={open && tab === "Problems"} onOpen={openInEditor} onAskDione={askDione} onCount={setProblemCount} />)}
        {tab === "Changes" && (
          <div className="space-y-2">
            {changes.length > 0 && (
              <div className="flex items-center gap-2 px-1 text-[11px] text-zinc-500">
                <span className="flex-1">{changes.length} changed · {selected.length} selected</span>
                <button type="button" onClick={() => setSelected(selected.length ? [] : changes.filter((change) => change.status !== "deleted").map((change) => change.path))} className="font-medium hover:text-zinc-800 dark:hover:text-zinc-200">{selected.length ? "Clear" : "Select all"}</button>
              </div>
            )}
            {visibleChanges.map((change) => (
              <div key={change.path} className="flex items-center gap-2 rounded-lg border border-zinc-200 px-2.5 py-2 hover:bg-zinc-50 dark:border-white/[0.06] dark:hover:bg-zinc-800/60">
                <input
                  type="checkbox"
                  aria-label={`Select ${change.path} for commit`}
                  checked={selected.includes(change.path)}
                  disabled={change.status === "deleted"}
                  title={change.status === "deleted" ? "Deleted files cannot be committed from the workspace" : undefined}
                  onChange={() => toggleSelected(change.path)}
                  className="accent-violet-500"
                />
                <FileStatusBadge status={change.status} />
                <button type="button" onClick={() => void openDiff(change.path)} className="min-w-0 flex-1 truncate text-left font-mono text-[11px]">{change.path}</button>
                {change.status !== "deleted" && <button type="button" onClick={() => openInEditor(change.path)} title="Review in the editor" aria-label={`Review ${change.path} in the editor`} className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"><SquarePen className="h-3.5 w-3.5" /></button>}
              </div>
            ))}
            {needle && changes.length > 0 && !visibleChanges.length && <p className="text-xs text-zinc-500">No changed files match “{query.trim()}”.</p>}
            {changes.length > 0 && <WorkspaceCommit key={`${commitNonce}:${committable.map((change) => change.path).join("|")}`} conversationId={conversationId} files={committable} onClose={() => { setSelected([]); setCommitNonce((value) => value + 1); }} />}
            {selectedDiff && <DiffCard artifact={selectedDiff} conversationId={conversationId} />}
            {!changed && <p className="text-xs text-zinc-500">No changed files.</p>}
          </div>
        )}
        {tab === "System" && <div className="space-y-3"><div className="rounded-xl border border-zinc-200 p-3 dark:border-white/[0.06]"><div className="mb-2 flex items-center gap-2 text-xs font-semibold"><Gauge className="h-4 w-4 text-sky-500" />Sandbox status</div><p className="text-[11px] text-zinc-500">Docker workspace · <span className="capitalize">{(data?.containerStatus ?? "not_created").replaceAll("_", " ")}</span> · {(diskBytes / (1024 * 1024)).toFixed(1)} MiB</p><p className="mt-2 text-[11px] text-zinc-500">Network policy: <span className="rounded-full bg-zinc-100 px-2 py-0.5 capitalize dark:bg-zinc-800">{networkPolicy}</span></p><p className="mt-2 text-[11px] text-zinc-500">Published dev servers are reachable from this computer at the localhost URL shown in terminal logs.</p></div><button disabled={busy} onClick={() => void setContainerAction("recreate-container")} className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-xs font-medium hover:bg-zinc-50 disabled:opacity-50 dark:border-white/[0.08] dark:hover:bg-zinc-800">{busy ? "Working…" : "Replace container (next command recreates it)"}</button><button disabled={busy} onClick={() => void setContainerAction("destroy-container")} className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:border-white/[0.08] dark:hover:bg-zinc-800">Destroy container (keep files)</button><button disabled={busy} onClick={() => void rebuild()} className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-xs font-medium hover:bg-zinc-50 disabled:opacity-50 dark:border-white/[0.08] dark:hover:bg-zinc-800">{busy ? "Working…" : "Repair workspace folders"}</button></div>}
      </div>
    </aside>
  </>;
}
