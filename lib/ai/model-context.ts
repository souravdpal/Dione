import type { ChatContextUsage } from "@/interface/chat";

/** Used only when the provider does not publish the model's window. */
const UNKNOWN_WINDOW_TOKENS = 32_768;
const CACHE_TTL_MS = 30 * 60_000;
const FAILED_CACHE_TTL_MS = 5 * 60_000;

export type ModelContextWindow = { windowTokens: number; source: ChatContextUsage["windowSource"] };

const globalCache = globalThis as typeof globalThis & { dioneModelWindows?: Map<string, { value: ModelContextWindow; expires: number }> };
const cache = globalCache.dioneModelWindows ??= new Map();

function modelsEndpoint(completionUrl: string) {
  const trimmed = completionUrl.trim().replace(/\/+$/, "");
  return trimmed.replace(/\/chat\/completions$/i, "").replace(/\/completions$/i, "") + "/models";
}

const WINDOW_FIELDS = ["context_window", "context_length", "max_context_length", "max_model_len", "max_input_tokens", "input_token_limit", "inputTokenLimit", "max_context_tokens", "max_seq_len"];

function windowFrom(record: unknown): number | null {
  if (!record || typeof record !== "object") return null;
  const value = record as Record<string, unknown>;
  for (const field of WINDOW_FIELDS) {
    const raw = Number(value[field]);
    if (Number.isFinite(raw) && raw >= 1024) return Math.round(raw);
  }
  for (const nested of ["top_provider", "limits", "meta", "metadata"]) {
    const inner = windowFrom(value[nested]);
    if (inner) return inner;
  }
  return null;
}

async function fetchJson(url: string, apiKey: string) {
  const response = await fetch(url, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    signal: AbortSignal.timeout(2_500),
    cache: "no-store",
  });
  if (!response.ok) return null;
  return response.json().catch(() => null) as Promise<unknown>;
}

/**
 * The context window the provider reports for `model` (OpenAI-compatible `/models`,
 * OpenRouter, Groq, vLLM, LM Studio and similar gateways). Cached per endpoint and model.
 */
export async function resolveModelContextWindow(completionUrl: string, apiKey: string, model: string): Promise<ModelContextWindow> {
  const key = `${modelsEndpoint(completionUrl)}|${model}`;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  let windowTokens: number | null = null;
  try {
    const base = modelsEndpoint(completionUrl);
    windowTokens = windowFrom(await fetchJson(`${base}/${encodeURIComponent(model)}`, apiKey).catch(() => null));
    if (!windowTokens) {
      const list = await fetchJson(base, apiKey).catch(() => null) as { data?: unknown[] } | unknown[] | null;
      const items = Array.isArray(list) ? list : Array.isArray(list?.data) ? list.data : [];
      windowTokens = windowFrom(items.find((item) => item && typeof item === "object" && (item as { id?: unknown }).id === model));
    }
  } catch { /* An unreachable /models endpoint falls back below. */ }
  const value: ModelContextWindow = windowTokens ? { windowTokens, source: "provider" } : { windowTokens: UNKNOWN_WINDOW_TOKENS, source: "default" };
  cache.set(key, { value, expires: Date.now() + (windowTokens ? CACHE_TTL_MS : FAILED_CACHE_TTL_MS) });
  return value;
}

/** Rough tokens for mixed prose, code and JSON; provider usage replaces it whenever it is reported. */
export const estimateTokens = (chars: number) => Math.ceil(chars / 3.5);

export function messageChars(messages: Array<{ content?: unknown; tool_calls?: unknown }>) {
  return messages.reduce((sum, message) => {
    const content = typeof message.content === "string" ? message.content.length : message.content ? JSON.stringify(message.content).length : 0;
    return sum + content + (message.tool_calls ? JSON.stringify(message.tool_calls).length : 0) + 8;
  }, 0);
}

/** How much of the window prior conversation may use, leaving room for the system prompt, tools, tool results and the reply. */
export function historyBudget(windowTokens: number, isRp: boolean) {
  const tokens = Math.round(Math.min(windowTokens * (isRp ? 0.4 : 0.25), isRp ? 60_000 : 32_000));
  const chars = Math.max(8_000, Math.round(tokens * 3.5));
  return {
    chars,
    maxMessages: Math.max(isRp ? 40 : 16, Math.min(isRp ? 160 : 60, Math.round(chars / 900))),
    keepRecent: Math.max(isRp ? 16 : 8, Math.min(isRp ? 40 : 20, Math.round(chars / 4_000))),
  };
}

const COMPACTED_MARK = "[compacted tool output";

function shorten(content: string, keep: number, reason: string) {
  if (content.length <= keep + 200) return content;
  const head = Math.round(keep * 0.7);
  const tail = keep - head;
  return `${content.slice(0, head)}\n${COMPACTED_MARK} · ${content.length - keep} chars omitted · ${reason}]\n${content.slice(-tail)}`;
}

/** A single tool result never takes more than a slice of the window; the full output stays in workspace logs and the UI. */
export function capToolResult(content: string, windowTokens: number) {
  const limit = Math.max(6_000, Math.min(48_000, Math.round(windowTokens * 3.5 * 0.08)));
  return shorten(content, limit, "re-run a narrower command or read a specific range if you need the missing part");
}

type LoopMessage = { role: string; content?: unknown; tool_calls?: unknown; tool_call_id?: string };

/**
 * Keeps a long tool loop inside the window: tool results from older rounds shrink to a
 * short digest, and when the prompt is still too large the recent ones shrink too.
 * Messages are edited in place so tool_call ids keep their pairing.
 */
export function compactToolLoop(messages: LoopMessage[], windowTokens: number, reserveTokens: number) {
  const budgetChars = Math.max(16_000, (windowTokens - reserveTokens) * 3.5 * 0.85);
  const assistantRounds = messages.flatMap((message, index) => message.role === "assistant" && message.tool_calls ? [index] : []);
  const recentStart = assistantRounds.length > 2 ? assistantRounds[assistantRounds.length - 2] : 0;
  let changed = 0;
  const shrink = (from: number, to: number, keep: number, reason: string) => {
    for (let index = from; index < to; index++) {
      const message = messages[index];
      if (message.role !== "tool" || typeof message.content !== "string" || message.content.length <= keep + 200) continue;
      if (message.content.includes(COMPACTED_MARK) && message.content.length <= keep * 1.5) continue;
      message.content = shorten(message.content, keep, reason);
      changed++;
    }
  };
  shrink(0, recentStart, 1_800, "earlier step; its full output is in the workspace logs");
  if (messageChars(messages) > budgetChars) shrink(recentStart, messages.length, 6_000, "context budget");
  if (messageChars(messages) > budgetChars) shrink(0, messages.length, 700, "context budget");
  return { changed, chars: messageChars(messages) };
}
