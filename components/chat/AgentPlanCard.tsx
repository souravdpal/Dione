"use client";

import { useEffect, useState } from "react";
import { CheckSquare, ChevronDown, LoaderCircle, Square, SquareX, Users } from "lucide-react";
import type { ChatSubagentRole, ChatSubagentRun } from "@/interface";

const ROLE_LABEL: Record<ChatSubagentRole, string> = {
  researcher: "Researcher",
  coder: "Coder",
  verifier: "Verifier",
  critic: "Critic",
};

function formatSeconds(ms: number) {
  return `${Math.max(0, Math.round(ms / 1000))}s`;
}

function StepIcon({ status }: { status: ChatSubagentRun["status"] }) {
  if (status === "done") return <CheckSquare className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-label="Done" />;
  if (status === "running") return <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-violet-400" aria-label="In progress" />;
  if (status === "error") return <SquareX className="h-3.5 w-3.5 shrink-0 text-rose-400" aria-label="Failed" />;
  return <Square className="h-3.5 w-3.5 shrink-0 text-zinc-500" aria-label="Pending" />;
}

/** Collapsible task plan for delegated subagents: [ ] pending, [/] running, [x] done. */
export function AgentPlanCard({ runs, active = false }: { runs: ChatSubagentRun[]; active?: boolean }) {
  const anyRunning = runs.some((run) => run.status === "running" || run.status === "pending");
  const [expanded, setExpanded] = useState(active && anyRunning);
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (!active || !anyRunning) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [active, anyRunning]);

  if (!runs.length) return null;
  const doneCount = runs.filter((run) => run.status === "done").length;
  const failedCount = runs.filter((run) => run.status === "error").length;
  const headline = active && anyRunning
    ? `Agent activity · ${doneCount}/${runs.length} done`
    : `Task plan · ${doneCount}/${runs.length} done${failedCount ? ` · ${failedCount} failed` : ""}`;

  return (
    <section
      aria-label="Agent activity"
      className="w-fit min-w-[220px] max-w-full rounded-xl border border-black/[0.06] bg-black/[0.02] dark:border-white/[0.06] dark:bg-white/[0.02]"
    >
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        className="flex h-9 w-full items-center gap-2 rounded-xl px-3 text-left text-xs transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
      >
        <Users className={`h-3.5 w-3.5 shrink-0 ${active && anyRunning ? "animate-pulse text-violet-400" : "text-violet-400/90"}`} />
        <span className="min-w-0 flex-1 truncate font-medium text-zinc-700 dark:text-zinc-200">{headline}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform duration-200 ${expanded ? "rotate-180" : ""}`} />
      </button>

      {expanded && (
        <ol className="space-y-1 border-t border-black/[0.05] px-2 py-2 dark:border-white/[0.05]">
          {runs.map((run) => {
            const elapsed = run.elapsedMs ?? (run.status === "running" && run.startedAt && now ? now - run.startedAt : undefined);
            const detail = run.status === "error" ? run.error : run.status === "done" ? run.summary : run.progress?.at(-1);
            const isOpen = openRunId === run.id;
            const hasMore = Boolean(run.summary || run.error || run.progress?.length);
            return (
              <li key={run.id} className="rounded-lg">
                <button
                  type="button"
                  disabled={!hasMore}
                  onClick={() => setOpenRunId(isOpen ? null : run.id)}
                  aria-expanded={hasMore ? isOpen : undefined}
                  className="flex w-full min-w-0 items-start gap-2 rounded-lg px-1.5 py-1 text-left text-[11.5px] hover:bg-black/[0.025] disabled:cursor-default disabled:hover:bg-transparent dark:hover:bg-white/[0.03]"
                >
                  <span className="mt-0.5"><StepIcon status={run.status} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 rounded bg-violet-500/10 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-violet-500 dark:text-violet-300">{ROLE_LABEL[run.role]}</span>
                      <span className={`min-w-0 truncate ${run.status === "done" ? "text-zinc-500 dark:text-zinc-400" : "text-zinc-700 dark:text-zinc-200"}`}>{run.goal}</span>
                    </span>
                    {detail && !isOpen && <span className="mt-0.5 block truncate text-[10.5px] text-zinc-500">{detail}</span>}
                  </span>
                  {elapsed !== undefined && <span className="shrink-0 tabular-nums text-[10.5px] text-zinc-500">{formatSeconds(elapsed)}</span>}
                </button>
                {isOpen && (
                  <div className="ml-7 space-y-1 pb-1.5 pr-2 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">
                    {run.progress?.map((line, index) => <p key={`${run.id}-progress-${index}`} className="truncate">· {line}</p>)}
                    {run.summary && <p className="whitespace-pre-wrap text-zinc-600 dark:text-zinc-300">{run.summary}</p>}
                    {run.error && <p className="text-rose-500 dark:text-rose-400">{run.error}</p>}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
