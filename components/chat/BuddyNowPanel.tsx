"use client";

import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowDownToLine, ExternalLink, Info, Play, Square, SquareTerminal, XCircle } from "lucide-react";
import type { WorkspaceProcess } from "@/interface/workspace";
import { ROLE_META, TOOL_META, toolKind, visibleToolEntries } from "./InlineWorkerCrew";
import type { BuddyAction, ReplyReview } from "./buddy-reactions";
import type { Message } from "./types";

const NOTE_STYLE = {
  error: { Icon: XCircle, tone: "text-rose-300", ring: "border-rose-400/20 bg-rose-500/[.06]" },
  warn: { Icon: AlertTriangle, tone: "text-amber-300", ring: "border-amber-400/20 bg-amber-500/[.06]" },
  info: { Icon: Info, tone: "text-cyan-300", ring: "border-cyan-400/15 bg-cyan-500/[.05]" },
} as const;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="dione-buddy-msg space-y-1.5">
      <h3 className="px-0.5 text-[10px] font-semibold uppercase tracking-[.14em] text-zinc-500">{title}</h3>
      {children}
    </section>
  );
}

function RowButton({ label, onClick, children, danger }: { label: string; onClick: () => void; children: ReactNode; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`grid h-6 w-6 shrink-0 place-items-center rounded-md border transition ${danger ? "border-rose-400/25 text-rose-300 hover:bg-rose-500/15" : "border-white/10 text-zinc-300 hover:bg-white/10 hover:text-white"}`}
    >
      {children}
    </button>
  );
}

/**
 * The top of the floating Dione's chat panel: what is running right now (with stop and jump),
 * what looked wrong in the last reply, and one-tap next steps. Mounted only while the panel is open.
 */
export function BuddyNowPanel({ conversationId, message, turnActive, review, onStop, onJump, onAction, onOpenTerminal }: {
  conversationId: string;
  message?: Message;
  turnActive: boolean;
  review: ReplyReview;
  onStop: () => void;
  onJump: (elementId: string) => void;
  onAction: (action: BuddyAction) => void;
  onOpenTerminal: () => void;
}) {
  const [processes, setProcesses] = useState<WorkspaceProcess[]>([]);
  const [stopping, setStopping] = useState<string | null>(null);

  useEffect(() => {
    if (!conversationId) return;
    let cancelled = false;
    const load = async () => {
      if (document.hidden) return;
      const response = await fetch(`/api/workspace/processes?conversationId=${encodeURIComponent(conversationId)}`, { cache: "no-store" }).catch(() => null);
      const data = response?.ok ? await response.json().catch(() => null) as { processes?: WorkspaceProcess[] } | null : null;
      if (!cancelled && data) setProcesses(Array.isArray(data.processes) ? data.processes : []);
    };
    const first = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => void load(), 4000);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [conversationId]);

  const stopProcess = async (logName: string) => {
    setStopping(logName);
    const response = await fetch("/api/workspace/processes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId, logName }),
    }).catch(() => null);
    if (response?.ok) setProcesses((prev) => prev.filter((item) => item.log !== logName));
    setStopping(null);
  };

  const live = turnActive && message;
  const runs = live ? (message.subagents ?? []).filter((run) => run.status === "running" || run.status === "pending") : [];
  const tools = live ? visibleToolEntries(message.activityFeed).filter((entry) => entry.status === "running") : [];
  const messageAnchor = message ? `chat-message-${message.id}` : "";
  const stageAnchor = message ? `dione-stage-${message.id}` : "";
  const nothingRunning = !live && !processes.length;

  return (
    <div className="space-y-3.5">
      <Section title="Right now">
        {nothingRunning ? (
          <p className="rounded-xl border border-white/[.07] bg-white/[.02] px-3 py-2 text-[11.5px] text-zinc-400">
            Nothing is running. When I use tools, send out workers, or start a program, it shows up here so you can stop it or jump to it.
          </p>
        ) : (
          <ul className="space-y-1">
            {live && (
              <li className="flex items-center gap-2 rounded-xl border border-violet-400/20 bg-violet-500/[.07] px-2.5 py-1.5 text-[11.5px]">
                <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-violet-300" />
                <span className="min-w-0 flex-1 truncate text-zinc-100">{message.content.trim() ? "Writing the reply" : message.activityStatus || "Working on your message"}</span>
                <RowButton label="Jump to the reply" onClick={() => onJump(messageAnchor)}><ArrowDownToLine className="h-3 w-3" /></RowButton>
                <RowButton label="Stop the reply" onClick={onStop} danger><Square className="h-2.5 w-2.5 fill-current" /></RowButton>
              </li>
            )}
            {runs.map((run) => {
              const meta = ROLE_META[run.role] ?? ROLE_META.researcher;
              return (
                <li key={run.id} className="flex items-center gap-2 rounded-xl border border-white/[.07] bg-white/[.03] px-2.5 py-1.5 text-[11.5px]">
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full" style={{ color: meta.color, backgroundColor: `${meta.color}22` }}><meta.Icon className="h-3 w-3" /></span>
                  <span className="min-w-0 flex-1 truncate text-zinc-300">
                    <span className="font-medium" style={{ color: meta.color }}>{meta.label}</span> · {run.status === "pending" ? "queued" : run.progress?.at(-1) ?? "starting"}
                  </span>
                  <RowButton label={`Show the ${meta.label.toLowerCase()}`} onClick={() => onJump(stageAnchor)}><ArrowDownToLine className="h-3 w-3" /></RowButton>
                </li>
              );
            })}
            {tools.map((entry) => {
              const meta = TOOL_META[toolKind(entry)];
              return (
                <li key={entry.id} className="flex items-center gap-2 rounded-xl border border-white/[.07] bg-white/[.03] px-2.5 py-1.5 text-[11.5px]">
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-md" style={{ color: meta.color, backgroundColor: `${meta.color}22` }}><meta.Icon className="h-3 w-3" /></span>
                  <span className="min-w-0 flex-1 truncate text-zinc-300">{entry.label}</span>
                  <RowButton label="Jump to it" onClick={() => onJump(messageAnchor)}><ArrowDownToLine className="h-3 w-3" /></RowButton>
                </li>
              );
            })}
            {processes.map((process) => (
              <li key={process.log} className="flex items-center gap-2 rounded-xl border border-emerald-400/15 bg-emerald-500/[.05] px-2.5 py-1.5 text-[11.5px]">
                <span className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-emerald-500/15 text-emerald-300"><Play className="h-3 w-3 fill-current" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-[11px] text-zinc-200" title={process.command}>{process.command}</span>
                  <span className="block truncate text-[10px] text-zinc-500">{process.server ? "Server" : process.gui ? "Desktop window" : "Background program"} · keeps running</span>
                </span>
                {process.urls?.[0] && (
                  <a href={process.urls[0]} target="_blank" rel="noreferrer" title={`Open ${process.urls[0]}`} aria-label={`Open ${process.urls[0]}`} className="grid h-6 w-6 shrink-0 place-items-center rounded-md border border-white/10 text-zinc-300 transition hover:bg-white/10 hover:text-white">
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                <RowButton label="Open in the terminal" onClick={onOpenTerminal}><SquareTerminal className="h-3 w-3" /></RowButton>
                <RowButton label="Stop this program" onClick={() => void stopProcess(process.log)} danger>
                  <Square className={`h-2.5 w-2.5 fill-current ${stopping === process.log ? "animate-pulse" : ""}`} />
                </RowButton>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {message && !turnActive && (
        <Section title="Last reply">
          {review.notes.length ? (
            <ul className="space-y-1">
              {review.notes.map((note) => {
                const style = NOTE_STYLE[note.tone];
                return (
                  <li key={note.id} className={`rounded-xl border px-2.5 py-2 text-[11.5px] ${style.ring}`}>
                    <span className="flex gap-2">
                      <style.Icon className={`mt-px h-3.5 w-3.5 shrink-0 ${style.tone}`} />
                      <span className="min-w-0 flex-1 text-zinc-200">{note.text}</span>
                    </span>
                    {note.action && (
                      <button type="button" onClick={() => onAction(note.action!)} className="ml-5.5 mt-1.5 rounded-lg bg-white/10 px-2 py-0.5 text-[11px] font-medium text-white transition hover:bg-white/20">
                        {note.action.label}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-0.5 text-[11.5px] text-zinc-400">Nothing looked off: no failed steps, unfinished workers, or flagged issues.</p>
          )}
          {review.actions.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {review.actions.map((action) => (
                <button key={action.label} type="button" onClick={() => onAction(action)} className="rounded-xl border border-violet-400/25 bg-violet-500/10 px-2.5 py-1 text-[11px] text-violet-100 transition hover:-translate-y-px hover:bg-violet-500/20">
                  {action.label}
                </button>
              ))}
            </div>
          )}
        </Section>
      )}
    </div>
  );
}
