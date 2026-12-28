import type { BuddyNudge } from "@/components/brand/DioneBuddy";
import type { ChatSubagentRole } from "@/interface/chat";
import { ROLE_META, visibleToolEntries } from "./InlineWorkerCrew";
import type { Message } from "./types";

/** A one-tap step: a prompt sent to the main chat, or one of the reply's own controls. */
export type BuddyAction = { label: string; prompt?: string; kind?: "continue" | "regenerate" };
export type BuddyNote = { id: string; tone: "error" | "warn" | "info"; text: string; action?: BuddyAction };
export interface ReplyReview {
  notes: BuddyNote[];
  actions: BuddyAction[];
  /** Said out loud only when something needs the user's attention. */
  nudge: BuddyNudge | null;
}

const roleLabel = (role: ChatSubagentRole) => ROLE_META[role]?.label ?? role;
const clip = (text: string, max = 140) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** What Dione noticed about a finished reply: real problems first, then useful next steps. */
export function reviewReply(message: Message | undefined, mode?: string): ReplyReview {
  const empty: ReplyReview = { notes: [], actions: [], nudge: null };
  if (!message || message.role !== "assistant") return empty;
  const text = message.content.trim();
  const notes: BuddyNote[] = [];

  const stopped = Boolean(message.interrupted || text === "Stopped by you.");
  if (stopped) {
    notes.push({ id: "interrupted", tone: "warn", text: "This reply stopped before it finished.", action: { label: "Continue it", kind: "continue" } });
  }

  const failedTools = visibleToolEntries(message.activityFeed).filter((entry) => entry.status === "error");
  if (failedTools.length) {
    const labels = [...new Set(failedTools.map((entry) => entry.label))];
    notes.push({
      id: "tools",
      tone: "error",
      text: `${failedTools.length === 1 ? "A step" : `${failedTools.length} steps`} failed: ${clip(labels.slice(0, 2).join("; "))}`,
      action: { label: "Retry that step", prompt: `In your last reply, this step failed: "${labels[0]}". Find out why and try a different approach.` },
    });
  }

  const runs = message.subagents ?? [];
  // Workers cut off by a stop are covered by the "Continue it" note above.
  for (const run of runs.filter((item) => item.status === "error" && !(stopped && /^Stopped before/.test(item.error ?? ""))).slice(0, 2)) {
    notes.push({
      id: `run-error-${run.id}`,
      tone: "error",
      text: `${roleLabel(run.role)} didn't finish: ${clip(run.error ?? "no result", 100)}`,
      action: { label: `Redo the ${roleLabel(run.role).toLowerCase()} part`, prompt: `One of your workers didn't finish (${run.error ?? "no result"}). Redo that part yourself: ${run.goal}` },
    });
  }

  const flagged = runs.flatMap((run) => (run.issues ?? []).map((issue) => ({ role: run.role, issue })));
  if (flagged.length) {
    notes.push({
      id: "issues",
      tone: "warn",
      text: flagged.length === 1
        ? `${roleLabel(flagged[0].role)} flagged: ${clip(flagged[0].issue)}`
        : `Workers flagged ${flagged.length} issues, e.g. "${clip(flagged[0].issue, 90)}"`,
      action: {
        label: flagged.length === 1 ? "Fix it" : "Fix the flagged issues",
        prompt: `Your workers flagged these issues with your last answer:\n${flagged.slice(0, 6).map(({ role, issue }) => `- ${roleLabel(role)}: ${issue}`).join("\n")}\nCheck each one and correct or clarify the answer.`,
      },
    });
  }

  const unsure = runs.filter((run) => run.status === "done" && run.confidence === "low");
  if (unsure.length) {
    notes.push({
      id: "confidence",
      tone: "info",
      text: `${unsure.map((run) => roleLabel(run.role)).join(" and ")} had low confidence in ${unsure.length === 1 ? "its" : "their"} result.`,
      action: { label: "Double-check it", prompt: "Some of your last answer rests on low-confidence results. Verify those points against reliable sources and tell me what changed." },
    });
  }

  if (text && /^(sorry|error|i couldn't|i could not|i can't|i cannot|unfortunately)\b/i.test(text) && !notes.length) {
    notes.push({ id: "gave-up", tone: "warn", text: "The reply says it couldn't do what you asked.", action: { label: "Try another way", prompt: "That didn't work out. What could we try instead?" } });
  }

  const ranCommand = visibleToolEntries(message.activityFeed).some((entry) => /shell|terminal|command|run_pc|python/i.test(`${entry.tool} ${entry.label}`));
  const runnableCode = /```(?:py|python|js|javascript|ts|typescript|tsx|jsx|bash|sh|go|rust|java|c|cpp)\b/i.test(text);
  if (runnableCode && !ranCommand && (mode === "coding" || mode === "agentic")) {
    notes.push({ id: "unverified", tone: "info", text: "The code in this reply hasn't been run yet.", action: { label: "Run and verify it", prompt: "Run the code from your last reply in the workspace, show me the output, and fix anything that fails." } });
  }

  const actions: BuddyAction[] = [];
  if (/```/.test(text)) actions.push({ label: "Explain the code", prompt: "Walk me through the code in your last reply step by step." });
  if (text.length > 1600) actions.push({ label: "Shorten to 3 bullets", prompt: "Summarize your last reply in 3 short bullet points." });
  if ((message.searches ?? []).some((search) => search.results.length > 0) || runs.some((run) => run.role === "researcher")) {
    actions.push({ label: "Which sources to trust?", prompt: "Which sources behind your last answer are the most reliable, and why?" });
  }
  if (runs.length) actions.push({ label: "How did the workers split it?", prompt: "Briefly explain how you split that task between your workers and what each one found." });

  const serious = notes.filter((note) => note.tone !== "info");
  const nudge: BuddyNudge | null = serious.length
    ? { id: `review:${message.id}`, text: serious.length === 1 ? serious[0].text : `I spotted ${serious.length} things in that reply worth a look.`, cta: "Show me" }
    : null;
  return { notes, actions: actions.slice(0, 3), nudge };
}
