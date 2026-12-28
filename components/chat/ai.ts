import type { ChatMode } from "./types";
import type { ChatStreamEvent } from "@/interface/chat";
import type { UploadedChatFile } from "@/interface/chat";

/**
 * AI entrypoint called when the user sends a query.
 *
 * Replace the body of `ai(q, mode)` with your implementation that
 * returns the AI model's response text (including any markdown, LaTeX,
 * image URLs, YouTube URLs, or same-domain/external links).
 */
export async function ai(
  q: string,
  mode: ChatMode,
  conversation: { id: string; title: string; regenerate?: boolean; rpCharacterId?: string },
  allowCrossModeContext = true,
  onEvent?: (event: ChatStreamEvent) => void,
  modelContext?: string,
  silentPrompt = false,
  uploadedFiles: UploadedChatFile[] = [],
  signal?: AbortSignal,
): Promise<string> {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: q, mode, conversationId: conversation.id, title: conversation.title, regenerate: conversation.regenerate, allowCrossModeContext, modelContext, silentPrompt, rpCharacterId: conversation.rpCharacterId, uploadedFileIds: uploadedFiles.map((file) => file.id) }),
    signal,
  });

  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null);
    const error =
      typeof data === "object" &&
      data !== null &&
      "error" in data &&
      typeof data.error === "string"
        ? data.error
        : `Chat request failed (${response.status})`;
    throw new Error(error);
  }

  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    if (!response.body) throw new Error("The chat stream did not include a response body.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    // The reply resolves at `done`; reading continues so the chat title and follow-up prompts still arrive.
    return new Promise<string>((resolve, reject) => {
      let buffer = "";
      let settled = false;
      let streamError: string | undefined;
      const handleBlock = (block: string) => {
        const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
        if (!data) return;
        let event: ChatStreamEvent;
        try {
          event = JSON.parse(data) as ChatStreamEvent;
        } catch {
          return; // Ignore malformed SSE frames and continue reading valid events.
        }
        if (event.type === "done") {
          if (!settled) { settled = true; resolve(event.response); }
        } else if (event.type === "error") streamError = event.error;
        else onEvent?.(event);
      };
      void (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            buffer += decoder.decode(value, { stream: !done });
            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() ?? "";
            blocks.forEach(handleBlock);
            if (done) break;
          }
          if (buffer.trim()) handleBlock(buffer);
          if (!settled) reject(new Error(streamError || "The chat stream ended before the response was complete."));
        } catch (error) {
          if (!settled) reject(error);
        }
        settled = true;
      })();
    });
  }

  const data: unknown = await response.json().catch(() => null);

  if (
    typeof data !== "object" ||
    data === null ||
    !("response" in data) ||
    typeof data.response !== "string"
  ) {
    throw new Error("The chat service returned an invalid response.");
  }

  return data.response;
}
