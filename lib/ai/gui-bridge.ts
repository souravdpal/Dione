/**
 * Message schema for generated GUIs. A sandboxed iframe (`allow-scripts`, opaque origin, strict CSP)
 * can only reach Dione through `window.dione.send(action, payload)`, and every action still needs
 * the user's click in the preview card before it runs.
 */
export const GUI_BRIDGE_MESSAGE = "dione-action";
export const GUI_BRIDGE_RESULT = "dione-action-result";
export const GUI_BRIDGE_SEND_EVENT = "dione:send-message";

const MAX_MESSAGE_CHARS = 256_000;
const DOWNLOAD_TYPES: Record<string, string> = {
  json: "application/json",
  csv: "text/csv",
  txt: "text/plain",
  md: "text/markdown",
};

export type GuiBridgeRequest =
  | { action: "ask_dione"; text: string }
  | { action: "copy_text"; text: string }
  | { action: "open_link"; url: string }
  | { action: "download_file"; filename: string; content: string; mimeType: string };

export const GUI_BRIDGE_ACTIONS = ["ask_dione", "copy_text", "open_link", "download_file"] as const;

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return text && text.length <= max ? text : null;
}

/** Returns a validated request, or null for anything that is not exactly a bridge message for `bridgeId`. */
export function parseGuiBridgeMessage(data: unknown, bridgeId: string): GuiBridgeRequest | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const message = data as Record<string, unknown>;
  if (message.type !== GUI_BRIDGE_MESSAGE || message.id !== bridgeId) return null;
  let size = 0;
  try {
    size = JSON.stringify(message).length;
  } catch {
    return null;
  }
  if (size > MAX_MESSAGE_CHARS) return null;
  const payload = message.payload && typeof message.payload === "object" && !Array.isArray(message.payload)
    ? message.payload as Record<string, unknown>
    : {};
  switch (message.action) {
    case "ask_dione": {
      const text = cleanText(payload.text, 2_000);
      return text ? { action: "ask_dione", text } : null;
    }
    case "copy_text": {
      const text = cleanText(payload.text, 20_000);
      return text ? { action: "copy_text", text } : null;
    }
    case "open_link": {
      const raw = cleanText(payload.url, 2_000);
      if (!raw) return null;
      try {
        const url = new URL(raw);
        return url.protocol === "https:" && !url.username && !url.password ? { action: "open_link", url: url.href } : null;
      } catch {
        return null;
      }
    }
    case "download_file": {
      const filename = typeof payload.filename === "string" ? payload.filename.trim() : "";
      const extension = /^[\w][\w .-]{0,78}\.([a-z]{2,4})$/i.exec(filename)?.[1]?.toLowerCase() ?? "";
      const content = typeof payload.content === "string" && payload.content.length <= 200_000 ? payload.content : null;
      return extension in DOWNLOAD_TYPES && content !== null
        ? { action: "download_file", filename, content, mimeType: DOWNLOAD_TYPES[extension] }
        : null;
    }
    default:
      return null;
  }
}

export function describeGuiBridgeRequest(request: GuiBridgeRequest): string {
  switch (request.action) {
    case "ask_dione":
      return `Send this to Dione: “${request.text.length > 160 ? `${request.text.slice(0, 160)}…` : request.text}”`;
    case "copy_text":
      return `Copy ${request.text.length.toLocaleString()} characters to your clipboard`;
    case "open_link":
      return `Open ${new URL(request.url).hostname} in a new tab`;
    case "download_file":
      return `Download ${request.filename} (${Math.max(1, Math.round(request.content.length / 1024))} KB)`;
  }
}

/** Script injected into generated GUIs. `id` ties replies to one preview. */
export function guiBridgeScript(bridgeId: string): string {
  return `<script>
(function(){
  var id = ${JSON.stringify(bridgeId)};
  var pending = {};
  var seq = 0;
  function send(action, payload){
    var request = ++seq;
    var body;
    try { body = JSON.parse(JSON.stringify(payload || {})); } catch (_) { return Promise.resolve({ ok: false, error: "payload must be JSON" }); }
    return new Promise(function(resolve){
      pending[request] = resolve;
      window.parent.postMessage({ type: ${JSON.stringify(GUI_BRIDGE_MESSAGE)}, id: id, request: request, action: String(action), payload: body }, "*");
      setTimeout(function(){ if (pending[request]) { delete pending[request]; resolve({ ok: false, error: "timed out" }); } }, 120000);
    });
  }
  window.addEventListener("message", function(event){
    var data = event.data;
    if (event.source !== window.parent || !data || data.type !== ${JSON.stringify(GUI_BRIDGE_RESULT)} || data.id !== id) return;
    var resolve = pending[data.request];
    if (resolve) { delete pending[data.request]; resolve({ ok: !!data.ok, error: data.error || undefined }); }
  });
  try { Object.defineProperty(window, "dione", { value: Object.freeze({ send: send, actions: ${JSON.stringify(GUI_BRIDGE_ACTIONS)} }), writable: false, configurable: false }); } catch (_) {}
})();
</script>`;
}
