"use client";

import { useEffect, useRef, useState, type ComponentType, type RefObject } from "react";
import { AlertTriangle, BookOpen, Check, ChevronDown, Code2, Eye, FileCode2, Globe, Palette, Search, ShieldCheck, Terminal, Wrench, X } from "lucide-react";
import { DioneAvatar, type AvatarState } from "@/components/brand/DioneAvatar";
import type { ChatActivityFeedItem, ChatSubagentRole, ChatSubagentRun } from "@/interface/chat";

type IconType = ComponentType<{ className?: string; strokeWidth?: number }>;

export const ROLE_META: Record<ChatSubagentRole, { label: string; color: string; Icon: IconType }> = {
  researcher: { label: "Researcher", color: "#80bdd4", Icon: Search },
  coder: { label: "Coder", color: "#ac9bd3", Icon: Code2 },
  "ui-builder": { label: "UI builder", color: "#c291d0", Icon: Palette },
  verifier: { label: "Verifier", color: "#7fb9a5", Icon: ShieldCheck },
  critic: { label: "Critic", color: "#d2ba7a", Icon: Eye },
};

export type ToolKind = "command" | "learning" | "search" | "files" | "tool";
export const TOOL_META: Record<ToolKind, { label: string; color: string; Icon: IconType }> = {
  command: { label: "Command", color: "#34d399", Icon: Terminal },
  learning: { label: "Learning", color: "#fb7185", Icon: BookOpen },
  search: { label: "Search", color: "#38bdf8", Icon: Globe },
  files: { label: "Files", color: "#67e8f9", Icon: FileCode2 },
  tool: { label: "Tool", color: "#a88cff", Icon: Wrench },
};

export function toolKind(entry: Pick<ChatActivityFeedItem, "tool" | "label">): ToolKind {
  const raw = `${entry.tool ?? ""} ${entry.label ?? ""}`.toLowerCase();
  if (/shell|terminal|command|exec|bash|python|run_pc|running on your pc|process/.test(raw)) return "command";
  if (/youtube|transcript|caption|learning/.test(raw)) return "learning";
  if (/search|web|image|vision|browse|fetch|news|music|video/.test(raw)) return "search";
  if (/file|workspace|read|write|edit|diff|git|folder/.test(raw)) return "files";
  return "tool";
}

/** Tool calls Dione made herself; the delegation call is drawn as the worker stage instead. */
export function visibleToolEntries(feed: ChatActivityFeedItem[] | undefined) {
  return (feed ?? []).filter((entry) => entry.kind === "tool" && entry.tool !== "delegate_subagents");
}

const prettyTool = (name: string) => name.replace(/^skill_/, "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
const clip = (text: string, max = 90) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function workerToolActivity(tool: string) {
  const name = prettyTool(tool).toLowerCase();
  if (/youtube|transcript|caption/.test(name)) return "reading YouTube captions";
  if (/web search|search text|search images|fetch site/.test(name)) return "searching the web";
  if (/run shell|run command/.test(name)) return "running a workspace command";
  if (/read file|list file|inspect code/.test(name)) return "checking workspace files";
  if (/verify|critic/.test(name)) return "checking the result";
  return `working with ${prettyTool(tool)}`;
}

function workerDoing(run: ChatSubagentRun) {
  if (run.status === "pending") return "waiting for a free spot";
  if (run.status === "error") return run.error ? `stopped: ${clip(run.error, 70)}` : "didn't finish";
  if (run.status === "done") {
    const back = [...(run.handoffs ?? [])].reverse().find((handoff) => handoff.to === "dione")?.text;
    return back ? `back: ${back}` : "back";
  }
  if (run.activity === "backoff") return "waiting out a rate limit";
  if (run.activity === "fallback") return "on the fallback model";
  if (run.tool) return workerToolActivity(run.tool);
  const line = (run.progress?.at(-1) ?? "starting").replace(/\.$/, "");
  return line.charAt(0).toLowerCase() + line.slice(1);
}

/** What Dione says about her workers, built only from their real events. */
export function dioneSays(runs: ChatSubagentRun[], live: boolean, writing: boolean): string {
  const name = (run: ChatSubagentRun) => ROLE_META[run.role]?.label ?? run.role;
  const uniqueName = (run: ChatSubagentRun) => runs.filter((item) => item.role === run.role).length > 1
    ? `${name(run)} · ${clip(run.goal, 42)}`
    : name(run);
  const running = runs.filter((run) => run.status === "running");
  const pending = runs.filter((run) => run.status === "pending");
  if (live && running.length === 0 && pending.length === runs.length) {
    return runs.length > 1 && runs.every((run) => run.role === "researcher")
      ? `I'm starting one researcher for each subject: ${runs.map((run) => clip(run.goal, 42)).join("; ")}.`
      : `I'm starting ${runs.map(uniqueName).join(", ")}.`;
  }
  if (live && running.length) {
    const lines = running.map((run) => `${uniqueName(run)} is ${workerDoing(run)}`);
    const wait = pending.length ? ` ${pending.map(uniqueName).join(" and ")} ${pending.length === 1 ? "is" : "are"} next.` : "";
    return `${lines.join(". ")}.${wait}`;
  }
  if (live) return writing ? "They're back. I'm writing the answer from what they found." : "They're back. I'm reading what they found.";
  const failed = runs.filter((run) => run.status === "error");
  const issues = runs.reduce((count, run) => count + (run.issues?.length ?? 0), 0);
  const back = runs.filter((run) => run.status === "done").map(name);
  if (failed.length && !back.length) return `${failed.map(name).join(" and ")} didn't finish.`;
  let text = back.length ? `${back.join(", ")} came back.` : "The workers finished.";
  if (failed.length) text += ` ${failed.map(name).join(" and ")} didn't finish.`;
  if (issues) text += ` ${issues} ${issues === 1 ? "issue" : "issues"} flagged.`;
  return text;
}
const seconds = (ms: number) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${Math.max(0, Math.round(ms / 1000))}s`);

function useTicker(enabled: boolean) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [enabled]);
  return now;
}

function runFraction(run: ChatSubagentRun) {
  if (run.status === "done" || run.status === "error") return 1;
  if (run.status === "pending" || !run.maxSteps) return 0;
  const step = Math.max(1, run.step ?? 1);
  return Math.min(0.94, Math.max(0.06, (step - (run.tool ? 0.45 : 0.75)) / run.maxSteps));
}

function laneState(run: ChatSubagentRun) {
  if (run.status === "pending") return { text: "Queued", tone: "text-zinc-500" };
  if (run.status === "done") return { text: "Done", tone: "text-emerald-300" };
  if (run.status === "error") return { text: "Didn't finish", tone: "text-rose-300" };
  if (run.activity === "backoff") return { text: "Waiting on rate limit", tone: "text-amber-300" };
  if (run.activity === "fallback") return { text: "On fallback model", tone: "text-amber-200" };
  return { text: run.maxSteps ? `Step ${Math.max(1, run.step ?? 1)}/${run.maxSteps}` : "Working", tone: "text-zinc-300" };
}

function WorkerLane({ run, index, live, now, hub }: { run: ChatSubagentRun; index: number; live: boolean; now: number; hub: RefObject<HTMLSpanElement | null> }) {
  const [open, setOpen] = useState(false);
  const meta = ROLE_META[run.role] ?? ROLE_META.researcher;
  const state = laneState(run);
  const running = run.status === "running";
  const elapsed = run.elapsedMs ?? (running && run.startedAt && now ? now - run.startedAt : 0);
  const returned = [...(run.handoffs ?? [])].reverse().find((handoff) => handoff.to === "dione")?.text;
  const line = run.status === "error"
    ? run.error ?? "Stopped before returning a result."
    : run.status === "done"
      ? returned ?? "Returned its result to Dione"
      : run.status === "pending"
        ? "Waiting for a free lane"
        : run.progress?.at(-1) ?? "Getting started";
  const color = run.status === "error" ? "#fb7185" : meta.color;
  const hasDetails = Boolean(run.summary || run.issues?.length || run.progress?.length || run.error);

  // Measured on mount so the handoff orb flies along the branch and up the trunk into Dione.
  const aimAtHub = (orb: HTMLSpanElement | null) => {
    const target = hub.current;
    if (!orb || !target) return;
    const from = orb.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    orb.style.setProperty("--hx", `${to.left + to.width / 2 - (from.left + from.width / 2)}px`);
    orb.style.setProperty("--hy", `${to.top + to.height / 2 - (from.top + from.height / 2)}px`);
  };

  return (
    <li
      className={`worker-lane relative ${live ? "worker-lane-spawn" : ""}`}
      data-status={run.status}
      style={{ ["--c" as string]: color, ["--i" as string]: index }}
    >
      <span aria-hidden="true" className={`worker-branch ${running ? "worker-branch-live" : ""}`} />
      {live && run.status === "done" && <span aria-hidden="true" ref={aimAtHub} className="worker-handoff-orb" />}
      <div className={`worker-card rounded-xl border bg-white/70 dark:bg-[#12111b]/80 ${running ? "worker-card-live border-[color:var(--c)]/20" : run.status === "error" ? "border-rose-400/20" : "border-black/[.06] dark:border-white/[.06]"}`}>
        <button
          type="button"
          onClick={() => hasDetails && setOpen((value) => !value)}
          aria-expanded={hasDetails ? open : undefined}
          className={`flex w-full min-w-0 items-start gap-2.5 px-2.5 pb-2 pt-2 text-left ${hasDetails ? "cursor-pointer" : "cursor-default"}`}
        >
          <span className="worker-agent-orb relative mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg" style={{ color, backgroundColor: `${color}12` }}>
            <meta.Icon className="relative h-4 w-4" strokeWidth={1.8} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="text-[14px] font-semibold tracking-tight" style={{ color }}>{meta.label}</span>
              <span className={`text-[11.5px] font-medium ${state.tone}`}>{state.text}</span>
              {run.confidence && run.status === "done" && <span className="text-[10px] text-zinc-500">{run.confidence} confidence</span>}
              <span className="ml-auto shrink-0 tabular-nums text-[10.5px] text-zinc-500">{elapsed ? seconds(elapsed) : ""}</span>
              {hasDetails && <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform ${open ? "rotate-180" : ""}`} />}
            </span>
            <span className="mt-0.5 block truncate text-[12.5px] text-zinc-600 dark:text-zinc-400" title={run.goal}>{run.goal}</span>
            <span className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[12.5px]">
              {running && run.tool && (
                <span className="worker-tool-pill inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 font-medium text-[11px]" style={{ color, backgroundColor: `${color}17` }}>
                  <meta.Icon className="h-3.5 w-3.5" strokeWidth={2.2} />
                  {workerToolActivity(run.tool)}
                </span>
              )}
              <span key={line} className={`min-w-0 truncate ${running ? "worker-line-in text-zinc-700 dark:text-zinc-300" : run.status === "error" ? "text-rose-600 dark:text-rose-300/90" : "text-zinc-500"}`}>
                {run.status === "done" && <span className="text-zinc-400">→ Dione: </span>}
                {line}
              </span>
            </span>
          </span>
        </button>
        <span aria-hidden="true" className="worker-progress mx-3 mb-2 block h-[2px] overflow-hidden rounded-full bg-black/[.05] dark:bg-white/[.06]">
          <span className={`worker-progress-fill block h-full rounded-full ${running && !run.maxSteps ? "worker-progress-indeterminate" : ""}`} style={{ transform: `scaleX(${running && !run.maxSteps ? 1 : runFraction(run)})`, backgroundColor: color }} />
        </span>
        {open && hasDetails && (
          <div className="worker-details space-y-2 border-t border-black/[.05] px-3 py-2.5 text-[12px] leading-relaxed text-zinc-700 dark:border-white/[.06] dark:text-zinc-300">
            {run.summary && <p>{run.summary}</p>}
            {run.error && <p className="text-rose-600 dark:text-rose-300">{run.error}</p>}
            {Boolean(run.issues?.length) && (
              <ul className="space-y-1">
                {run.issues!.map((issue) => (
                  <li key={issue} className="flex gap-1.5 text-amber-700 dark:text-amber-200/90">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {issue}
                  </li>
                ))}
              </ul>
            )}
            {Boolean(run.progress?.length) && (
              <ol className="space-y-0.5 border-l border-black/10 pl-2.5 text-[11px] text-zinc-500 dark:border-white/10">
                {run.progress!.map((step, i) => <li key={`${i}-${step}`}>{step}</li>)}
              </ol>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

function WorkerStage({ messageId, runs, live, writing, defaultOpen, onOpenActions }: { messageId: string; runs: ChatSubagentRun[]; live: boolean; writing: boolean; defaultOpen: boolean; onOpenActions?: () => void }) {
  const [openOverride, setOpenOverride] = useState<boolean | null>(null);
  const open = openOverride ?? (live || defaultOpen);
  const hub = useRef<HTMLSpanElement | null>(null);
  const hubButton = useRef<HTMLButtonElement | null>(null);
  const speechBubble = useRef<HTMLSpanElement | null>(null);
  const running = runs.filter((run) => run.status === "running").length;
  const queued = runs.filter((run) => run.status === "pending").length;
  const done = runs.filter((run) => run.status === "done");
  const failed = runs.filter((run) => run.status === "error").length;
  const now = useTicker(live && running > 0);
  const total = runs.reduce((max, run) => Math.max(max, run.elapsedMs ?? 0), 0);

  useEffect(() => {
    if (!live || !hubButton.current || !speechBubble.current) return;
    const source = hubButton.current.getBoundingClientRect();
    const target = speechBubble.current.getBoundingClientRect();
    hubButton.current.style.setProperty("--touch-x", `${target.left - source.left - source.width / 2 + 8}px`);
    hubButton.current.style.setProperty("--touch-y", `${target.top + Math.min(18, target.height / 2) - source.top - source.height / 2}px`);
  }, [live, messageId, runs.length]);

  const speech = dioneSays(runs, live, writing);
  const hubState: AvatarState = running || (queued && live) ? "tool" : live ? (writing ? "streaming" : "thinking") : failed ? "idle" : "happy";
  const roster = (
    <span className="mt-1 flex flex-wrap items-center gap-1">
      {runs.map((run) => {
        const meta = ROLE_META[run.role] ?? ROLE_META.researcher;
        const settled = run.status === "done" || run.status === "error";
        return (
          <span
            key={run.id}
            className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[11px] font-medium ${settled && live ? "worker-chip-pop" : ""}`}
            style={{ color: run.status === "error" ? "#fb7185" : meta.color, backgroundColor: `${run.status === "error" ? "#fb7185" : meta.color}${settled ? "22" : "10"}`, opacity: run.status === "pending" ? 0.55 : 1 }}
          >
            <meta.Icon className="h-3.5 w-3.5" strokeWidth={2.1} />
            {meta.label}
            {run.status === "done" && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
            {run.status === "error" && <X className="h-2.5 w-2.5" strokeWidth={3} />}
            {run.status === "running" && <span className="worker-tool-dot h-1 w-1 rounded-full" style={{ backgroundColor: meta.color }} />}
          </span>
        );
      })}
      {failed > 0 && !live && <span className="text-[10px] text-rose-400">{failed} didn&apos;t finish</span>}
      {!live && total > 0 && <span className="text-[10px] text-zinc-500">{seconds(total)}</span>}
    </span>
  );

  return (
    <section id={`dione-stage-${messageId}`} aria-label="Dione and her workers" aria-live="polite" className="worker-stage relative mb-3 max-w-[660px] scroll-mt-24">
      <div className="flex w-full min-w-0 items-start gap-2.5">
        <button
          type="button"
          ref={hubButton}
          onClick={() => (onOpenActions ? onOpenActions() : setOpenOverride(!open))}
          aria-label={onOpenActions ? "Open Dione's actions" : open ? "Hide the workers" : "Show the workers"}
          className={`worker-hub relative mt-0.5 grid h-12 w-12 shrink-0 place-items-center rounded-full ${live ? "worker-hub-arrive" : ""}`}
        >
          <span ref={hub} id={`dione-hub-${messageId}`} className="grid place-items-center">
            <DioneAvatar state={hubState} size={46} animated={live} alive={false} />
          </span>
          {live && done.length > 0 && <span key={done.length} aria-hidden="true" className="worker-hub-catch absolute inset-0 rounded-full" />}
        </button>
        <button
          type="button"
          onClick={() => setOpenOverride(!open)}
          aria-expanded={open}
          className="min-w-0 flex-1 rounded-xl text-left"
        >
            <span ref={speechBubble} className={`worker-speech relative block rounded-2xl rounded-tl-md border border-violet-300/20 bg-violet-500/[.06] px-3 py-2 ${live ? "worker-speech-spawn" : ""}`}>
            <span className="block text-[11px] font-semibold text-violet-200">Dione · {runs.length} agent {runs.length === 1 ? "lane" : "lanes"}</span>
            <span key={speech} className="worker-line-in mt-0.5 block text-[14px] leading-snug text-zinc-700 dark:text-zinc-100">{speech}</span>
          </span>
          {roster}
        </button>
        <button type="button" onClick={() => setOpenOverride(!open)} aria-label={open ? "Hide the workers" : "Show the workers"} className="mt-2 shrink-0 rounded-md p-1 text-zinc-500 hover:text-zinc-200">
          <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </div>

      {open && (
        <ol className="worker-lanes relative mt-2 space-y-2">
          <span aria-hidden="true" className={`worker-trunk ${running ? "worker-trunk-live" : ""}`} />
          {runs.map((run, index) => <WorkerLane key={run.id} run={run} index={index} live={live} now={now} hub={hub} />)}
        </ol>
      )}
    </section>
  );
}

function compact(entries: ChatActivityFeedItem[]) {
  const out: Array<{ entry: ChatActivityFeedItem; count: number }> = [];
  for (const entry of entries) {
    const previous = out.at(-1);
    if (previous && previous.entry.label === entry.label && previous.entry.status === entry.status) {
      previous.entry = entry;
      previous.count += 1;
    } else out.push({ entry, count: 1 });
  }
  return out;
}

function ToolRuns({ entries, live }: { entries: ChatActivityFeedItem[]; live: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const runningEntries = entries.filter((entry) => entry.status === "running");
  const now = useTicker(live && runningEntries.length > 0);
  const failed = entries.filter((entry) => entry.status === "error").length;
  const rows = compact(entries);
  const repeats = entries.length - rows.length;
  const showList = expanded || (live && runningEntries.length > 0);
  const listed = expanded ? rows.slice(-10) : rows.filter(({ entry }) => entry.status === "running").slice(-3);
  const totalMs = entries.reduce((sum, entry) => sum + (entry.elapsedMs ?? 0), 0);
  const current = runningEntries.at(-1);
  const currentKind = current ? toolKind(current) : null;
  const currentMeta = currentKind ? TOOL_META[currentKind] : null;
  const actionText = currentKind === "command" ? "is running a command"
    : currentKind === "learning" ? "is learning from YouTube"
      : currentKind === "search" ? "is searching the web"
        : currentKind === "files" ? "is checking files"
          : "is working";
  const ActiveIcon = currentMeta?.Icon;

  return (
    <section aria-label="Dione's live work" aria-live="polite" className="mb-2.5 max-w-[660px]">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={showList}
        className={`inline-flex w-full max-w-[620px] items-center gap-3 rounded-2xl border px-3 py-2.5 text-left transition-colors ${current && live ? "tool-runs-live border-violet-400/25 bg-violet-500/[.05]" : "border-black/[.06] bg-black/[.02] hover:bg-black/[.04] dark:border-white/[.06] dark:bg-white/[.02] dark:hover:bg-white/[.04]"}`}
      >
        <span className="relative grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/[.06] bg-white/[.03]">
          <DioneAvatar state={current && live ? "tool" : "happy"} size={25} animated={Boolean(current && live)} alive={false} />
          {ActiveIcon && current && live && <span className="absolute -bottom-1 -right-1 grid h-4 w-4 place-items-center rounded-full ring-1 ring-[#0b0a11]" style={{ color: currentMeta?.color, backgroundColor: `${currentMeta?.color}24` }}><ActiveIcon className="h-2.5 w-2.5" strokeWidth={2} /></span>}
        </span>
        {current && live ? (
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 text-[13px] font-semibold text-zinc-800 dark:text-zinc-100"><span className="thinking-shimmer">Dione {actionText}</span><span className="worker-tool-dot inline-block h-1.5 w-1.5 rounded-full bg-violet-300" /></span>
            <span className="mt-0.5 block truncate text-[12.5px] text-zinc-600 dark:text-zinc-300">{current.label}</span>
          </span>
        ) : (
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-semibold text-zinc-800 dark:text-zinc-100">Dione&apos;s tool activity</span>
            <span className="mt-0.5 block truncate text-[12px] text-zinc-600 dark:text-zinc-300">{rows.length} {rows.length === 1 ? "action group" : "action groups"}{repeats ? ` · ${repeats} repeats` : ""}{totalMs >= 1000 ? ` · ${seconds(totalMs)}` : ""}{failed ? <span className="text-rose-500 dark:text-rose-300"> · {failed} failed</span> : null}</span>
          </span>
        )}
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform ${showList ? "rotate-180" : ""}`} />
      </button>
      {showList && listed.length > 0 && (
        <ol className="mt-1.5 space-y-1">
          {listed.map(({ entry, count }) => {
            const kind = toolKind(entry);
            const meta = TOOL_META[kind];
            const running = entry.status === "running";
            const error = entry.status === "error";
            const ms = entry.elapsedMs ?? (running && entry.startedAt && now ? now - entry.startedAt : 0);
            return (
              <li key={entry.id} className={`tool-row relative flex min-w-0 items-center gap-2.5 overflow-hidden rounded-xl px-2.5 py-2 text-[12.5px] ${running && live ? "tool-row-live bg-white/60 dark:bg-white/[.03]" : ""}`} style={{ ["--c" as string]: error ? "#fb7185" : meta.color }}>
                <span className={`tool-icon relative grid h-7 w-7 shrink-0 place-items-center rounded-lg ${running && live ? `tool-icon-${kind}` : ""}`} style={{ color: error ? "#fb7185" : meta.color, backgroundColor: `${error ? "#fb7185" : meta.color}1c` }}>
                  {error ? <X className="h-4 w-4" strokeWidth={2.6} /> : !running ? <Check className="h-4 w-4" strokeWidth={2.6} /> : <meta.Icon className="h-4 w-4" strokeWidth={2.2} />}
                </span>
                <span className={`min-w-0 flex-1 truncate ${error ? "text-rose-600 dark:text-rose-300" : running ? "text-zinc-800 dark:text-zinc-100" : "text-zinc-500 dark:text-zinc-400"}`}>{entry.label}</span>
                {count > 1 && <span className="shrink-0 text-[10px] tabular-nums text-zinc-500">×{count}</span>}
                {ms > 0 && <span className="shrink-0 text-[10px] tabular-nums text-zinc-500">{seconds(ms)}</span>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/**
 * Live view of the work behind one reply: Dione's subagent workers as parallel lanes
 * (spawned from her hub, handing results back to it) and the tools she ran herself.
 */
export function InlineWorkerCrew({ messageId, runs, feed, live, writing, defaultOpen, onOpenActions }: {
  messageId: string;
  runs?: ChatSubagentRun[];
  feed?: ChatActivityFeedItem[];
  /** This reply is still being produced. */
  live: boolean;
  /** The reply text has started arriving. */
  writing: boolean;
  /** Expand finished stages, e.g. on the latest reply. */
  defaultOpen: boolean;
  /** Clicking Dione's hub opens her actions (Stop, Jump, fixes). */
  onOpenActions?: () => void;
}) {
  const tools = visibleToolEntries(feed);
  if (!runs?.length && !tools.length) return null;
  return (
    <>
      {Boolean(runs?.length) && <WorkerStage messageId={messageId} runs={runs!} live={live} writing={writing} defaultOpen={defaultOpen} onOpenActions={onOpenActions} />}
      {tools.length > 0 && <ToolRuns entries={tools} live={live} />}
    </>
  );
}
