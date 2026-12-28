"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Sparkles } from "lucide-react";
import type { ChatActivityFeedItem, ChatToolActivity } from "@/interface";

interface ActivityCardProps {
  activityStatus?: string;
  activityFeed?: ChatActivityFeedItem[];
  progressMessages?: string[];
  activity?: ChatToolActivity[];
  active?: boolean;
}

const GENERAL_VERBS = [
  "Thinking…",
  "Crystallizing…",
  "Considering…",
  "Connecting ideas…",
  "Weighing context…",
  "Formulating…",
];

const CODING_VERBS = [
  "Debugging…",
  "Tracing logic…",
  "Inspecting code…",
  "Verifying…",
  "Refining…",
];

const RESEARCH_VERBS = [
  "Searching…",
  "Cross-checking…",
  "Gathering sources…",
  "Synthesizing…",
];

const IMAGE_VERBS = [
  "Looking closely…",
  "Curating visuals…",
  "Matching intent…",
  "Refining picks…",
];

const MEDIA_VERBS = [
  "Tuning in…",
  "Finding tracks…",
  "Checking library…",
];

function pickVerbPool(hint: string): string[] {
  if (/\b(?:shell|terminal|code|bug|debug|error|file|edit|build|test|tsc|lint|workspace|command|python|script)\b/i.test(hint)) {
    return CODING_VERBS;
  }
  if (/\b(?:image|photo|pic|vision|gallery|ocr|wallpaper)\b/i.test(hint)) {
    return IMAGE_VERBS;
  }
  if (/\b(?:music|video|youtube|player|download|song|track|audio)\b/i.test(hint)) {
    return MEDIA_VERBS;
  }
  if (/\b(?:search|web|fetch|source|site|news|research|wiki)\b/i.test(hint)) {
    return RESEARCH_VERBS;
  }
  return GENERAL_VERBS;
}

export function ActivityCard({
  activityStatus,
  activityFeed,
  progressMessages = [],
  activity = [],
  active = false,
}: ActivityCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(0);
  const [verbIndex, setVerbIndex] = useState(0);

  const entries: ChatActivityFeedItem[] = useMemo(
    () =>
      activityFeed?.length
        ? activityFeed
        : [
            ...progressMessages.map((label, index) => ({
              id: `progress-${index}`,
              kind: "progress" as const,
              label,
            })),
            ...activity.map((item) => ({
              id: item.id,
              kind: "tool" as const,
              tool: item.tool,
              label: item.label,
              status: item.status,
            })),
          ],
    [activityFeed, progressMessages, activity],
  );

  const activeEntry = [...entries].reverse().find((entry) => entry.kind === "tool" && entry.status === "running");
  const hint = `${activeEntry?.tool ?? ""} ${activeEntry?.label ?? ""} ${activityStatus ?? ""}`;
  const verbPool = useMemo(() => pickVerbPool(hint), [hint]);

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const rotate = window.setInterval(() => {
      setVerbIndex((prev) => (prev + 1) % verbPool.length);
    }, 2600);
    return () => window.clearInterval(rotate);
  }, [active, verbPool.length]);

  useEffect(() => {
    setVerbIndex(0);
  }, [verbPool]);

  if (!entries.length && !active) return null;

  const compactEntries: Array<{ entry: ChatActivityFeedItem; count: number }> = [];
  for (const entry of entries) {
    const previous = compactEntries[compactEntries.length - 1];
    if (
      previous &&
      previous.entry.kind === entry.kind &&
      previous.entry.label === entry.label &&
      previous.entry.status === entry.status
    ) {
      previous.entry = entry;
      previous.count += 1;
    } else {
      compactEntries.push({ entry, count: 1 });
    }
  }

  const toolCount = entries.filter((entry) => entry.kind === "tool").length;
  const activeVerb = verbPool[verbIndex % verbPool.length] ?? "Thinking…";
  const detailText = active
    ? activeEntry?.label || (activityStatus && !/\bthinking\b/i.test(activityStatus) ? activityStatus : "")
    : toolCount
      ? `${toolCount} ${toolCount === 1 ? "step" : "steps"}`
      : "Done";

  const earliestStart = entries.reduce<number | undefined>((min, entry) => {
    if (!entry.startedAt) return min;
    return min === undefined ? entry.startedAt : Math.min(min, entry.startedAt);
  }, undefined);
  const elapsedSec = active && earliestStart ? Math.max(0, Math.round((now - earliestStart) / 1000)) : 0;

  return (
    <section
      aria-live="polite"
      aria-label={active ? activeVerb : "Thought"}
      className={`w-fit min-w-[200px] max-w-full rounded-xl border transition-all duration-300 ${
        active
          ? "thinking-card-active bg-violet-500/[0.04] dark:bg-violet-500/[0.06]"
          : "border-black/[0.06] bg-black/[0.02] dark:border-white/[0.06] dark:bg-white/[0.02]"
      }`}
    >
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        className="flex h-9 w-full items-center gap-2 rounded-xl px-3 text-left text-xs transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
      >
        {active ? (
          <span className="thinking-orbit shrink-0 items-center justify-center text-violet-500 dark:text-violet-300">
            <Sparkles className="h-3.5 w-3.5" />
          </span>
        ) : (
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-violet-400/90" />
        )}

        <span className="shrink-0 font-medium">
          {active ? (
            <span key={activeVerb} className="thinking-word-enter thinking-shimmer">
              {activeVerb}
            </span>
          ) : (
            <span className="text-zinc-700 dark:text-zinc-200">Thought</span>
          )}
        </span>

        {active && (
          <span className="inline-flex shrink-0 items-center gap-0.5" aria-hidden="true">
            <span className="thinking-wave-dot h-1 w-1 rounded-full bg-violet-400" style={{ animationDelay: "0ms" }} />
            <span className="thinking-wave-dot h-1 w-1 rounded-full bg-indigo-400" style={{ animationDelay: "160ms" }} />
            <span className="thinking-wave-dot h-1 w-1 rounded-full bg-violet-300" style={{ animationDelay: "320ms" }} />
          </span>
        )}

        {detailText && (
          <span className="min-w-0 flex-1 truncate text-zinc-500 dark:text-zinc-400">
            {detailText}
          </span>
        )}

        {active && elapsedSec > 0 && (
          <span className="shrink-0 tabular-nums text-[10.5px] text-zinc-400 dark:text-zinc-500">
            {elapsedSec}s
          </span>
        )}

        {compactEntries.length > 0 && (
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform duration-200 ${
              expanded ? "rotate-180" : ""
            }`}
          />
        )}
      </button>

      {expanded && compactEntries.length > 0 && (
        <ol className="space-y-1 border-t border-black/[0.05] px-3 py-2 dark:border-white/[0.05]">
          {compactEntries.slice(-8).map(({ entry, count }) => {
            const isRunning = entry.kind === "tool" && entry.status === "running";
            const isError = entry.kind === "tool" && entry.status === "error";
            const seconds = Math.round(
              (entry.elapsedMs ?? (isRunning && entry.startedAt ? now - entry.startedAt : 0)) / 1000,
            );
            return (
              <li
                key={entry.id}
                className="agent-note flex min-w-0 items-center gap-2 text-[11.5px] text-zinc-500 dark:text-zinc-400"
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    isError ? "bg-rose-400" : isRunning ? "animate-pulse bg-violet-400" : "bg-emerald-400/80"
                  }`}
                />
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                {entry.kind === "tool" && (
                  <span className="shrink-0 tabular-nums text-[10.5px] text-zinc-500">
                    {seconds}s
                  </span>
                )}
                {count > 1 && <span className="shrink-0 text-[10.5px] tabular-nums">×{count}</span>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
