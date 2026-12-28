"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, ChevronDown, ChevronRight, File, FilePlus, Folder, FolderOpen, FolderPlus, Play, RefreshCw, Save, Search, Undo2, X } from "lucide-react";
import type { WorkspaceFileResponse, WorkspaceFileStatus, WorkspaceTreeEntry, WorkspaceTreeResponse } from "@/interface/workspace";
import type { CodeEditorHandle } from "./CodeEditor";
import { fuzzyFilter } from "./fuzzy";
import { runPlan, type RunPlan } from "@/lib/workspace/run-plan";

const CodeEditor = dynamic(() => import("./CodeEditor"), { ssr: false, loading: () => <p className="p-4 text-xs text-zinc-500">Loading editor…</p> });

type OpenFile = {
  path: string;
  kind: "text" | "binary" | "tooLarge";
  mime?: string;
  imageData?: string;
  loadedContent: string;
  loadedBase: string | null;
  version: number;
  jumpLine?: number;
  content: string;
  savedContent: string;
  /** Live review baseline; null once every Dione hunk is accepted or rejected. */
  base: string | null;
  sha256: string | null;
  chunks: number;
  saving: boolean;
  notice?: string;
  conflictSha?: string | null;
};

export type IdeOpenRequest = { path: string; line?: number; column?: number; nonce: number };

const STATUS_STYLE: Record<WorkspaceFileStatus, string> = { M: "text-amber-400", A: "text-emerald-400", U: "text-sky-400" };
const STATUS_LABEL: Record<WorkspaceFileStatus, string> = { M: "Modified", A: "Added", U: "Untracked" };
const basename = (value: string) => value.slice(value.lastIndexOf("/") + 1);
const dirname = (value: string) => value.includes("/") ? value.slice(0, value.lastIndexOf("/")) : "";

async function postJson(url: string, body: unknown) {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  return { response, data };
}

export function IdeFiles({ conversationId, active, wide, onRequestWide, openRequest, onRun }: {
  conversationId: string;
  active: boolean;
  wide: boolean;
  onRequestWide: () => void;
  openRequest?: IdeOpenRequest | null;
  /** Starts the active file in the Terminal (or Preview for HTML). */
  onRun?: (plan: Exclude<RunPlan, { kind: "none" }>) => void;
}) {
  const [tree, setTree] = useState<WorkspaceTreeResponse | null>(null);
  const [treeError, setTreeError] = useState("");
  const [gitStatuses, setGitStatuses] = useState<Record<string, WorkspaceFileStatus> | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [selectedDir, setSelectedDir] = useState("");
  const [creating, setCreating] = useState<{ kind: "file" | "folder"; value: string } | null>(null);
  const [createError, setCreateError] = useState("");
  const [quickOpen, setQuickOpen] = useState<{ query: string; index: number } | null>(null);
  const [tabs, setTabs] = useState<OpenFile[]>([]);
  const [activePath, setActivePath] = useState("");
  const handles = useRef(new Map<string, CodeEditorHandle>());
  const tabsRef = useRef(tabs);
  useEffect(() => { tabsRef.current = tabs; }, [tabs]);
  const api = `/api/workspace/files?conversationId=${encodeURIComponent(conversationId)}`;

  const loadTree = useCallback(async (withGit: boolean) => {
    try {
      const response = await fetch(`${api}${withGit ? "&git=1" : ""}`, { cache: "no-store" });
      const body = await response.json() as WorkspaceTreeResponse & { error?: string };
      if (!response.ok) throw new Error(body.error || "Could not list files");
      setTree(body);
      setTreeError("");
      if (withGit) setGitStatuses(body.statusSource === "git" ? body.statuses : null);
    } catch (reason) { setTreeError(reason instanceof Error ? reason.message : "Could not list files"); }
  }, [api]);

  useEffect(() => {
    if (!active) return;
    const first = window.setTimeout(() => void loadTree(true), 0);
    const poll = window.setInterval(() => { if (!document.hidden) void loadTree(false); }, 6_000);
    return () => { window.clearTimeout(first); window.clearInterval(poll); };
  }, [active, loadTree]);

  const updateTab = useCallback((path: string, patch: Partial<OpenFile> | ((tab: OpenFile) => Partial<OpenFile>)) => {
    setTabs((prior) => prior.map((tab) => tab.path === path ? { ...tab, ...(typeof patch === "function" ? patch(tab) : patch) } : tab));
  }, []);

  const fetchFile = useCallback(async (path: string): Promise<Omit<OpenFile, "version"> | { error: string }> => {
    const response = await fetch(`${api}&path=${encodeURIComponent(path)}`, { cache: "no-store" });
    const body = await response.json() as WorkspaceFileResponse & { error?: string };
    if (!response.ok) return { error: body.error || "Could not open the file." };
    const common = { path, loadedContent: "", loadedBase: null, content: "", savedContent: "", base: null, sha256: body.sha256 ?? null, chunks: 0, saving: false };
    if (body.tooLarge) return { ...common, kind: "tooLarge" };
    if (body.binary) {
      let imageData: string | undefined;
      if (body.mime?.startsWith("image/")) {
        const raw = await fetch(`${api}&path=${encodeURIComponent(path)}&raw=1`, { cache: "no-store" }).then((result) => result.ok ? result.json() : null).catch(() => null) as { content?: string; mime?: string } | null;
        if (raw?.content) imageData = `data:${raw.mime};base64,${raw.content}`;
      }
      return { ...common, kind: "binary", mime: body.mime, imageData };
    }
    const content = body.content ?? "";
    const base = body.base !== undefined && body.base !== content ? body.base : null;
    return { ...common, kind: "text", loadedContent: content, loadedBase: base, content, savedContent: content, base };
  }, [api]);

  const openFile = useCallback(async (path: string, line?: number, column?: number) => {
    onRequestWide();
    setSelectedDir(dirname(path));
    setExpanded((prior) => {
      const next = new Set(prior);
      for (let dir = dirname(path); dir; dir = dirname(dir)) next.add(dir);
      return next;
    });
    const existing = tabsRef.current.find((tab) => tab.path === path);
    setActivePath(path);
    if (existing) {
      if (line) window.setTimeout(() => handles.current.get(path)?.goToLine(line, column), 30);
      return;
    }
    const loaded = await fetchFile(path);
    if ("error" in loaded) { setTreeError(loaded.error); return; }
    setTabs((prior) => prior.some((tab) => tab.path === path) ? prior : [...prior, { ...loaded, version: 0, ...(line ? { jumpLine: line } : {}) }]);
  }, [fetchFile, onRequestWide]);

  const openRequestRef = useRef(openRequest);
  useEffect(() => {
    const request = openRequestRef.current = openRequest;
    if (!request) return;
    const timer = window.setTimeout(() => { if (openRequestRef.current === request) void openFile(request.path, request.line, request.column); }, 0);
    return () => window.clearTimeout(timer);
  }, [openRequest, openFile]);

  const reload = useCallback(async (path: string) => {
    const loaded = await fetchFile(path);
    if ("error" in loaded) { updateTab(path, { notice: loaded.error }); return; }
    updateTab(path, (tab) => ({ ...loaded, version: tab.version + 1, notice: undefined, conflictSha: undefined }));
  }, [fetchFile, updateTab]);

  const activeTab = tabs.find((tab) => tab.path === activePath);
  const activeTextPath = activeTab?.kind === "text" ? activeTab.path : "";
  // Pick up Dione's edits to the open file; unsaved local edits get a conflict banner instead of being replaced.
  useEffect(() => {
    if (!active || !activeTextPath) return;
    const path = activeTextPath;
    const poll = window.setInterval(async () => {
      if (document.hidden) return;
      const tab = tabsRef.current.find((item) => item.path === path);
      if (!tab || tab.saving) return;
      const response = await fetch(`${api}&path=${encodeURIComponent(path)}&meta=1`, { cache: "no-store" }).catch(() => null);
      if (!response) return;
      if (response.status === 404) { updateTab(path, { notice: "This file was deleted from the workspace." }); return; }
      const meta = await response.json().catch(() => null) as { sha256?: string | null } | null;
      if (!meta || meta.sha256 === undefined || meta.sha256 === tab.sha256 || meta.sha256 === tab.conflictSha) return;
      if (tab.content === tab.savedContent) void reload(path);
      else updateTab(path, { conflictSha: meta.sha256 });
    }, 4_000);
    return () => window.clearInterval(poll);
  }, [active, activeTextPath, api, reload, updateTab]);

  const save = useCallback(async (path: string, overwrite = false) => {
    const tab = tabsRef.current.find((item) => item.path === path);
    if (!tab || tab.kind !== "text" || tab.saving) return false;
    updateTab(path, { saving: true, notice: undefined });
    const content = tab.content;
    const { response, data } = await postJson("/api/workspace/files", {
      conversationId, action: "save", path, content,
      expectedSha256: overwrite ? tab.conflictSha ?? tab.sha256 : tab.sha256,
      // With no Dione hunks pending, the user's own saved text becomes the new baseline.
      ...(tab.base === null ? { base: content } : {}),
    });
    if (response.status === 409 && data.conflict) { updateTab(path, { saving: false, conflictSha: (data.sha256 as string | null) ?? null }); return false; }
    if (!response.ok) { updateTab(path, { saving: false, notice: String(data.error ?? "Save failed") }); return false; }
    updateTab(path, { saving: false, savedContent: content, sha256: (data.sha256 as string) ?? tab.sha256, conflictSha: undefined });
    void loadTree(false);
    return true;
  }, [conversationId, loadTree, updateTab]);

  const runFile = useCallback(async (path: string) => {
    const tab = tabsRef.current.find((item) => item.path === path);
    if (!onRun || !tab || tab.kind !== "text") return;
    const content = tab.content;
    if (content !== tab.savedContent && !(await save(path))) return;
    const plan = runPlan(path, content);
    if (plan.kind === "none") { updateTab(path, { notice: plan.reason }); return; }
    onRun(plan);
  }, [onRun, save, updateTab]);

  const persistReview = useCallback(async (path: string, base: string, content: string) => {
    const tab = tabsRef.current.find((item) => item.path === path);
    if (!tab) return;
    updateTab(path, { base, saving: true });
    const writeContent = content !== tab.savedContent;
    const { response, data } = await postJson("/api/workspace/files", { conversationId, action: "save", path, base, ...(writeContent ? { content } : {}), expectedSha256: tab.sha256 });
    if (!response.ok) {
      updateTab(path, { saving: false, ...(data.conflict ? { conflictSha: (data.sha256 as string | null) ?? null } : { notice: String(data.error ?? "Could not save the review") }) });
      return;
    }
    updateTab(path, (current) => ({ saving: false, ...(writeContent ? { savedContent: content, sha256: (data.sha256 as string) ?? current.sha256 } : {}) }));
    void loadTree(false);
  }, [conversationId, loadTree, updateTab]);

  const closeTab = (path: string) => {
    const tab = tabs.find((item) => item.path === path);
    if (tab && tab.content !== tab.savedContent && !window.confirm(`Close ${basename(path)} without saving?`)) return;
    const remaining = tabs.filter((item) => item.path !== path);
    setTabs(remaining);
    if (activePath === path) setActivePath(remaining[remaining.length - 1]?.path ?? "");
  };

  const filePaths = useMemo(() => (tree?.entries ?? []).filter((entry) => entry.type === "file").map((entry) => entry.path), [tree]);
  const quickMatches = useMemo(() => quickOpen ? fuzzyFilter(quickOpen.query, filePaths, 60) : [], [quickOpen, filePaths]);

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        setQuickOpen({ query: "", index: 0 });
      } else if (activeTextPath && (event.key === "F5" || ((event.ctrlKey || event.metaKey) && event.key === "Enter"))) {
        // Capture phase, so the editor never sees Ctrl+Enter as "insert blank line".
        event.preventDefault();
        event.stopPropagation();
        void runFile(activeTextPath);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, activeTextPath, runFile]);

  const statuses = useMemo(() => gitStatuses ?? tree?.statuses ?? {}, [gitStatuses, tree]);
  const dirStatus = useMemo(() => {
    const marks = new Map<string, WorkspaceFileStatus>();
    for (const [file, status] of Object.entries(statuses)) {
      for (let dir = dirname(file); dir; dir = dirname(dir)) if (!marks.has(dir) || status === "M") marks.set(dir, status);
    }
    return marks;
  }, [statuses]);
  const children = useMemo(() => {
    const map = new Map<string, WorkspaceTreeEntry[]>();
    for (const entry of tree?.entries ?? []) {
      const parent = dirname(entry.path);
      map.set(parent, [...(map.get(parent) ?? []), entry]);
    }
    return map;
  }, [tree]);

  const submitCreate = async () => {
    if (!creating) return;
    const name = creating.value.trim().replace(/^\/+/, "");
    if (!name) { setCreating(null); return; }
    const path = selectedDir ? `${selectedDir}/${name}` : name;
    const { response, data } = await postJson("/api/workspace/files", { conversationId, action: "create", path, kind: creating.kind });
    if (!response.ok) { setCreateError(String(data.error ?? "Could not create it")); return; }
    setCreating(null);
    setCreateError("");
    await loadTree(false);
    if (creating.kind === "file") void openFile(String(data.path ?? path));
    else setExpanded((prior) => new Set(prior).add(String(data.path ?? path)));
  };

  const renderEntries = (parent: string, depth: number): ReactNode => (children.get(parent) ?? []).map((entry) => {
    const name = basename(entry.path);
    const isDir = entry.type === "dir";
    const open = expanded.has(entry.path);
    const status = isDir ? dirStatus.get(entry.path) : statuses[entry.path];
    return <div key={entry.path}>
      <button
        type="button"
        onClick={() => {
          if (isDir) {
            setSelectedDir(entry.path);
            if (!entry.generated) setExpanded((prior) => { const next = new Set(prior); if (next.has(entry.path)) next.delete(entry.path); else next.add(entry.path); return next; });
          } else void openFile(entry.path);
        }}
        title={entry.generated ? `${entry.path} (generated, not listed)` : entry.path}
        className={`flex w-full items-center gap-1.5 rounded px-1.5 py-[3px] text-left text-[11.5px] hover:bg-white/[0.06] ${activePath === entry.path ? "bg-violet-500/15 text-violet-100" : entry.generated ? "text-zinc-600" : "text-zinc-300"}`}
        style={{ paddingLeft: 6 + depth * 12 }}
      >
        {isDir ? (open ? <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" /> : <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />) : <span className="w-3 shrink-0" />}
        {isDir ? (open ? <FolderOpen className="h-3.5 w-3.5 shrink-0 text-sky-400/80" /> : <Folder className="h-3.5 w-3.5 shrink-0 text-sky-400/80" />) : <File className="h-3.5 w-3.5 shrink-0 text-zinc-500" />}
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {status && (isDir ? <span className={`h-1.5 w-1.5 rounded-full ${status === "M" ? "bg-amber-400" : status === "A" ? "bg-emerald-400" : "bg-sky-400"}`} /> : <span title={STATUS_LABEL[status]} className={`font-mono text-[10px] font-semibold ${STATUS_STYLE[status]}`}>{status}</span>)}
      </button>
      {isDir && open && !entry.generated && renderEntries(entry.path, depth + 1)}
    </div>;
  });

  const explorer = <div className={`flex min-h-0 flex-col ${wide ? "w-60 shrink-0 border-r border-white/[0.06]" : "flex-1"}`}>
    <div className="flex shrink-0 items-center gap-1 border-b border-white/[0.06] px-2 py-1.5">
      <span className="flex-1 truncate text-[10px] font-semibold uppercase tracking-wider text-zinc-500" title={`New items go in project/${selectedDir}`}>Explorer{selectedDir ? ` · ${basename(selectedDir)}` : ""}</span>
      <button type="button" onClick={() => setQuickOpen({ query: "", index: 0 })} aria-label="Quick open (Ctrl+P)" title="Quick open (Ctrl/⌘+P)" className="rounded p-1 text-zinc-400 hover:bg-white/[0.08]"><Search className="h-3.5 w-3.5" /></button>
      <button type="button" onClick={() => { setCreating({ kind: "file", value: "" }); setCreateError(""); }} aria-label="New file" title="New file" className="rounded p-1 text-zinc-400 hover:bg-white/[0.08]"><FilePlus className="h-3.5 w-3.5" /></button>
      <button type="button" onClick={() => { setCreating({ kind: "folder", value: "" }); setCreateError(""); }} aria-label="New folder" title="New folder" className="rounded p-1 text-zinc-400 hover:bg-white/[0.08]"><FolderPlus className="h-3.5 w-3.5" /></button>
      <button type="button" onClick={() => void loadTree(true)} aria-label="Refresh files and git status" title="Refresh (with git status)" className="rounded p-1 text-zinc-400 hover:bg-white/[0.08]"><RefreshCw className="h-3.5 w-3.5" /></button>
    </div>
    {creating && <div className="shrink-0 border-b border-white/[0.06] p-2">
      <input
        autoFocus
        value={creating.value}
        onChange={(event) => setCreating({ ...creating, value: event.target.value })}
        onKeyDown={(event) => { if (event.key === "Enter") void submitCreate(); if (event.key === "Escape") setCreating(null); }}
        placeholder={`New ${creating.kind} in project/${selectedDir}`}
        aria-label={`New ${creating.kind} name`}
        className="w-full rounded border border-white/10 bg-black/40 px-2 py-1 font-mono text-[11px] text-zinc-100 outline-none focus:border-violet-400/60"
      />
      {createError && <p className="mt-1 text-[10px] text-rose-400">{createError}</p>}
    </div>}
    <div className="min-h-0 flex-1 overflow-y-auto p-1" onClick={(event) => { if (event.target === event.currentTarget) setSelectedDir(""); }}>
      {treeError && <p className="p-2 text-[11px] text-rose-400">{treeError}</p>}
      {tree && !tree.entries.length && <p className="p-2 text-[11px] text-zinc-500">The project folder is empty. Create a file, or ask Dione to build something.</p>}
      {renderEntries("", 0)}
      {tree?.truncated && <p className="p-2 text-[10px] text-zinc-600">Showing the first 3,000 entries.</p>}
    </div>
    <p className="shrink-0 border-t border-white/[0.06] px-2 py-1 text-[9.5px] text-zinc-600">{gitStatuses ? "Dots show git status" : "Dots compare against the uploaded originals"} · <span className="text-amber-400">M</span> <span className="text-emerald-400">A</span> <span className="text-sky-400">U</span></p>
  </div>;

  const editorArea = <div className="flex min-w-0 flex-1 flex-col">
    <div className="flex shrink-0 overflow-x-auto border-b border-white/[0.06] bg-black/20">
      {tabs.map((tab) => {
        const dirty = tab.content !== tab.savedContent;
        return <div key={tab.path} className={`group flex shrink-0 items-center gap-1.5 border-r border-white/[0.06] px-2.5 py-1.5 text-[11.5px] ${tab.path === activePath ? "bg-[#0b0d10] text-zinc-100" : "text-zinc-500 hover:text-zinc-300"}`}>
          <button type="button" onClick={() => setActivePath(tab.path)} title={tab.path} className="max-w-40 truncate">{basename(tab.path)}</button>
          {tab.chunks > 0 && <span title={`${tab.chunks} change${tab.chunks === 1 ? "" : "s"} to review`} className="rounded-full bg-violet-500/20 px-1.5 text-[9.5px] text-violet-200">{tab.chunks}</span>}
          {dirty && <span title="Unsaved changes" className="h-1.5 w-1.5 rounded-full bg-zinc-300" />}
          <button type="button" onClick={() => closeTab(tab.path)} aria-label={`Close ${basename(tab.path)}`} className="rounded p-0.5 text-zinc-500 opacity-60 hover:bg-white/10 hover:opacity-100"><X className="h-3 w-3" /></button>
        </div>;
      })}
    </div>
    {activeTab && <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-white/[0.06] px-3 py-1.5 text-[11px]">
      <span className="min-w-0 flex-1 truncate font-mono text-zinc-500">project/{activeTab.path}</span>
      {activeTab.chunks > 0 && <>
        <span className="text-violet-300" title="Edits made outside this editor since you last accepted the file">{activeTab.chunks} change{activeTab.chunks === 1 ? "" : "s"} to review</span>
        <button type="button" onClick={() => handles.current.get(activeTab.path)?.acceptAll()} className="flex items-center gap-1 rounded-md bg-emerald-700/70 px-2 py-0.5 font-medium text-emerald-50 hover:bg-emerald-600"><Check className="h-3 w-3" />Accept file</button>
        <button type="button" onClick={() => handles.current.get(activeTab.path)?.rejectAll()} className="flex items-center gap-1 rounded-md bg-rose-800/70 px-2 py-0.5 font-medium text-rose-50 hover:bg-rose-700"><Undo2 className="h-3 w-3" />Reject file</button>
      </>}
      {activeTab.kind === "text" && onRun && <button type="button" disabled={activeTab.saving} onClick={() => void runFile(activeTab.path)} title="Save and run (F5 or Ctrl/⌘+Enter)" className="flex items-center gap-1 rounded-md bg-emerald-700/70 px-2 py-0.5 font-medium text-emerald-50 hover:bg-emerald-600 disabled:opacity-40"><Play className="h-3 w-3" />Run</button>}
      {activeTab.kind === "text" && <button type="button" disabled={activeTab.saving || activeTab.content === activeTab.savedContent} onClick={() => void save(activeTab.path)} title="Save (Ctrl/⌘+S)" className="flex items-center gap-1 rounded-md border border-white/10 px-2 py-0.5 text-zinc-300 hover:bg-white/[0.06] disabled:opacity-40"><Save className="h-3 w-3" />{activeTab.saving ? "Saving…" : "Save"}</button>}
    </div>}
    {activeTab?.conflictSha !== undefined && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
      <AlertTriangle className="h-3.5 w-3.5" /><span className="flex-1">This file changed on disk (likely Dione) while you had unsaved edits.</span>
      <button type="button" onClick={() => void reload(activeTab.path)} className="rounded border border-amber-400/40 px-2 py-0.5 hover:bg-amber-500/20">Load theirs</button>
      <button type="button" onClick={() => void save(activeTab.path, true)} className="rounded border border-amber-400/40 px-2 py-0.5 hover:bg-amber-500/20">Keep mine</button>
    </div>}
    {activeTab?.notice && <p className="shrink-0 border-b border-rose-500/20 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-200">{activeTab.notice}</p>}
    <div className="relative min-h-0 flex-1">
      {!tabs.length && <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-zinc-500">
        <File className="h-6 w-6 text-zinc-700" />
        <p>Open a file from the explorer, or press <kbd className="rounded border border-white/10 px-1 font-mono">Ctrl/⌘ P</kbd>.</p>
        <p className="max-w-xs text-[11px] text-zinc-600">Dione&apos;s edits show up inline with Accept and Reject on each change.</p>
      </div>}
      {tabs.map((tab) => <div key={`${tab.path}:${tab.version}`} className={tab.path === activePath ? "absolute inset-0" : "hidden"}>
        {tab.kind === "text" ? <CodeEditor
          path={tab.path}
          initialContent={tab.loadedContent}
          initialBase={tab.loadedBase}
          initialLine={tab.jumpLine}
          onChange={(content) => updateTab(tab.path, { content })}
          onSave={() => void save(tab.path)}
          onReview={(base, content) => void persistReview(tab.path, base, content)}
          onChunks={(count) => updateTab(tab.path, (current) => ({ chunks: count, ...(count === 0 ? { base: null } : current.base === null ? { base: current.loadedBase } : {}) }))}
          handleRef={(handle: CodeEditorHandle | null) => { if (handle) handles.current.set(tab.path, handle); else handles.current.delete(tab.path); }}
        /> : tab.kind === "binary" ? <div className="flex h-full items-center justify-center p-6">
          {tab.imageData ? <img src={tab.imageData} alt={tab.path} className="max-h-full max-w-full rounded border border-white/10 object-contain" /> : <p className="text-xs text-zinc-500">Binary file{tab.mime ? ` (${tab.mime})` : ""}; it cannot be edited here.</p>}
        </div> : <p className="p-6 text-xs text-zinc-500">This file is larger than 1 MB, so it is not opened in the editor. Use the terminal to inspect it.</p>}
      </div>)}
    </div>
  </div>;

  return <div className="relative flex h-full min-h-0 overflow-hidden rounded-xl border border-white/[0.08] bg-[#0b0d10] text-zinc-200">
    {explorer}
    {wide && editorArea}
    {quickOpen && <div className="absolute inset-0 z-20 flex items-start justify-center bg-black/50 p-6 backdrop-blur-[1px]" onClick={() => setQuickOpen(null)}>
      <div role="dialog" aria-label="Quick open" className="w-full max-w-md overflow-hidden rounded-xl border border-white/10 bg-[#111318] shadow-2xl" onClick={(event) => event.stopPropagation()}>
        <input
          autoFocus
          value={quickOpen.query}
          onChange={(event) => setQuickOpen({ query: event.target.value, index: 0 })}
          onKeyDown={(event) => {
            if (event.key === "Escape") setQuickOpen(null);
            else if (event.key === "ArrowDown") { event.preventDefault(); setQuickOpen({ ...quickOpen, index: Math.min(quickOpen.index + 1, quickMatches.length - 1) }); }
            else if (event.key === "ArrowUp") { event.preventDefault(); setQuickOpen({ ...quickOpen, index: Math.max(quickOpen.index - 1, 0) }); }
            else if (event.key === "Enter" && quickMatches[quickOpen.index]) { setQuickOpen(null); void openFile(quickMatches[quickOpen.index]); }
          }}
          placeholder="Search files by name"
          aria-label="Search files by name"
          className="w-full border-b border-white/10 bg-transparent px-3 py-2.5 text-sm text-zinc-100 outline-none placeholder:text-zinc-600"
        />
        <ul className="max-h-72 overflow-y-auto py-1">
          {quickMatches.map((match, index) => <li key={match}>
            <button type="button" onMouseEnter={() => setQuickOpen({ ...quickOpen, index })} onClick={() => { setQuickOpen(null); void openFile(match); }} className={`flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-xs ${index === quickOpen.index ? "bg-violet-500/20 text-zinc-50" : "text-zinc-300"}`}>
              <span className="shrink-0 font-medium">{basename(match)}</span><span className="truncate font-mono text-[10.5px] text-zinc-500">{dirname(match)}</span>
              {statuses[match] && <span className={`ml-auto font-mono text-[10px] ${STATUS_STYLE[statuses[match]]}`}>{statuses[match]}</span>}
            </button>
          </li>)}
          {!quickMatches.length && <li className="px-3 py-2 text-xs text-zinc-500">No matching files.</li>}
        </ul>
      </div>
    </div>}
  </div>;
}
