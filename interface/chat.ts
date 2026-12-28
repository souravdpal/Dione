export type ChatMode = "rp" | "coding" | "agentic" | "live" | "chess";

export interface ModeOption {
  id: ChatMode;
  label: string;
  tagline: string;
  description: string;
  accentColor: string;
  badgeClass: string;
}

export type MessageRole = "user" | "assistant" | "system";

export interface Message {
  id: string;
  /** Row id in chat_messages once the server has persisted this message. */
  dbId?: number;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  mode?: ChatMode;
  internal?: boolean;
  activity?: ChatToolActivity[];
  activityFeed?: ChatActivityFeedItem[];
  activityStatus?: string;
  progressMessages?: string[];
  searches?: ChatSearchResults[];
  skillArtifacts?: SkillGuiArtifact[];
  modelContext?: string;
  hideInChessRoom?: boolean;
  /** The reply stopped before it finished (user stop, provider error, or lost connection). */
  interrupted?: boolean;
  subagents?: ChatSubagentRun[];
  /** Next prompts written from this reply's content; empty for small talk. */
  followUps?: string[];
  contextUsage?: ChatContextUsage;
}

/** How full the model's real context window was for this reply. */
export interface ChatContextUsage {
  /** Prompt tokens of the reply's first model call: system prompt, tools, history and the new message. */
  usedTokens: number;
  windowTokens: number;
  /** Largest prompt during the reply's tool loop. */
  peakTokens?: number;
  /** "provider" when the model API reported usage, otherwise a character estimate. */
  source: "provider" | "estimate";
  windowSource: "provider" | "default";
  model?: string;
}

export type ChatSubagentRole = "researcher" | "coder" | "ui-builder" | "verifier" | "critic";
export type ChatSubagentStatus = "pending" | "running" | "done" | "error";
/** What a running subagent is doing right now: working, waiting out a rate limit, or on the fallback model. */
export type ChatSubagentActivity = "running" | "backoff" | "fallback";

/** A short inter-agent message, e.g. Researcher → Dione: "Verified 3 sources". */
export interface ChatSubagentHandoff {
  from: "dione" | ChatSubagentRole;
  to: "dione" | ChatSubagentRole;
  text: string;
  at?: number;
}

/** One delegated subagent task; the list doubles as the reply's task plan. */
export interface ChatSubagentRun {
  id: string;
  role: ChatSubagentRole;
  goal: string;
  status: ChatSubagentStatus;
  progress?: string[];
  summary?: string;
  error?: string;
  startedAt?: number;
  elapsedMs?: number;
  activity?: ChatSubagentActivity;
  handoffs?: ChatSubagentHandoff[];
  /** 1-based model step the subagent is on, out of its role's `maxSteps` budget. */
  step?: number;
  maxSteps?: number;
  /** Tool the subagent is running right now, cleared when the step's tools finish. */
  tool?: string;
  issues?: string[];
  confidence?: "low" | "medium" | "high";
}

/**
 * Per-message state persisted beside the raw text in chat_messages.meta_json.
 * It is conversation history only and never feeds long-term memory.
 */
export interface ChatMessageMeta {
  activityFeed?: ChatActivityFeedItem[];
  /** Web (not image) search results shown with the reply; image galleries live in the vision store. */
  webSearches?: ChatSearchResults[];
  subagents?: ChatSubagentRun[];
  interrupted?: boolean;
  followUps?: string[];
  contextUsage?: ChatContextUsage;
}

export type SkillGuiArtifact = {
  kind: "image" | "video" | "player" | "site" | "link" | "download" | "file" | "html" | "jsx" | "chess_board" | "chess_move" | "terminal" | "diff" | "file_tree" | "permission_request" | "yt_feed";
  url?: string;
  content?: string;
  tree?: SkillJsxNode;
  runId?: string;
  requestId?: string;
  label?: string;
  description?: string;
  filename?: string;
  mimeType?: string;
  size?: number;
  fileId?: string;
  height?: number;
  sessionId?: string;
  sourceUrl?: string;
  quality?: string;
  resumeTime?: number;
  duration?: number;
  feed?: string;
  uciMove?: string;
  fen?: string;
  gameId?: string;
  moves?: string[];
  mood?: string;
  skillLevel?: number;
  waitingForHina?: boolean;
  active?: boolean;
  evaluation?: string;
  engineError?: string;
  summary?: string;
  gameStatus?: string;
  pendingUserMove?: string;
  fenBeforePending?: string;
  command?: string;
  exitCode?: number;
  durationMs?: number;
  stdoutPreview?: string;
  stderrPreview?: string;
  truncated?: boolean;
  totalLines?: number;
  logPath?: string;
  changedFiles?: string[];
  path?: string;
  state?: "modified" | "added" | "deleted" | "original" | "exported";
  diff?: string;
  files?: string[];
  permissionId?: string;
  action?: string;
  risk?: "low" | "medium" | "high";
  scope?: "once" | "session";
  commandOrPath?: string;
  /** Rich approval content (repo, branch, files, diff) rendered by ActionCard instead of the plain permission card. */
  actionDetails?: ChatActionDetails;
  /** Structured question for a jsx card, rendered by ActionCard as a choice/form card. */
  form?: ChatChoiceForm;
};

export interface ChatActionFile {
  path: string;
  status: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
}

export interface ChatGitWriteDetails {
  kind: "git_write";
  operation: "commit" | "pull_request" | "fork";
  repo: string;
  branch: string;
  baseBranch?: string;
  /** Commit message, or the pull request title. */
  title: string;
  body?: string;
  coAuthor?: string;
  files: ChatActionFile[];
  diff?: string;
  diffApproximate?: boolean;
}

export type ChatActionDetails = ChatGitWriteDetails;

export interface ChatChoiceForm {
  question: string;
  choices: string[];
  allowFreeText: boolean;
}

export interface UploadedChatFile {
  id: string;
  filename: string;
  size: number;
  mimeType: string;
  url: string;
}

export type SkillJsxNode = {
  type: "div" | "section" | "article" | "h1" | "h2" | "h3" | "p" | "span" | "strong" | "em" | "small" | "ul" | "ol" | "li" | "label" | "button" | "input" | "textarea" | "img" | "chart";
  props?: {
    name?: string;
    value?: string;
    placeholder?: string;
    src?: string;
    alt?: string;
    layout?: "row" | "grid" | "stack";
    type?: "text" | "email" | "number" | "range" | "submit" | "button";
    rows?: number;
    min?: number;
    max?: number;
    step?: number;
    chartType?: "bar" | "line" | "area";
    labels?: string[];
    values?: number[];
    xLabel?: string;
    yLabel?: string;
    highlightField?: string;
    disabled?: boolean;
    required?: boolean;
  };
  children?: Array<string | SkillJsxNode>;
};

export interface ChatToolActivity {
  id: string;
  tool: string;
  label: string;
  status: "running" | "complete" | "error";
}

export interface ChatActivityFeedItem {
  id: string;
  kind: "progress" | "tool";
  tool?: string;
  label: string;
  status?: "running" | "complete" | "error";
  startedAt?: number;
  elapsedMs?: number;
}

export interface ChatSearchResult {
  id?: string;
  title: string;
  url: string;
  content: string;
  imageUrl?: string;
  thumbnailUrl?: string;
  source?: string;
  provider?: string;
  providerId?: string;
  attribution?: string;
  photographer?: string;
  license?: string;
  licenseUrl?: string;
  publishedDate?: string;
  width?: number;
  height?: number;
  mimeType?: string;
  perceptualHash?: string;
  score?: number;
  scoreBreakdown?: {
    semantic: number;
    imageQuality: number;
    resolution: number;
    composition: number;
    sourceReliability: number;
    feedbackAdjustment?: number;
  };
  rankDebug?: {
    semanticMethod: "clip" | "lexical_intent" | "hybrid";
    clipScore?: number;
    subjectCoverage: number;
    intentAlignment: number;
    exclusionPenalty: number;
    sharpnessMeasured: boolean;
    sharpnessVariance?: number;
    dimensionsVerified: boolean;
    feedbackAdjustment: number;
  };
}

export interface ChatSearchProviderStatus {
  id: string;
  name: string;
  configured: boolean;
  ok: boolean;
  count: number;
  durationMs: number;
  error?: string;
}

export interface ChatSearchResults {
  query: string;
  kind: "web" | "images";
  provider: string;
  answer?: string;
  searchId?: string;
  page?: number;
  hasMore?: boolean;
  savedIds?: string[];
  providerStats?: ChatSearchProviderStatus[];
  spec?: {
    subject: string;
    category: string;
    style: string[];
    visualAttributes: string[];
    orientation?: "tall" | "wide" | "square";
  };
  results: ChatSearchResult[];
}

export type ChatWorkspaceTab = "files" | "changes" | "terminal" | "preview" | "problems" | "system";

export interface ChatUiControl {
  action: "gallery_layout" | "gallery_more" | "gallery_fresh" | "open_workspace" | "close_workspace";
  layout?: "hero" | "row" | "grid" | "carousel" | "masonry" | "compare";
  tab?: ChatWorkspaceTab;
}

export type ChatStreamEvent =
  | { type: "task_state"; status: "running" | "working" | "completed" | "interrupted"; detail?: string }
  | { type: "status"; message: string }
  | { type: "assistant_progress"; message: string }
  | { type: "tool_start"; id: string; tool: string; label: string }
  | { type: "tool_result"; id: string; tool: string; label: string; status: "complete" | "error"; search?: ChatSearchResults }
  | ({ type: "ui_control" } & ChatUiControl)
  | { type: "vision_action"; action: "open" | "save" | "reject"; searchId: string; resultId: string; index: number; title?: string }
  | { type: "permission_request"; id: string; title: string; action: string; commandOrPath: string; risk: "low" | "medium" | "high"; scope: "once" | "session"; details?: ChatActionDetails }
  | { type: "skill_artifact"; artifact: SkillGuiArtifact }
  | { type: "message_saved"; role: "user" | "assistant"; dbId: number }
  | { type: "subagent_plan"; runs: Array<{ id: string; role: ChatSubagentRole; goal: string }> }
  | { type: "subagent_spawn"; id: string; role: ChatSubagentRole; goal: string; maxSteps?: number }
  /** `step` marks a new model step; `tool` names the tool now running, and `tool: ""` clears it. */
  | { type: "subagent_status"; id: string; message: string; state?: ChatSubagentActivity; step?: number; tool?: string }
  | { type: "subagent_message"; id: string; from: "dione" | ChatSubagentRole; to: "dione" | ChatSubagentRole; text: string }
  | { type: "subagent_done"; id: string; summary: string; elapsedMs: number; issues?: string[]; confidence?: "low" | "medium" | "high" }
  | { type: "subagent_error"; id: string; error: string; elapsedMs: number }
  | ({ type: "context_usage" } & ChatContextUsage)
  /** Sent after `done`; the stream stays open briefly for it. */
  | { type: "follow_ups"; items: string[] }
  /** Sent after `done` when the first real task names the conversation. */
  | { type: "title"; title: string }
  | { type: "done"; response: string }
  | { type: "error"; error: string };

export interface ChatSession {
  id: string;
  title: string;
  updatedAt: string;
  mode: ChatMode;
  modeIsolated?: boolean;
  rpCharacterId?: string;
  rpCharacterName?: string;
  rpCharacterImageUrl?: string;
  taskState?: { status: "running" | "working" | "completed" | "interrupted"; updatedAt: string; detail?: string };
  chessState?: SkillGuiArtifact;
  messages: Message[];
}

export type ArtifactKind = "youtube" | "image" | "download" | "link";

export interface ExtractedArtifact {
  url: string;
  label: string;
  kind: ArtifactKind;
  isSameDomain: boolean;
  hostname: string;
  filename: string;
  youtubeId?: string;
}
