"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppWindow, Bot, Check, ChevronDown, ChevronRight, Copy, Eraser, Play, ShieldAlert, Sparkles, Square, Terminal, User } from "lucide-react";
import type { WorkspaceLogEntry, WorkspaceProcess, WorkspaceRunRequest, WorkspaceTerminalEvent } from "@/interface/workspace";

type Entry = {
  id: string;
  actor: "user" | "dione";
  command: string;
  cwd: string;
  output: string;
  exitCode: number | null;
  running: boolean;
  stopped?: boolean;
  durationMs?: number | null;
  /** Polled entries show a preview until expanded. */
  preview?: boolean;
  /** Keeps running after its request; stopped through the processes API. */
  background?: boolean;
  gui?: boolean;
  time: number;
};

type RunOptions = { cwd?: string; background?: boolean; gui?: boolean };

const logTime = (name: string) => Number(name.match(/\d{13}/)?.[0] ?? 0);
const FAILURE_RE = /Traceback \(most recent call last\)|^\s+at .+:\d+:\d+\)?$|\b(?:Uncaught|Unhandled)\b.*(?:Error|Exception)|^(?:\w+)?Error: /m;

export function askDioneText(entry: Pick<Entry, "command" | "cwd" | "exitCode" | "output">) {
  const head = `The command \`${entry.command.slice(0, 300)}\` in project/${entry.cwd} ${entry.exitCode ? `exited with code ${entry.exitCode}` : "printed an error"}. Here is the end of its output:\n\n\`\`\`\n`;
  const tail = "\n```\n\nPlease find the cause and fix it in the workspace.";
  const room = 1990 - head.length - tail.length;
  const output = entry.output.trimEnd();
  return `${head}${output.length > room ? `…${output.slice(-(room - 1))}` : output || "(no output)"}${tail}`;
}

export function WorkspaceTerminal({ conversationId, active, onAskDione, runRequest, onRunHandled }: {
  conversationId: string;
  active: boolean;
  onAskDione: (text: string) => void;
  runRequest?: WorkspaceRunRequest | null;
  onRunHandled?: (id: number) => void;
}) {
  const [polled, setPolled] = useState<WorkspaceLogEntry[]>([]);
  const [live, setLive] = useState<Entry[]>([]);
  const [fullLogs, setFullLogs] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [clearedAt, setClearedAt] = useState(0);
  const [input, setInput] = useState("");
  const [cwd, setCwd] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [approval, setApproval] = useState<{ command: string; reasons: string[]; options?: RunOptions } | null>(null);
  const [processes, setProcesses] = useState<WorkspaceProcess[]>([]);
  const [stopping, setStopping] = useState<Set<string>>(() => new Set());
  const [copied, setCopied] = useState("");
  const [notice, setNotice] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const running = live.some((entry) => entry.running && !entry.background);
  const followers = useRef(new Set<AbortController>());
  useEffect(() => {
    const active = followers.current;
    return () => { for (const controller of active) controller.abort(); };
  }, []);

  const refreshProcesses = useCallback(async () => {
    const response = await fetch(`/api/workspace/processes?conversationId=${encodeURIComponent(conversationId)}`, { cache: "no-store" }).catch(() => null);
    const body = response?.ok ? await response.json().catch(() => null) as { processes?: WorkspaceProcess[] } | null : null;
    if (body?.processes) setProcesses(body.processes);
  }, [conversationId]);
  useEffect(() => {
    if (!active) return;
    const first = window.setTimeout(() => void refreshProcesses(), 0);
    const poll = window.setInterval(() => { if (!document.hidden) void refreshProcesses(); }, 3_000);
    return () => { window.clearTimeout(first); window.clearInterval(poll); };
  }, [active, refreshProcesses]);

  const stopProcess = useCallback(async (logName: string) => {
    setStopping((prior) => new Set(prior).add(logName));
    const response = await fetch("/api/workspace/processes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId, logName }) }).catch(() => null);
    if (!response?.ok) {
      const body = await response?.json().catch(() => null) as { error?: string } | null;
      setNotice(body?.error || "Could not stop that process; it may have already exited.");
    }
    setLive((prior) => prior.map((entry) => entry.id === logName && entry.running ? { ...entry, running: false, stopped: true, exitCode: 143 } : entry));
    setStopping((prior) => { const next = new Set(prior); next.delete(logName); return next; });
    void refreshProcesses();
  }, [conversationId, refreshProcesses]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const refresh = async () => {
      const response = await fetch(`/api/workspace?conversationId=${encodeURIComponent(conversationId)}&logsOnly=1`, { cache: "no-store" }).catch(() => null);
      const body = response?.ok ? await response.json().catch(() => null) as { recentLogs?: WorkspaceLogEntry[] } | null : null;
      if (alive && body?.recentLogs) setPolled(body.recentLogs);
    };
    const first = window.setTimeout(() => void refresh(), 0);
    const poll = window.setInterval(() => { if (!document.hidden) void refresh(); }, 2_500);
    return () => { alive = false; window.clearTimeout(first); window.clearInterval(poll); };
  }, [active, conversationId]);

  const entries = useMemo(() => {
    const liveIds = new Set(live.map((entry) => entry.id));
    const fromLogs: Entry[] = polled.filter((log) => !liveIds.has(log.path)).map((log) => ({
      id: log.path, actor: log.actor, command: log.command, cwd: log.cwd, output: fullLogs[log.path] ?? log.output, exitCode: log.exitCode,
      running: log.exitCode === null, durationMs: log.durationMs, preview: log.truncated && !fullLogs[log.path] && log.exitCode !== null, time: logTime(log.path) || Date.parse(log.updatedAt),
      background: log.background, gui: log.gui, stopped: log.exitCode === 130 || log.exitCode === 143,
    }));
    return [...fromLogs, ...live].filter((entry) => entry.time > clearedAt).sort((a, b) => a.time - b.time).slice(-60);
  }, [polled, live, fullLogs, clearedAt]);

  const lastOutputLength = entries.reduce((sum, entry) => sum + entry.output.length, entries.length);
  useEffect(() => {
    const element = scrollRef.current;
    if (element && element.scrollHeight - element.scrollTop - element.clientHeight < 160) element.scrollTop = element.scrollHeight;
  }, [lastOutputLength]);

  const run = useCallback(async (command: string, approved = false, options: RunOptions = {}) => {
    setNotice("");
    setApproval(null);
    const controller = new AbortController();
    abortRef.current = controller;
    let entryId = "";
    let detached = false;
    try {
      const response = await fetch("/api/workspace/terminal", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ conversationId, command, cwd: options.cwd ?? cwd, approved, ...(options.background ? { background: true } : {}), ...(options.gui ? { gui: true } : {}) }),
      });
      if (response.status === 409) {
        const body = await response.json() as { needsApproval?: boolean; reasons?: string[] };
        if (body.needsApproval) setApproval({ command, reasons: body.reasons ?? [], options });
        return;
      }
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        setNotice(body.error || "The command could not run.");
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const apply = (event: WorkspaceTerminalEvent) => {
        if (event.type === "cd") setCwd(event.cwd);
        else if (event.type === "error") setNotice(event.error);
        else if (event.type === "start") {
          entryId = event.logName;
          setLive((prior) => [...prior, { id: event.logName, actor: "user", command, cwd: event.cwd, output: "", exitCode: null, running: true, time: logTime(event.logName) || Date.now(), ...(options.gui || options.background ? { background: true, gui: options.gui } : {}) }]);
        } else if (event.type === "background") {
          detached = true;
          followers.current.add(controller);
          if (abortRef.current === controller) abortRef.current = null;
          setLive((prior) => prior.map((entry) => entry.id === entryId ? { ...entry, background: true, gui: event.gui, output: entry.output + (event.urls?.length ? `\n→ ${event.urls.join("  ")}\n` : "") } : entry));
          void refreshProcesses();
        } else if (event.type === "output") {
          setLive((prior) => prior.map((entry) => entry.id === entryId ? { ...entry, output: entry.output + event.text } : entry));
        } else if (event.type === "exit") {
          setLive((prior) => prior.map((entry) => entry.id === entryId ? { ...entry, running: false, exitCode: event.code, durationMs: event.durationMs, stopped: event.stopped } : entry));
        }
      };
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) if (line.trim()) apply(JSON.parse(line) as WorkspaceTerminalEvent);
      }
      if (buffer.trim()) apply(JSON.parse(buffer) as WorkspaceTerminalEvent);
    } catch (reason) {
      if (!controller.signal.aborted) setNotice(reason instanceof Error ? reason.message : "The command failed.");
    } finally {
      followers.current.delete(controller);
      // A background run that is no longer followed falls back to the polled log, which keeps its live status.
      if (entryId && detached) setLive((prior) => prior.filter((entry) => entry.id !== entryId || !entry.running));
      else if (entryId) setLive((prior) => prior.map((entry) => entry.id === entryId && entry.running ? { ...entry, running: false, stopped: controller.signal.aborted, exitCode: controller.signal.aborted ? 130 : entry.exitCode } : entry));
      if (abortRef.current === controller) abortRef.current = null;
      if (detached) void refreshProcesses();
      inputRef.current?.focus();
    }
  }, [conversationId, cwd, refreshProcesses]);

  const runRequestRef = useRef(runRequest);
  useEffect(() => {
    const request = runRequestRef.current = runRequest;
    if (!request) return;
    const timer = window.setTimeout(() => {
      if (runRequestRef.current !== request) return;
      onRunHandled?.(request.id);
      abortRef.current?.abort();
      void run(request.command, false, { cwd: request.cwd, background: request.background, gui: request.gui });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [runRequest, run, onRunHandled]);

  const submit = () => {
    const command = input.trim();
    if (!command || running) return;
    if (command === "clear") { setClearedAt(Date.now()); setLive([]); setInput(""); return; }
    setHistory((prior) => [...prior.filter((item) => item !== command), command].slice(-100));
    setHistoryIndex(null);
    setInput("");
    void run(command);
  };
  const stop = () => abortRef.current?.abort();
  const copy = async (id: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(id); window.setTimeout(() => setCopied(""), 1500); } catch { setNotice("Clipboard access was blocked by the browser."); }
  };
  const expand = async (entry: Entry) => {
    setExpanded((prior) => { const next = new Set(prior); if (next.has(entry.id)) next.delete(entry.id); else next.add(entry.id); return next; });
    if (!entry.preview || fullLogs[entry.id]) return;
    const response = await fetch(`/api/workspace?conversationId=${encodeURIComponent(conversationId)}&log=${encodeURIComponent(entry.id)}`, { cache: "no-store" }).catch(() => null);
    const body = response?.ok ? await response.json().catch(() => null) as { content?: string } | null : null;
    if (typeof body?.content === "string") {
      const start = body.content.indexOf("\n\n");
      setFullLogs((prior) => ({ ...prior, [entry.id]: (start >= 0 ? body.content!.slice(start + 2) : body.content!).replace(/\n?\[HINA_RESULT\][^\n]*\n?/g, "\n").trim() }));
    }
  };

  return <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-[#0b0d10] text-zinc-200">
    <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.06] px-3 py-1.5 text-[11px]">
      <Terminal className="h-3.5 w-3.5 text-zinc-500" />
      <span className="min-w-0 flex-1 truncate font-mono text-zinc-400" title="Working directory">project/{cwd}</span>
      {running && <button type="button" onClick={stop} title="Stop (Ctrl+C)" className="flex items-center gap-1 rounded-md bg-rose-800/70 px-2 py-0.5 text-rose-50 hover:bg-rose-700"><Square className="h-3 w-3" />Stop</button>}
      <button type="button" onClick={() => void copy("all", entries.map((entry) => `$ ${entry.command}\n${entry.output}`).join("\n\n"))} title="Copy everything" aria-label="Copy terminal output" className="rounded p-1 text-zinc-400 hover:bg-white/[0.08]">{copied === "all" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}</button>
      <button type="button" onClick={() => { setClearedAt(Date.now()); setLive((prior) => prior.filter((entry) => entry.running)); }} title="Clear (Ctrl+L)" aria-label="Clear terminal" className="rounded p-1 text-zinc-400 hover:bg-white/[0.08]"><Eraser className="h-3.5 w-3.5" /></button>
    </div>
    {processes.length > 0 && <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-white/[0.06] bg-emerald-500/[0.04] px-3 py-1.5 text-[10.5px]" aria-label="Running in the background">
      {processes.map((item) => <span key={item.log} className="flex max-w-full items-center gap-1.5 rounded-md border border-emerald-400/20 bg-black/30 py-0.5 pl-1.5 pr-0.5">
        {item.gui ? <AppWindow className="h-3 w-3 shrink-0 text-emerald-300" aria-label="Desktop window" /> : <Play className="h-3 w-3 shrink-0 text-emerald-300" aria-label="Running" />}
        <span className="max-w-52 truncate font-mono text-zinc-300" title={item.command}>{item.command}</span>
        {item.urls?.map((url) => <a key={url} href={url} target="_blank" rel="noreferrer" className="font-mono text-sky-300 hover:underline">{url.replace(/^https?:\/\//, "")}</a>)}
        <button type="button" disabled={stopping.has(item.log)} onClick={() => void stopProcess(item.log)} title="Stop this process" className="flex items-center gap-0.5 rounded bg-rose-800/60 px-1.5 py-px text-rose-50 hover:bg-rose-700 disabled:opacity-50"><Square className="h-2.5 w-2.5" />{stopping.has(item.log) ? "Stopping" : "Stop"}</button>
      </span>)}
    </div>}
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-2 font-mono text-[11.5px] leading-[1.45]" onClick={() => inputRef.current?.focus()}>
      {!entries.length && <p className="py-2 font-sans text-[11px] text-zinc-600">You and Dione share this terminal. Commands run in this chat&apos;s sandboxed workspace (no access to your home folder, .env files, or SSH keys). Try <span className="font-mono text-zinc-400">ls</span> or <span className="font-mono text-zinc-400">npm test</span>.</p>}
      {entries.map((entry) => {
        const failed = !entry.running && !entry.stopped && ((entry.exitCode ?? 0) !== 0 || FAILURE_RE.test(entry.output));
        const collapsed = entry.actor === "dione" && !entry.running && !expanded.has(entry.id);
        return <div key={entry.id} className="group mb-2">
          <div className="flex items-center gap-1.5">
            {entry.actor === "dione" ? <Bot className="h-3 w-3 shrink-0 text-violet-400" aria-label="Dione" /> : <User className="h-3 w-3 shrink-0 text-sky-400" aria-label="You" />}
            {entry.actor === "dione" && <button type="button" onClick={(event) => { event.stopPropagation(); void expand(entry); }} aria-label={collapsed ? "Show output" : "Hide output"} className="text-zinc-500">{collapsed ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}</button>}
            <span className="text-zinc-600">{entry.cwd ? `${entry.cwd} ` : ""}$</span>
            <span className="min-w-0 flex-1 truncate text-zinc-100" title={entry.command}>{entry.command}</span>
            {entry.background && <span title={entry.gui ? "Its window opens on your desktop" : "Keeps running in the background"} className="shrink-0 rounded bg-emerald-500/15 px-1 font-sans text-[9.5px] text-emerald-300">{entry.gui ? "window" : "background"}</span>}
            {entry.background && entry.running && <button type="button" disabled={stopping.has(entry.id)} onClick={(event) => { event.stopPropagation(); void stopProcess(entry.id); }} title="Stop this process" className="flex shrink-0 items-center gap-0.5 rounded bg-rose-800/60 px-1.5 font-sans text-[10px] text-rose-50 hover:bg-rose-700 disabled:opacity-50"><Square className="h-2.5 w-2.5" />Stop</button>}
            <span className={`shrink-0 text-[10px] ${entry.running ? "animate-pulse text-sky-400" : entry.stopped ? "text-zinc-500" : entry.exitCode === 0 ? "text-emerald-400" : "text-rose-400"}`}>
              {entry.running ? "running" : entry.stopped ? "stopped" : `exit ${entry.exitCode ?? "?"}`}{entry.durationMs ? ` · ${(entry.durationMs / 1000).toFixed(1)}s` : ""}
            </span>
            <button type="button" onClick={(event) => { event.stopPropagation(); void copy(entry.id, entry.output); }} aria-label="Copy output" className="rounded p-0.5 text-zinc-500 opacity-0 hover:text-zinc-200 group-hover:opacity-100">{copied === entry.id ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}</button>
          </div>
          {!collapsed && entry.output && <pre className="mt-0.5 max-h-80 overflow-auto whitespace-pre-wrap break-words pl-4 text-zinc-400">{entry.output}</pre>}
          {!collapsed && entry.preview && <button type="button" onClick={(event) => { event.stopPropagation(); void expand({ ...entry, preview: true }); }} className="pl-4 font-sans text-[10.5px] text-zinc-500 hover:text-zinc-300">Show full log</button>}
          {failed && <button type="button" onClick={(event) => { event.stopPropagation(); onAskDione(askDioneText(entry)); }} className="ml-4 mt-1 flex items-center gap-1 rounded-md border border-violet-400/30 bg-violet-500/10 px-2 py-0.5 font-sans text-[10.5px] text-violet-200 hover:bg-violet-500/20"><Sparkles className="h-3 w-3" />Ask Dione to fix</button>}
        </div>;
      })}
      {notice && <p className="mb-2 font-sans text-[11px] text-rose-400">{notice}</p>}
    </div>
    {approval && <div role="alertdialog" aria-label="Approve command" className="flex shrink-0 flex-wrap items-center gap-2 border-t border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100">
      <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
      <span className="min-w-0 flex-1">This command {approval.reasons.join(" and ")}: <span className="font-mono">{approval.command.slice(0, 120)}</span></span>
      <button type="button" onClick={() => void run(approval.command, true, approval.options)} className="rounded-md bg-amber-500/80 px-2 py-0.5 font-medium text-black hover:bg-amber-400">Run it</button>
      <button type="button" onClick={() => setApproval(null)} className="rounded-md border border-amber-400/40 px-2 py-0.5 hover:bg-amber-500/20">Cancel</button>
    </div>}
    <label className="flex shrink-0 items-center gap-2 border-t border-white/[0.06] px-3 py-2 font-mono text-[12px]">
      <span className="text-emerald-400">{cwd ? `${cwd} ` : ""}$</span>
      <input
        ref={inputRef}
        value={input}
        onChange={(event) => { setInput(event.target.value); setHistoryIndex(null); }}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); submit(); }
          else if (event.key === "ArrowUp" && history.length) {
            event.preventDefault();
            const index = historyIndex === null ? history.length - 1 : Math.max(0, historyIndex - 1);
            setHistoryIndex(index);
            setInput(history[index]);
          } else if (event.key === "ArrowDown" && historyIndex !== null) {
            event.preventDefault();
            const index = historyIndex + 1;
            setHistoryIndex(index >= history.length ? null : index);
            setInput(index >= history.length ? "" : history[index]);
          } else if (event.ctrlKey && event.key.toLowerCase() === "c" && !window.getSelection()?.toString()) {
            event.preventDefault();
            if (running) stop(); else setInput("");
          } else if (event.ctrlKey && event.key.toLowerCase() === "l") {
            event.preventDefault();
            setClearedAt(Date.now());
            setLive((prior) => prior.filter((entry) => entry.running));
          }
        }}
        disabled={Boolean(approval)}
        placeholder={running ? "Running… Ctrl+C to stop" : "Type a command"}
        aria-label="Terminal command"
        spellCheck={false}
        autoComplete="off"
        className="min-w-0 flex-1 bg-transparent text-zinc-100 outline-none placeholder:text-zinc-600"
      />
    </label>
  </div>;
}
