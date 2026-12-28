"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Loader2, Play, Sparkles } from "lucide-react";
import type { WorkspaceDiagnostic, WorkspaceProblemsResponse } from "@/interface/workspace";

export function ProblemsPanel({ conversationId, active, onOpen, onAskDione, onCount }: {
  conversationId: string;
  active: boolean;
  onOpen: (path: string, line: number, column: number) => void;
  onAskDione: (text: string) => void;
  onCount?: (count: number) => void;
}) {
  const [result, setResult] = useState<WorkspaceProblemsResponse | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const ranRef = useRef(false);

  const check = useCallback(async () => {
    setRunning(true);
    setError("");
    try {
      const response = await fetch("/api/workspace/problems", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId }) });
      const body = await response.json() as WorkspaceProblemsResponse & { error?: string };
      if (!response.ok) throw new Error(body.error || "The check failed.");
      setResult(body);
      onCount?.(body.diagnostics.filter((item) => item.severity === "error").length);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The check failed."); }
    finally { setRunning(false); }
  }, [conversationId, onCount]);

  useEffect(() => {
    if (!active || ranRef.current) return;
    ranRef.current = true;
    const timer = window.setTimeout(() => void check(), 0);
    return () => window.clearTimeout(timer);
  }, [active, check]);

  const grouped = (result?.diagnostics ?? []).reduce<Record<string, WorkspaceDiagnostic[]>>((groups, item) => {
    (groups[item.path] ??= []).push(item);
    return groups;
  }, {});
  const errors = result?.diagnostics.filter((item) => item.severity === "error").length ?? 0;
  const askText = () => {
    const lines = (result?.diagnostics ?? []).slice(0, 15).map((item) => `- ${item.path}:${item.line}:${item.column} ${item.code ?? ""} ${item.message.split("\n")[0]}`.slice(0, 200));
    return `The workspace Problems check found ${result?.diagnostics.length ?? 0} issue(s):\n${lines.join("\n")}\n\nPlease fix them and run the check again.`.slice(0, 2000);
  };

  return <div className="space-y-3">
    <div className="flex items-center gap-2">
      <button type="button" disabled={running} onClick={() => void check()} className="flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-[11px] font-medium hover:bg-zinc-50 disabled:opacity-50 dark:border-white/[0.08] dark:hover:bg-zinc-800">
        {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}{running ? "Checking…" : "Run checks"}
      </button>
      <span className="flex-1 text-[11px] text-zinc-500">{result ? `${errors} error${errors === 1 ? "" : "s"} · ${result.diagnostics.length - errors} warning${result.diagnostics.length - errors === 1 ? "" : "s"} · ${new Date(result.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "tsc --noEmit and a Python syntax check, run in the sandbox"}</span>
      {result && result.diagnostics.length > 0 && <button type="button" onClick={() => onAskDione(askText())} className="flex items-center gap-1 rounded-md border border-violet-400/40 bg-violet-500/10 px-2 py-1 text-[11px] text-violet-700 hover:bg-violet-500/20 dark:text-violet-200"><Sparkles className="h-3 w-3" />Ask Dione to fix</button>}
    </div>
    {error && <p className="flex gap-2 rounded-lg bg-rose-50 p-2.5 text-xs text-rose-700 dark:bg-rose-950/30 dark:text-rose-300"><AlertCircle className="h-4 w-4 shrink-0" />{error}</p>}
    {result?.notes.map((note) => <p key={note} className="text-[11px] text-zinc-500">{note}</p>)}
    {result && !result.diagnostics.length && <p className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="h-4 w-4" />No problems found.</p>}
    {Object.entries(grouped).map(([file, items]) => <section key={file}>
      <h3 className="mb-1 truncate font-mono text-[11px] font-semibold text-zinc-600 dark:text-zinc-300" title={file}>{file} <span className="font-sans font-normal text-zinc-400">({items.length})</span></h3>
      <ul className="space-y-0.5">
        {items.map((item, index) => <li key={`${item.line}:${item.column}:${index}`}>
          <button type="button" onClick={() => onOpen(item.path, item.line, item.column)} title="Open at this line" className="flex w-full items-start gap-2 rounded-md px-2 py-1 text-left text-[11px] hover:bg-zinc-100 dark:hover:bg-zinc-800">
            {item.severity === "error" ? <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />}
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-zinc-700 dark:text-zinc-300">{item.message}</span>
            <span className="shrink-0 font-mono text-[10px] text-zinc-400">{item.code ? `${item.code} ` : ""}{item.line}:{item.column}</span>
          </button>
        </li>)}
      </ul>
    </section>)}
  </div>;
}
