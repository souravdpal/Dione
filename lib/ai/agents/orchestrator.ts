import type { ChatStreamEvent, ChatSubagentActivity, ChatSubagentRole } from "@/interface/chat";

export type SubagentRole = ChatSubagentRole;

export interface AgentToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface AgentMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  tool_calls?: AgentToolCall[];
}

export interface AgentToolSchema {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface SubagentTask {
  id: string;
  role: SubagentRole;
  goal: string;
}

export interface SubagentSource {
  title: string;
  url: string;
}

/** The structured result every subagent must return; the main model reads only this. */
export interface SubagentResult {
  id: string;
  role: SubagentRole;
  goal: string;
  status: "done" | "error" | "timeout";
  summary: string;
  findings: string[];
  sources: SubagentSource[];
  issues: string[];
  confidence: "low" | "medium" | "high";
  steps: number;
  elapsedMs: number;
  error?: string;
}

export interface OrchestratorDeps {
  /**
   * One model round. Implementations own retries, rate-limit backoff, and model fallback,
   * and report waits or a model switch through `notify` so the subagent's node can show it.
   */
  callModel: (
    request: { messages: AgentMessage[]; tools?: AgentToolSchema[]; maxTokens: number },
    signal: AbortSignal,
    notify: (message: string, state: ChatSubagentActivity) => void,
  ) => Promise<{ content: string | null; tool_calls?: AgentToolCall[] }>;
  /** Runs one already-allowlisted tool and returns its JSON string result. */
  runTool: (call: AgentToolCall, signal: AbortSignal, onProgress: (label: string) => void) => Promise<string>;
  toolsFor: (role: SubagentRole) => AgentToolSchema[];
  onEvent: (event: ChatStreamEvent) => void;
  /** The user's request plus any short context the subagents need. */
  context: string;
  signal?: AbortSignal;
}

interface RoleConfig {
  maxSteps: number;
  timeoutMs: number;
  maxTokens: number;
  prompt: string;
}

const ROLE_CONFIG: Record<SubagentRole, RoleConfig> = {
  researcher: {
    maxSteps: 4,
    timeoutMs: 120_000,
    maxTokens: 1400,
    prompt: "You are a research subagent. Gather current, verifiable facts for your task using the read-only search and page-reading tools. Prefer primary and official sources. Record every URL you rely on exactly as returned by a tool; never invent or reconstruct a URL. Do not mix figures from different tables, years, or metrics.",
  },
  coder: {
    maxSteps: 6,
    timeoutMs: 150_000,
    maxTokens: 1600,
    prompt: "You are a coding subagent. Inspect the relevant files with the read-only workspace and file tools, then explain the concrete change needed: exact files, functions, and the reasoning. You cannot edit files or run commands; describe the edit precisely so the main agent can apply it.",
  },
  "ui-builder": {
    maxSteps: 5,
    timeoutMs: 120_000,
    maxTokens: 1800,
    prompt: "You are a UI-builder subagent. Inspect the relevant components, styles, and assets with the read-only tools, then specify the interface change: layout, components, states (loading, empty, error), keyboard and screen-reader access, and the exact markup or styling to add. You cannot edit files; describe the change precisely so the main agent can apply it.",
  },
  verifier: {
    maxSteps: 4,
    timeoutMs: 120_000,
    maxTokens: 1400,
    prompt: "You are a verification subagent. Check the claim, plan, or change in your task against real evidence from the read-only tools (file contents, diffs, sources). Report what is confirmed, what is contradicted, and what could not be checked. Never assume something works without evidence.",
  },
  critic: {
    maxSteps: 1,
    timeoutMs: 60_000,
    maxTokens: 1200,
    prompt: "You are a critic subagent. Review the other subagents' results for the user's request. Flag unsupported claims, contradictions between results, mixed categories or years, links that do not come from a tool result, and gaps that would make the final answer wrong or incomplete. Do not redo the research.",
  },
};

const RESULT_CONTRACT = `When you are done, reply with ONLY one JSON object (no prose, no code fence):
{"summary": "2-4 sentence answer to your task", "findings": ["concrete fact or step", "..."], "sources": [{"title": "page title", "url": "exact URL from a tool result"}], "issues": ["problem, risk, or unverified point"], "confidence": "low" | "medium" | "high"}
Use empty arrays when a field does not apply. Keep findings specific and short (at most 8).`;

const MAX_TASKS = 4;
const MAX_PARALLEL = 2;
const MAX_TOOL_CALLS_PER_STEP = 3;
const MAX_TOOL_RESULT_CHARS = 6000;
const ROLES: readonly SubagentRole[] = ["researcher", "coder", "ui-builder", "verifier", "critic"];

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** One-line handoff back to Dione, e.g. "Verified 3 sources · 4 findings · high confidence". */
function handoffSummary(result: SubagentResult): string {
  const parts: string[] = [];
  if (result.sources.length) parts.push(`${result.role === "verifier" ? "Verified" : "Found"} ${plural(result.sources.length, "source")}`);
  if (result.findings.length) parts.push(plural(result.findings.length, "finding"));
  if (result.issues.length) parts.push(`${plural(result.issues.length, "issue")} flagged`);
  parts.push(`${result.confidence} confidence`);
  return parts.join(" · ");
}

/** Validates the main model's delegate_subagents arguments. Returns an error string for the model when they are unusable. */
export function parseDelegation(args: Record<string, unknown>, idPrefix: string): { tasks: SubagentTask[] } | { error: string } {
  const raw = Array.isArray(args.tasks) ? args.tasks : [];
  const tasks: SubagentTask[] = [];
  for (const item of raw.slice(0, MAX_TASKS)) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const role = typeof record.role === "string" && (ROLES as readonly string[]).includes(record.role) ? record.role as SubagentRole : undefined;
    const goal = typeof record.goal === "string" ? record.goal.replace(/\s+/g, " ").trim().slice(0, 600) : "";
    if (!role || goal.length < 8) continue;
    tasks.push({ id: `${idPrefix}-${tasks.length + 1}`, role, goal });
  }
  if (!tasks.length) return { error: `Provide 1-${MAX_TASKS} tasks, each with a role (${ROLES.join(", ")}) and a specific goal.` };
  if (tasks.every((task) => task.role === "critic")) return { error: "A critic needs at least one researcher, coder, ui-builder, or verifier task to review." };
  return { tasks };
}

function extractJsonObject(text: string): Record<string, unknown> | undefined {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidate = fenced ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

function stringList(value: unknown, max: number, maxLength: number) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).slice(0, max).map((item) => item.trim().slice(0, maxLength))
    : [];
}

function sourceList(value: unknown, seenUrls: Set<string>): SubagentSource[] {
  if (!Array.isArray(value)) return [];
  const sources: SubagentSource[] = [];
  for (const item of value.slice(0, 10)) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const url = typeof record.url === "string" ? record.url.trim() : "";
    if (!/^https?:\/\//i.test(url)) continue;
    // Only URLs that actually appeared in this subagent's tool output survive.
    if (!seenUrls.has(url.replace(/[/#]+$/, ""))) continue;
    sources.push({ title: typeof record.title === "string" && record.title.trim() ? record.title.trim().slice(0, 160) : url, url });
  }
  return sources;
}

function collectUrls(text: string, into: Set<string>) {
  for (const match of text.matchAll(/https?:\/\/[^\s"'<>)\]\\]+/g)) into.add(match[0].replace(/[.,;:!?]+$/, "").replace(/[/#]+$/, ""));
}

function toResult(task: SubagentTask, text: string, seenUrls: Set<string>, steps: number, startedAt: number): SubagentResult {
  const parsed = extractJsonObject(text);
  const confidence = parsed?.confidence === "high" || parsed?.confidence === "low" ? parsed.confidence : "medium";
  const summary = typeof parsed?.summary === "string" && parsed.summary.trim()
    ? parsed.summary.trim().slice(0, 1200)
    : text.replace(/\s+/g, " ").trim().slice(0, 1200) || "The subagent returned no summary.";
  return {
    id: task.id,
    role: task.role,
    goal: task.goal,
    status: "done",
    summary,
    findings: stringList(parsed?.findings, 8, 400),
    sources: sourceList(parsed?.sources, seenUrls),
    issues: stringList(parsed?.issues, 6, 300),
    confidence,
    steps,
    elapsedMs: Date.now() - startedAt,
  };
}

function failedResult(task: SubagentTask, status: "error" | "timeout", error: string, steps: number, startedAt: number): SubagentResult {
  return { id: task.id, role: task.role, goal: task.goal, status, summary: "", findings: [], sources: [], issues: [], confidence: "low", steps, elapsedMs: Date.now() - startedAt, error };
}

async function runSubagent(task: SubagentTask, deps: OrchestratorDeps, priorResults: SubagentResult[]): Promise<SubagentResult> {
  const config = ROLE_CONFIG[task.role];
  const startedAt = Date.now();
  const timeout = AbortSignal.timeout(config.timeoutMs);
  const signal = deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout;
  const tools = task.role === "critic" ? [] : deps.toolsFor(task.role);
  const allowed = new Set(tools.map((tool) => tool.function.name));
  const seenUrls = new Set<string>();
  const progress = (message: string, state: ChatSubagentActivity = "running", extra: { step?: number; tool?: string } = {}) =>
    deps.onEvent({ type: "subagent_status", id: task.id, message: message.slice(0, 160), state, ...extra });
  const handoff = (text: string, toDione: boolean) => deps.onEvent({
    type: "subagent_message",
    id: task.id,
    from: toDione ? task.role : "dione",
    to: toDione ? "dione" : task.role,
    text: text.replace(/\s+/g, " ").trim().slice(0, 160),
  });

  const reviewMaterial = task.role === "critic" && priorResults.length
    ? `\n\nResults to review:\n${JSON.stringify(priorResults.map(({ role, goal, status, summary, findings, sources, issues, error }) => ({ role, goal, status, summary, findings, sources, issues, error })), null, 1).slice(0, 12_000)}`
    : "";
  if (task.role === "critic") for (const result of priorResults) for (const source of result.sources) collectUrls(source.url, seenUrls);
  const messages: AgentMessage[] = [
    { role: "system", content: `${config.prompt}\nYou have at most ${config.maxSteps} model steps; be efficient and stop as soon as you can answer.\n${tools.length ? "Your tools are read-only." : "You have no tools."}\n\n${RESULT_CONTRACT}` },
    { role: "user", content: `User request and context:\n${deps.context.slice(0, 4000)}\n\nYour task: ${task.goal}${reviewMaterial}` },
  ];

  deps.onEvent({ type: "subagent_spawn", id: task.id, role: task.role, goal: task.goal, maxSteps: config.maxSteps });
  handoff(task.role === "critic" ? `Review ${plural(priorResults.length, "result")} for gaps and contradictions` : task.goal, false);
  let steps = 0;
  let lastToolLabel = "";
  try {
    for (; steps < config.maxSteps; steps++) {
      const lastStep = steps === config.maxSteps - 1;
      if (lastStep && tools.length) messages.push({ role: "user", content: "This is your final step. Do not call tools; return the JSON result now from what you have." });
      const phase = steps === 0
        ? task.role === "critic" ? "Reviewing the workers' findings" : `Starting: ${task.goal}`
        : lastStep ? "Preparing the handoff" : lastToolLabel ? `Reviewing: ${lastToolLabel}` : "Checking the remaining details";
      progress(phase, "running", { step: steps + 1, tool: "" });
      const answer = await deps.callModel({ messages, tools: tools.length && !lastStep ? tools : undefined, maxTokens: config.maxTokens }, signal, (message, state) => progress(message, state));
      const calls = answer.tool_calls ?? [];
      if (!calls.length) {
        const result = toResult(task, answer.content ?? "", seenUrls, steps + 1, startedAt);
        handoff(handoffSummary(result), true);
        deps.onEvent({ type: "subagent_done", id: task.id, summary: result.summary.slice(0, 400), elapsedMs: result.elapsedMs, issues: result.issues, confidence: result.confidence });
        return result;
      }
      messages.push({ role: "assistant", content: answer.content ?? null, tool_calls: calls.slice(0, MAX_TOOL_CALLS_PER_STEP) });
      for (const call of calls.slice(0, MAX_TOOL_CALLS_PER_STEP)) {
        if (signal.aborted) break;
        let content: string;
        if (!allowed.has(call.function.name)) {
          content = JSON.stringify({ error: `Tool "${call.function.name}" is not available to the ${task.role} subagent. Available: ${[...allowed].join(", ") || "none"}.` });
        } else {
          lastToolLabel = call.function.name.replace(/^skill_/, "").replace(/_/g, " ");
          progress(lastToolLabel, "running", { tool: call.function.name });
          try {
            content = await deps.runTool(call, signal, (label) => {
              lastToolLabel = label;
              progress(label);
            });
          } catch (error) {
            if (signal.aborted) throw error;
            content = JSON.stringify({ error: error instanceof Error ? error.message.slice(0, 300) : "Tool failed." });
          }
        }
        collectUrls(content, seenUrls);
        messages.push({ role: "tool", tool_call_id: call.id, content: content.slice(0, MAX_TOOL_RESULT_CHARS) });
      }
    }
    const result = failedResult(task, "error", "Ran out of steps before returning a result.", steps, startedAt);
    handoff(`Couldn't finish: ${result.error}`, true);
    deps.onEvent({ type: "subagent_error", id: task.id, error: result.error!, elapsedMs: result.elapsedMs });
    return result;
  } catch (error) {
    if (deps.signal?.aborted) throw error;
    const timedOut = timeout.aborted;
    const message = timedOut
      ? `Timed out after ${Math.round(config.timeoutMs / 1000)}s.`
      : error instanceof Error ? error.message.replace(/\s+/g, " ").slice(0, 240) : "Subagent failed.";
    const result = failedResult(task, timedOut ? "timeout" : "error", message, steps, startedAt);
    handoff(`Couldn't finish: ${message}`, true);
    deps.onEvent({ type: "subagent_error", id: task.id, error: message, elapsedMs: result.elapsedMs });
    return result;
  }
}

async function runPool<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(lanes);
  return results;
}

/**
 * Runs researcher/coder/verifier tasks in parallel (bounded), then any critic
 * tasks over their results. Each subagent has its own prompt, step budget,
 * timeout, and read-only tool allowlist, and returns structured JSON.
 */
export async function runSubagents(tasks: SubagentTask[], deps: OrchestratorDeps): Promise<SubagentResult[]> {
  deps.onEvent({ type: "subagent_plan", runs: tasks.map(({ id, role, goal }) => ({ id, role, goal })) });
  const workers = tasks.filter((task) => task.role !== "critic");
  const critics = tasks.filter((task) => task.role === "critic");
  const workerResults = await runPool(workers, MAX_PARALLEL, (task) => runSubagent(task, deps, []));
  const criticResults = await runPool(critics, MAX_PARALLEL, (task) => runSubagent(task, deps, workerResults));
  return [...workerResults, ...criticResults];
}

export const DELEGATE_SUBAGENTS_TOOL: AgentToolSchema = {
  type: "function",
  function: {
    name: "delegate_subagents",
    description: "Delegate independent parts of a complex task to focused read-only subagents that run in parallel and return structured JSON (summary, findings, sources, issues, confidence). Roles: researcher (web research with exact source URLs), coder (inspects workspace or PC files and specifies the exact change), ui-builder (inspects components and styles and specifies an interface change), verifier (checks a claim, plan, or change against evidence), critic (reviews the other results for gaps and contradictions; runs last). Use for multi-part research, comparisons, or code investigations that benefit from parallel work; do not use for simple questions or casual chat. Subagents cannot edit files, run commands, or show anything to the user: you still write the final answer and perform any edits yourself.",
    parameters: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: MAX_TASKS,
          items: {
            type: "object",
            properties: {
              role: { type: "string", enum: [...ROLES] },
              goal: { type: "string", description: "A specific, self-contained objective. Subagents do not see the chat history beyond the user's request." },
            },
            required: ["role", "goal"],
            additionalProperties: false,
          },
        },
      },
      required: ["tasks"],
      additionalProperties: false,
    },
  },
};
