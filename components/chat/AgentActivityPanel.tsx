"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Network } from "lucide-react";
import type { ChatSubagentHandoff, ChatSubagentRole, ChatSubagentRun } from "@/interface";

const ROLE_STYLE: Record<ChatSubagentRole, { label: string; badge: string; stroke: string; dot: string }> = {
  researcher: { label: "Researcher", badge: "bg-sky-500/15 text-sky-300 ring-sky-400/30", stroke: "#38bdf8", dot: "bg-sky-400" },
  coder: { label: "Coder", badge: "bg-violet-500/15 text-violet-300 ring-violet-400/30", stroke: "#a78bfa", dot: "bg-violet-400" },
  "ui-builder": { label: "UI builder", badge: "bg-fuchsia-500/15 text-fuchsia-300 ring-fuchsia-400/30", stroke: "#e879f9", dot: "bg-fuchsia-400" },
  verifier: { label: "Verifier", badge: "bg-emerald-500/15 text-emerald-300 ring-emerald-400/30", stroke: "#34d399", dot: "bg-emerald-400" },
  critic: { label: "Critic", badge: "bg-amber-500/15 text-amber-300 ring-amber-400/30", stroke: "#fbbf24", dot: "bg-amber-400" },
};

// Fixed geometry keeps the SVG links aligned with the node cards without measuring the DOM.
const NODE_HEIGHT = 58;
const NODE_GAP = 10;
const LINK_WIDTH = 92;
const CORE_X = 26;

function nodeCenterY(index: number) {
  return index * (NODE_HEIGHT + NODE_GAP) + NODE_HEIGHT / 2;
}

function linkPath(coreY: number, targetY: number) {
  const midX = (CORE_X + LINK_WIDTH) / 2;
  return `M ${CORE_X} ${coreY} C ${midX} ${coreY}, ${midX} ${targetY}, ${LINK_WIDTH} ${targetY}`;
}

function formatSeconds(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
}

function checklistMark(status: ChatSubagentRun["status"]) {
  if (status === "done") return "[x]";
  if (status === "running") return "[/]";
  if (status === "error") return "[!]";
  return "[ ]";
}

function speaker(name: ChatSubagentHandoff["from"]) {
  return name === "dione" ? "Dione" : ROLE_STYLE[name].label;
}

function HandoffBubble({ handoff, compact = false }: { handoff: ChatSubagentHandoff; compact?: boolean }) {
  const fromDione = handoff.from === "dione";
  return (
    <p className={`agent-bubble-in flex min-w-0 items-baseline gap-1.5 ${compact ? "text-[10.5px]" : "text-[11px]"}`}>
      <span className={`shrink-0 font-semibold ${fromDione ? "text-violet-300" : "text-zinc-200"}`}>{speaker(handoff.from)} → {speaker(handoff.to)}:</span>
      <span className={`min-w-0 text-zinc-400 ${compact ? "truncate" : ""}`}>{handoff.text}</span>
    </p>
  );
}

function AgentLog({ run }: { run: ChatSubagentRun }) {
  const style = ROLE_STYLE[run.role] ?? ROLE_STYLE.researcher;
  return (
    <div className="space-y-1 border-t border-white/[0.06] px-3 py-2 text-[11px] leading-5 text-zinc-400">
      <p className="flex items-center gap-1.5 text-[10.5px] text-zinc-500">
        <span className={`rounded-md px-1.5 py-px text-[9.5px] font-semibold uppercase tracking-wide ring-1 ${style.badge}`}>{style.label}</span>
        <span className="truncate">{run.goal}</span>
      </p>
      {run.handoffs?.map((item, index) => <HandoffBubble key={`${run.id}-handoff-${index}`} handoff={item} />)}
      {run.progress?.map((line, index) => <p key={`${run.id}-progress-${index}`} className="truncate text-zinc-500">· {line}</p>)}
      {run.summary && <p className="whitespace-pre-wrap text-zinc-300">{run.summary}</p>}
      {run.error && <p className="text-rose-400">{run.error}</p>}
    </div>
  );
}

function AgentNode({ run, now, open, onToggle }: { run: ChatSubagentRun; now: number; open: boolean; onToggle: () => void }) {
  const style = ROLE_STYLE[run.role] ?? ROLE_STYLE.researcher;
  const elapsed = run.elapsedMs ?? (run.status === "running" && run.startedAt && now ? now - run.startedAt : undefined);
  const latest = run.handoffs?.at(-1);
  const notice = run.status === "running" && run.activity === "backoff"
    ? "Rate limited · backing off"
    : run.status === "running" && run.activity === "fallback" ? "On fallback model" : "";
  const hasLog = Boolean(run.progress?.length || run.summary || run.error || run.handoffs?.length);
  return (
    <li
      className={`relative overflow-hidden rounded-xl border bg-white/[0.03] transition-colors ${open ? "border-violet-300/30" : run.status === "running" ? "border-white/15" : run.status === "error" ? "border-rose-400/25" : "border-white/[0.07]"}`}
      style={{ height: NODE_HEIGHT }}
    >
      <button
        type="button"
        onClick={onToggle}
        disabled={!hasLog}
        aria-expanded={hasLog ? open : undefined}
        className="flex h-full w-full min-w-0 flex-col justify-center gap-1 px-2.5 text-left hover:bg-white/[0.02] disabled:cursor-default disabled:hover:bg-transparent"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-[11.5px]">
          <span className={`font-mono text-[10.5px] ${run.status === "done" ? "text-emerald-400" : run.status === "error" ? "text-rose-400" : run.status === "running" ? "text-violet-300" : "text-zinc-500"}`}>{checklistMark(run.status)}</span>
          <span className={`shrink-0 rounded-md px-1.5 py-px text-[9.5px] font-semibold uppercase tracking-wide ring-1 ${style.badge}`}>{style.label}</span>
          <span className={`min-w-0 flex-1 truncate ${run.status === "done" ? "text-zinc-400" : "text-zinc-200"}`}>{run.goal}</span>
          {notice && <span className="shrink-0 rounded-full bg-amber-400/10 px-1.5 py-px text-[9.5px] text-amber-300">{notice}</span>}
          {elapsed !== undefined && <span className="shrink-0 tabular-nums text-[10px] text-zinc-500">{formatSeconds(elapsed)}</span>}
        </span>
        {latest
          ? <HandoffBubble key={`${latest.from}-${latest.at ?? latest.text}`} handoff={latest} compact />
          : <span className="text-[10.5px] text-zinc-500">{run.status === "pending" ? "Queued" : run.progress?.at(-1) ?? "Starting"}</span>}
      </button>
      {run.status === "running" && <span aria-hidden className="agent-progress-bar absolute inset-x-0 bottom-0 h-px" style={{ ["--agent-color" as string]: style.stroke }} />}
    </li>
  );
}

/**
 * Live multi-agent view: Dione's core node, one child node per delegated subagent,
 * animated links while they work, handoff bubbles, timers, and collapsible logs.
 */
export function AgentActivityPanel({ runs, active = false }: { runs: ChatSubagentRun[]; active?: boolean }) {
  const anyRunning = runs.some((run) => run.status === "running" || run.status === "pending");
  const [expanded, setExpanded] = useState(active && anyRunning);
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (!active || !anyRunning) return;
    const first = window.setTimeout(() => setNow(Date.now()), 0);
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(tick);
    };
  }, [active, anyRunning]);

  if (!runs.length) return null;
  const doneCount = runs.filter((run) => run.status === "done").length;
  const failedCount = runs.filter((run) => run.status === "error").length;
  const live = active && anyRunning;
  const height = runs.length * NODE_HEIGHT + (runs.length - 1) * NODE_GAP;
  const coreY = height / 2;
  const openRun = runs.find((run) => run.id === openRunId);

  return (
    <section aria-label="Agent activity" className="w-full max-w-xl rounded-2xl border border-white/10 bg-[#0b0b12]/80 text-zinc-200 shadow-[0_0_0_1px_rgba(255,255,255,0.02)]">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        className="flex h-10 w-full items-center gap-2 rounded-2xl px-3 text-left text-xs transition-colors hover:bg-white/[0.03]"
      >
        <span className="relative flex h-5 w-5 items-center justify-center">
          {live && <span aria-hidden className="agent-core-ping absolute inset-0 rounded-full bg-violet-400/40" />}
          <Network className="relative h-3.5 w-3.5 text-violet-300" />
        </span>
        <span className="min-w-0 flex-1 truncate font-medium">
          {live ? "Dione is coordinating agents" : "Agent plan"} · {doneCount}/{runs.length} done{failedCount ? ` · ${failedCount} failed` : ""}
        </span>
        <span className="flex shrink-0 gap-1" aria-hidden>
          {runs.map((run) => (
            <span key={run.id} className={`h-1.5 w-1.5 rounded-full ${run.status === "done" ? "bg-emerald-400" : run.status === "error" ? "bg-rose-400" : run.status === "running" ? `${(ROLE_STYLE[run.role] ?? ROLE_STYLE.researcher).dot} animate-pulse` : "bg-zinc-600"}`} />
          ))}
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform duration-200 ${expanded ? "rotate-180" : ""}`} />
      </button>

      {expanded && (
        <div className="flex gap-0 border-t border-white/[0.06] px-2 py-3">
          <div className="relative shrink-0" style={{ width: LINK_WIDTH, height }}>
            <svg aria-hidden width={LINK_WIDTH} height={height} className="absolute inset-0 overflow-visible">
              {runs.map((run, index) => {
                const d = linkPath(coreY, nodeCenterY(index));
                const color = (ROLE_STYLE[run.role] ?? ROLE_STYLE.researcher).stroke;
                const state = run.status === "running" && live ? "agent-link-active" : run.status === "done" ? "agent-link-done" : run.status === "error" ? "agent-link-error" : "agent-link-idle";
                return (
                  <g key={run.id}>
                    <path d={d} fill="none" stroke={run.status === "error" ? "#fb7185" : color} strokeWidth={1.6} strokeLinecap="round" className={state} />
                    {run.status === "running" && live && (
                      <circle r={2.6} fill={color} className="agent-link-pulse" style={{ offsetPath: `path("${d}")` }} />
                    )}
                  </g>
                );
              })}
            </svg>
            <div
              className="absolute flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-violet-300/30 bg-gradient-to-br from-violet-500/30 via-indigo-500/20 to-cyan-400/20"
              style={{ left: CORE_X, top: coreY }}
            >
              {live && <span aria-hidden className="agent-core-ring absolute -inset-1.5 rounded-full border border-violet-300/30" />}
              <span className="text-[10px] font-semibold tracking-wide text-white">Dione</span>
            </div>
          </div>
          <ol className="min-w-0 flex-1" style={{ display: "grid", rowGap: NODE_GAP }}>
            {runs.map((run) => (
              <AgentNode key={run.id} run={run} now={now} open={openRunId === run.id} onToggle={() => setOpenRunId(openRunId === run.id ? null : run.id)} />
            ))}
          </ol>
        </div>
      )}
      {expanded && openRun && <AgentLog run={openRun} />}
    </section>
  );
}
