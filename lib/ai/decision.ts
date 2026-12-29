import { fetchProviderWithRetry } from "./provider-retry";

export type TurnIntent = "chat" | "question" | "research" | "coding" | "build" | "images" | "media" | "files" | "git" | "attachment" | "other";

const INTENTS = new Set<TurnIntent>(["chat", "question", "research", "coding", "build", "images", "media", "files", "git", "attachment", "other"]);

export interface TurnIntentPlan {
  intent: TurnIntent;
  /** 0-1; 0 when the router was unavailable. */
  confidence: number;
  needsShell: boolean;
  needsFiles: boolean;
  visualMode: "none" | "chart" | "html" | "interactive" | "auto";
  needsWebSearch: boolean;
  needsImageSearch: boolean;
  needsVideoSearch: boolean;
  needsTranscript: boolean;
  needsClarification: boolean;
  needsSubagents: boolean;
  needsSandboxBuild: boolean;
  needsGit: boolean;
  /** The user is asking about images or files attached to this message. */
  hasAttachmentQuestion: boolean;
  reason?: string;
  source: "decision_model" | "auto";
}

export interface DecisionModelConfig {
  decisionApiUrl?: string;
  decisionApiKey?: string;
  decisionModel?: string;
  fallbackUrl?: string;
  fallbackModel?: string;
  fallbackApiKey?: string;
}

export const AUTO_PLAN: TurnIntentPlan = {
  intent: "other",
  confidence: 0,
  needsShell: false,
  needsFiles: false,
  visualMode: "auto",
  needsWebSearch: false,
  needsImageSearch: false,
  needsVideoSearch: false,
  needsTranscript: false,
  needsClarification: false,
  needsSubagents: false,
  needsSandboxBuild: false,
  needsGit: false,
  hasAttachmentQuestion: false,
  source: "auto",
};

/** A confident router verdict may override keyword heuristics. */
export function routerIsConfident(plan: TurnIntentPlan, threshold = 0.7): boolean {
  return plan.source === "decision_model" && plan.confidence >= threshold;
}

function normalizeEndpoint(baseUrl: string): string {
  const cleaned = baseUrl.trim().replace(/\/$/, "");
  return /\/chat\/completions$/i.test(cleaned) ? cleaned : `${cleaned}/chat/completions`;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Ask the configured Decision Model (or the main model when no separate router
 * is configured) to classify what capabilities are best for this turn.
 * Zero hardcoded keyword triggers.
 */
export async function decideTurnCapabilities(input: {
  query: string;
  mode: string;
  hasUploads: boolean;
  /** Images attached to this message (screenshots, photos). */
  imageUploadCount?: number;
  hasConversationFiles: boolean;
  recentHistory: Array<{ role: "user" | "assistant"; content: string }>;
  config: DecisionModelConfig;
}): Promise<TurnIntentPlan> {
  const url = input.config.decisionApiUrl?.trim() || input.config.fallbackUrl?.trim() || "";
  const model = input.config.decisionModel?.trim() || input.config.fallbackModel?.trim() || "";
  const apiKey = input.config.decisionApiKey?.trim() || input.config.fallbackApiKey?.trim() || "";

  if (!url || !model || !apiKey) {
    return AUTO_PLAN;
  }

  try {
    const historySnippet = input.recentHistory
      .slice(-4)
      .map((m) => `${m.role}: ${m.content.slice(0, 220)}`)
      .join("\n");

    const response = await fetchProviderWithRetry(() => fetch(normalizeEndpoint(url), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(6_000),
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 240,
        messages: [
          {
            role: "system",
            content: [
              "You are a fast capability router for the Dione assistant.",
              "Return ONLY a valid JSON object (no markdown, no explanation) with fields:",
              '- "intent": "chat" | "question" | "research" | "coding" | "build" | "images" | "media" | "files" | "git" | "attachment" | "other"',
              '- "confidence": number 0-1 (how sure you are about this routing)',
              '- "needsShell": boolean (true if Linux commands, Python execution, installing packages, testing zips/code, or data analysis helps)',
              '- "needsFiles": boolean (true if inspecting, editing, packaging, or exporting files helps)',
              '- "visualMode": "none" | "chart" | "html" | "interactive" | "auto"',
              '- "needsWebSearch": boolean (true if current facts/docs/sources should be checked)',
              '- "needsImageSearch": boolean (true only when the user wants to browse or find photos of a subject; false when they ask about an image they attached)',
              '- "needsVideoSearch": boolean (true if YouTube videos, tutorials, courses, walkthroughs, demos, reviews, talks, songs, or channels would help — even if the user did not say "YouTube")',
              '- "needsTranscript": boolean (true if learning from the spoken content of a video would help)',
              '- "needsClarification": boolean (true only when a missing choice blocks a safe or correct result)',
              '- "needsSubagents": boolean (true for multi-part research, multi-subject comparisons such as comparing several named people, large code changes, or work that benefits from parallel specialists and a critic; false for simple questions and chat)',
              '- "needsSandboxBuild": boolean (true if Dione should build and run a new tool, app, script, or GUI)',
              '- "needsGit": boolean (true if repositories, commits, branches, diffs, or pull requests are involved)',
              '- "hasAttachmentQuestion": boolean (true if the message asks about attached images or files, e.g. "solve this", "what does this say", "explain the screenshot")',
              "Simple greetings, small talk, and quick factual questions need no tools.",
              '- "reason": short string (max 100 chars)',
            ].join("\n"),
          },
          {
            role: "user",
            content: [
              `Mode: ${input.mode}`,
              `Has new file uploads: ${input.hasUploads}`,
              `Images attached to this message: ${input.imageUploadCount ?? 0}`,
              `Has existing conversation files: ${input.hasConversationFiles}`,
              historySnippet ? `Recent context:\n${historySnippet}` : "",
              `Current message: ${input.query}`,
            ]
              .filter(Boolean)
              .join("\n"),
          },
        ],
      }),
    }), { maxWaitMs: 60_000 });

    if (!response.ok) return AUTO_PLAN;
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) return AUTO_PLAN;

    const parsed = extractJsonObject(content);
    if (!parsed) return AUTO_PLAN;

    const validModes = new Set(["none", "chart", "html", "interactive", "auto"]);
    const visualMode =
      typeof parsed.visualMode === "string" && validModes.has(parsed.visualMode)
        ? (parsed.visualMode as TurnIntentPlan["visualMode"])
        : "auto";

    const intent = typeof parsed.intent === "string" && INTENTS.has(parsed.intent as TurnIntent) ? parsed.intent as TurnIntent : "other";
    const confidence = typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence)
      ? Math.min(1, Math.max(0, parsed.confidence))
      : 0.5;
    const imagesAttached = (input.imageUploadCount ?? 0) > 0;
    const hasAttachmentQuestion = imagesAttached && (Boolean(parsed.hasAttachmentQuestion) || intent === "attachment");

    return {
      intent,
      confidence,
      needsShell: Boolean(parsed.needsShell),
      needsFiles: Boolean(parsed.needsFiles || input.hasUploads || input.hasConversationFiles),
      visualMode,
      needsWebSearch: Boolean(parsed.needsWebSearch),
      // A question about an attached screenshot is never an image search, even if the router hedges.
      needsImageSearch: Boolean(parsed.needsImageSearch) && !(hasAttachmentQuestion && intent !== "images"),
      needsVideoSearch: Boolean(parsed.needsVideoSearch),
      needsTranscript: Boolean(parsed.needsTranscript),
      needsClarification: Boolean(parsed.needsClarification),
      needsSubagents: Boolean(parsed.needsSubagents),
      needsSandboxBuild: Boolean(parsed.needsSandboxBuild),
      needsGit: Boolean(parsed.needsGit),
      hasAttachmentQuestion,
      reason: typeof parsed.reason === "string" ? parsed.reason.slice(0, 100) : undefined,
      source: "decision_model",
    };
  } catch {
    return AUTO_PLAN;
  }
}
