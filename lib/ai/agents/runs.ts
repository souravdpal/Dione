import type { ChatStreamEvent, ChatSubagentRun } from "@/interface/chat";

const MAX_PROGRESS_LINES = 6;
const MAX_HANDOFFS = 8;

type SubagentEvent = Extract<ChatStreamEvent, { type: "subagent_plan" | "subagent_spawn" | "subagent_status" | "subagent_message" | "subagent_done" | "subagent_error" }>;

export function isSubagentEvent(event: ChatStreamEvent): event is SubagentEvent {
  return event.type === "subagent_plan"
    || event.type === "subagent_spawn"
    || event.type === "subagent_status"
    || event.type === "subagent_message"
    || event.type === "subagent_done"
    || event.type === "subagent_error";
}

/** Pure reducer shared by the server (persisted meta) and the browser (live panel). */
export function applySubagentEvent(runs: ChatSubagentRun[] | undefined, event: SubagentEvent, now = Date.now()): ChatSubagentRun[] {
  const current = runs ?? [];
  if (event.type === "subagent_plan") {
    const known = new Set(current.map((run) => run.id));
    return [...current, ...event.runs.filter((run) => !known.has(run.id)).map((run) => ({ ...run, status: "pending" as const }))];
  }
  if (event.type === "subagent_spawn") {
    const started: ChatSubagentRun = { id: event.id, role: event.role, goal: event.goal, status: "running", startedAt: now, activity: "running", ...(event.maxSteps ? { step: 0, maxSteps: event.maxSteps } : {}) };
    return current.some((run) => run.id === event.id)
      ? current.map((run) => run.id === event.id ? { ...run, ...started, progress: run.progress, handoffs: run.handoffs } : run)
      : [...current, started];
  }
  return current.map((run) => {
    if (run.id !== event.id) return run;
    if (event.type === "subagent_status") {
      const last = run.progress?.at(-1);
      return {
        ...run,
        progress: event.message && event.message !== last ? [...(run.progress ?? []), event.message].slice(-MAX_PROGRESS_LINES) : run.progress,
        ...(run.status === "running" ? { activity: event.state ?? "running" } : {}),
        ...(typeof event.step === "number" ? { step: event.step } : {}),
        ...(typeof event.tool === "string" ? { tool: event.tool || undefined } : {}),
      };
    }
    if (event.type === "subagent_message") {
      return { ...run, handoffs: [...(run.handoffs ?? []), { from: event.from, to: event.to, text: event.text, at: now }].slice(-MAX_HANDOFFS) };
    }
    if (event.type === "subagent_done") {
      return {
        ...run,
        status: "done",
        summary: event.summary,
        elapsedMs: event.elapsedMs,
        activity: undefined,
        tool: undefined,
        ...(event.issues?.length ? { issues: event.issues } : {}),
        ...(event.confidence ? { confidence: event.confidence } : {}),
      };
    }
    return { ...run, status: "error", error: event.error, elapsedMs: event.elapsedMs, activity: undefined, tool: undefined };
  });
}

/** After a reply ends, nothing can still be pending or running. */
export function settleSubagentRuns(runs: ChatSubagentRun[], interrupted: boolean): ChatSubagentRun[] {
  return runs.map((run) => run.status === "pending" || run.status === "running"
    ? { ...run, status: "error", activity: undefined, tool: undefined, error: interrupted ? "Stopped before this step finished." : "Did not finish." }
    : run);
}
