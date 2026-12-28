import type { ChatStreamEvent, ChatSubagentRun } from "@/interface/chat";

const MAX_PROGRESS_LINES = 6;

type SubagentEvent = Extract<ChatStreamEvent, { type: "subagent_plan" | "subagent_start" | "subagent_progress" | "subagent_done" | "subagent_error" }>;

export function isSubagentEvent(event: ChatStreamEvent): event is SubagentEvent {
  return event.type === "subagent_plan"
    || event.type === "subagent_start"
    || event.type === "subagent_progress"
    || event.type === "subagent_done"
    || event.type === "subagent_error";
}

/** Pure reducer shared by the server (persisted meta) and the browser (live card). */
export function applySubagentEvent(runs: ChatSubagentRun[] | undefined, event: SubagentEvent, now = Date.now()): ChatSubagentRun[] {
  const current = runs ?? [];
  if (event.type === "subagent_plan") {
    const known = new Set(current.map((run) => run.id));
    return [...current, ...event.runs.filter((run) => !known.has(run.id)).map((run) => ({ ...run, status: "pending" as const }))];
  }
  if (event.type === "subagent_start") {
    const started: ChatSubagentRun = { id: event.id, role: event.role, goal: event.goal, status: "running", startedAt: now };
    return current.some((run) => run.id === event.id)
      ? current.map((run) => run.id === event.id ? { ...run, ...started, progress: run.progress } : run)
      : [...current, started];
  }
  return current.map((run) => {
    if (run.id !== event.id) return run;
    if (event.type === "subagent_progress") return { ...run, progress: [...(run.progress ?? []), event.message].slice(-MAX_PROGRESS_LINES) };
    if (event.type === "subagent_done") return { ...run, status: "done", summary: event.summary, elapsedMs: event.elapsedMs };
    return { ...run, status: "error", error: event.error, elapsedMs: event.elapsedMs };
  });
}

/** After a reply ends, nothing can still be pending or running. */
export function settleSubagentRuns(runs: ChatSubagentRun[], interrupted: boolean): ChatSubagentRun[] {
  return runs.map((run) => run.status === "pending" || run.status === "running"
    ? { ...run, status: "error", error: interrupted ? "Stopped before this step finished." : "Did not finish." }
    : run);
}
