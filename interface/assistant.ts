/** What the floating Dione helper knows about the screen the user is looking at. */
export interface HelpContext {
  /** Guide page id, such as "settings", "skills", "rp", or "login". */
  page: string;
  /** Guide topic within the page, such as a settings section id. */
  topic?: string;
  /** Short human-readable facts about the current state. Never secret values. */
  facts: string[];
  /** Places the helper may send the user to; answers link them as [[open:id]]. */
  actions?: Array<{ id: string; label: string }>;
  /** Recent turns of the chat the user is looking at, so Dione can comment on and analyze it. */
  conversation?: HelpMessage[];
}

export interface HelpMessage {
  role: "user" | "assistant";
  content: string;
}

export interface HelpRequest {
  question: string;
  context: HelpContext;
  history: HelpMessage[];
}

/** Returned with status 409 when no model is configured, so the browser answers from the built-in guide. */
export interface HelpOfflineResponse {
  ok: false;
  offline: true;
  reason: string;
}
