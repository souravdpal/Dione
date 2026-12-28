const SMALL_TALK_RE = /^(?:(?:hi+|hey+|hello+|hiya|yo+|sup|howdy|hola|namaste|good\s+(?:morning|afternoon|evening|night)|gm|gn|thanks?(?:\s+you)?|thank\s*u|thx|ty|ok(?:ay)?|k+|cool|nice|great|awesome|got\s+it|sure|yes|yeah|yep|no|nope|bye|see\s+ya|lol|lmao|haha+|hmm+|what'?s\s+up|how\s+are\s+you(?:\s+doing)?(?:\s+today)?|how'?s\s+it\s+going|who\s+are\s+you|test(?:ing)?|there|again|dione|bro|buddy|friend|all|so\s+much|a\s+lot)[\s!.?,~]*)+$/i;

/** Greetings, thanks and acknowledgements: nothing to title a chat after or to follow up on. */
export function isSmallTalk(text: string) {
  const trimmed = text.trim().replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, "").trim();
  return !trimmed || trimmed.length <= 40 && SMALL_TALK_RE.test(trimmed);
}

/** A request worth naming the conversation after: not small talk, not a one-word nudge. */
export function isMeaningfulTask(query: string, usedTools: boolean) {
  if (isSmallTalk(query)) return false;
  const words = query.trim().split(/\s+/).filter(Boolean).length;
  return usedTools || words >= 3 || query.trim().length >= 18;
}

function heuristicTitle(query: string) {
  const clean = query
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } })
    .replace(/^(?:(?:hey|hi|hello)\s+)?(?:dione[,:]?\s+)?(?:can|could|would)\s+you\s+(?:please\s+)?|^please\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const short = clean.length > 48 ? `${clean.slice(0, 48).replace(/\s+\S*$/, "")}…` : clean;
  return short ? short[0].toUpperCase() + short.slice(1) : "";
}

function cleanTitle(value: unknown) {
  if (typeof value !== "string") return "";
  const title = value.replace(/^["'`*#\s]+|["'`*.\s]+$/g, "").replace(/\s+/g, " ").trim();
  return title.length >= 3 && title.length <= 70 ? title : "";
}

function cleanFollowUps(value: unknown, reply: string) {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.replace(/^\s*(?:[-*\d.)]+\s*)/, "").replace(/\s+/g, " ").trim())
    .filter((item) => item.length >= 4 && item.length <= 64 && !reply.includes(item) && !seen.has(item.toLowerCase()) && seen.add(item.toLowerCase()))
    .slice(0, 3);
}

/** Small models often return near-JSON (unquoted keys or values); read the two fields either way. */
function parseExtras(text: string): Record<string, unknown> {
  const json = text.match(/\{[\s\S]*\}/)?.[0] ?? text;
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    const title = json.match(/["']?title["']?\s*:\s*["']?([^"'\n,}]+)/i)?.[1];
    const list = json.match(/["']?follow_?ups["']?\s*:\s*\[([\s\S]*?)\]/i)?.[1] ?? "";
    const followUps = [...list.matchAll(/"([^"\n]+)"|'([^'\n]+)'/g)].map((match) => match[1] ?? match[2]);
    return { title, follow_ups: followUps };
  }
}

function endpoint(url: string) {
  const trimmed = url.trim().replace(/\/+$/, "");
  return /\/chat\/completions$/i.test(trimmed) ? trimmed : `${trimmed}/chat/completions`;
}

export type ExtrasModelConfig = { url: string; apiKey: string; model: string };

/**
 * One short call to the router model for the chat title (when asked) and three
 * follow-up prompts grounded in the reply. Falls back to a title from the request.
 */
export async function generateTurnExtras(input: {
  query: string;
  reply: string;
  mode: string;
  wantTitle: boolean;
  wantFollowUps: boolean;
  config: ExtrasModelConfig;
  signal?: AbortSignal;
}): Promise<{ title?: string; followUps: string[] }> {
  const fallbackTitle = input.wantTitle ? heuristicTitle(input.query) : "";
  if (!input.wantTitle && !input.wantFollowUps) return { followUps: [] };
  if (!input.config.url || !input.config.model || !input.config.apiKey) return { ...(fallbackTitle ? { title: fallbackTitle } : {}), followUps: [] };
  const fields = [
    input.wantTitle ? '"title": a 2-6 word Title Case name for this conversation\'s task (no quotes, no emoji, no trailing period)' : "",
    input.wantFollowUps ? '"follow_ups": 3 short next messages (max 8 words each) the USER would plausibly send next, specific to the reply\'s content — concrete next steps, checks, or variations; never generic ("tell me more", "show an example"), never questions Dione already answered' : "",
  ].filter(Boolean);
  try {
    const response = await fetch(endpoint(input.config.url), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${input.config.apiKey}` },
      signal: input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(7_000)]) : AbortSignal.timeout(7_000),
      body: JSON.stringify({
        model: input.config.model,
        temperature: 0.3,
        max_tokens: 160,
        messages: [
          { role: "system", content: `Return ONLY a JSON object with ${fields.join(" and ")}. Write in the user's language. Exact shape: ${input.wantTitle && input.wantFollowUps ? '{"title": "Short Task Name", "follow_ups": ["First next step", "Second next step", "Third next step"]}' : input.wantTitle ? '{"title": "Short Task Name"}' : '{"follow_ups": ["First next step", "Second next step", "Third next step"]}'}` },
          { role: "user", content: `Mode: ${input.mode}\nUser message:\n${input.query.slice(0, 1200)}\n\nAssistant reply:\n${input.reply.slice(0, 2400)}` },
        ],
      }),
    });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const parsed = parseExtras(body.choices?.[0]?.message?.content ?? "");
    const title = input.wantTitle ? cleanTitle(parsed.title) || fallbackTitle : "";
    return { ...(title ? { title } : {}), followUps: input.wantFollowUps ? cleanFollowUps(parsed.follow_ups ?? parsed.followUps, input.reply) : [] };
  } catch {
    return { ...(fallbackTitle ? { title: fallbackTitle } : {}), followUps: [] };
  }
}
