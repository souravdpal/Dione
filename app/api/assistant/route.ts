import { NextResponse } from "next/server";
import type { HelpContext, HelpMessage, HelpOfflineResponse, HelpRequest } from "@/interface/assistant";
import { getSessionUser } from "@/lib/auth/session";
import { guideForPrompt } from "@/lib/help/guide";
import { getSettings } from "@/lib/setting/settings";

const clip = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");

function cleanContext(raw: Partial<HelpContext> | undefined): HelpContext {
  return {
    page: clip(raw?.page, 40) || "settings",
    topic: clip(raw?.topic, 40) || undefined,
    facts: Array.isArray(raw?.facts) ? raw.facts.map((f) => clip(f, 240)).filter(Boolean).slice(0, 30) : [],
    actions: Array.isArray(raw?.actions)
      ? raw.actions.filter((a) => a && typeof a.id === "string" && typeof a.label === "string").slice(0, 20).map((a) => ({ id: clip(a.id, 40), label: clip(a.label, 60) }))
      : [],
    conversation: Array.isArray(raw?.conversation)
      ? raw.conversation
          .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
          .slice(-8)
          .map((m) => ({ role: m.role, content: m.content.length > 1800 ? `${m.content.slice(0, 1800)}…` : m.content }))
      : [],
  };
}

function endpoint(url: string) {
  const trimmed = url.trim().replace(/\/+$/, "");
  return /\/chat\/completions$/i.test(trimmed) ? trimmed : `${trimmed}/chat/completions`;
}

function systemPrompt(context: HelpContext) {
  const actions = context.actions?.length
    ? `\nYou can give the user a button that takes them somewhere by writing [[open:ID]] on its own, using only these ids: ${context.actions.map((a) => `${a.id} (${a.label})`).join(", ")}. Use at most two.`
    : "";
  const chat = context.conversation?.length
    ? `\n\nThe conversation on screen (most recent last; the assistant turns are your main chat replies):\n${context.conversation.map((m) => `[${m.role === "user" ? "User" : "Dione"}] ${m.content}`).join("\n\n")}`
    : "";
  const role = context.page === "chat"
    ? "Right now you are the little floating friend hovering beside the user's chat. You can see the conversation below: summarize it, explain replies more simply, point out mistakes or missing pieces, suggest good next questions, and help when the user is stuck. Speak as the same Dione who wrote those replies."
    : `Right now you are the little floating helper on the "${context.page}" screen, explaining what the user sees and what to do next.`;
  return `You are Dione, the user's warm, upbeat AI companion living inside the Dione app. ${role}

Style: talk like a kind friend who knows the app well. Short: 1-4 sentences, or a numbered list of at most 4 steps when they need steps. Name exact field and button labels in **bold**. If the user seems confused or stuck, give the single next step first. Plain text with light markdown (bold, \`code\`, lists) only; no headings, no tables, no emoji. Answer in the user's language.

Never ask for, repeat, or guess API keys, tokens, passwords or secrets. If something can't be done from this screen, say where to go. If you don't know, say so honestly.${actions}

What the user is looking at right now:
${context.facts.length ? context.facts.map((f) => `- ${f}`).join("\n") : "- (no extra details)"}

App guide for this screen:
${guideForPrompt(context)}${chat}`;
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as Partial<HelpRequest> | null;
  const question = clip(body?.question, 2000).trim();
  if (!question) return NextResponse.json({ ok: false, error: "Ask a question." }, { status: 400 });
  const context = cleanContext(body?.context);
  const history: HelpMessage[] = Array.isArray(body?.history)
    ? body.history.filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string").slice(-8).map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }))
    : [];

  const result = await getSettings(user.id);
  const settings = result.ok ? result.settings : undefined;
  const apiKey = settings?.apiKey?.trim() ?? "";
  const url = settings?.completionUrl?.trim() ?? "";
  const model = settings?.model?.trim() ?? "";
  if (!apiKey || !url || !model) {
    return NextResponse.json({ ok: false, offline: true, reason: "no-model" } satisfies HelpOfflineResponse, { status: 409 });
  }

  let upstream: Response;
  try {
    upstream = await fetch(endpoint(url), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(45_000)]),
      body: JSON.stringify({
        model,
        stream: true,
        temperature: 0.5,
        max_tokens: context.conversation?.length ? 700 : 500,
        messages: [{ role: "system", content: systemPrompt(context) }, ...history, { role: "user", content: question }],
      }),
    });
  } catch {
    return NextResponse.json({ ok: false, offline: true, reason: "unreachable" } satisfies HelpOfflineResponse, { status: 409 });
  }
  if (!upstream.ok || !upstream.body) {
    return NextResponse.json({ ok: false, offline: true, reason: `status-${upstream.status}` } satisfies HelpOfflineResponse, { status: 409 });
  }

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const reader = upstream.body.getReader();
  const isEventStream = (upstream.headers.get("content-type") ?? "").includes("event-stream");
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let buffer = "";
      let raw = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          if (!isEventStream) { raw += chunk; continue; }
          buffer += chunk;
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            const data = line.replace(/^data:\s?/, "").trim();
            if (!line.startsWith("data:") || !data || data === "[DONE]") continue;
            try {
              const delta = (JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }> }).choices?.[0]?.delta?.content;
              if (delta) controller.enqueue(encoder.encode(delta));
            } catch {}
          }
        }
        if (!isEventStream && raw) {
          try {
            const text = (JSON.parse(raw) as { choices?: Array<{ message?: { content?: string } }> }).choices?.[0]?.message?.content;
            if (text) controller.enqueue(encoder.encode(text));
          } catch {}
        }
      } catch {}
      controller.close();
    },
    cancel() {
      void reader.cancel();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}
