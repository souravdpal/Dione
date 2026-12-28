/** Shared shapes for the coding workspace IDE: explorer, terminal stream, and Problems tab. */

/** M modified, A added, U untracked (git status for git projects, otherwise against the workspace baseline). */
export type WorkspaceFileStatus = "M" | "A" | "U";

export interface WorkspaceTreeEntry {
  path: string;
  type: "file" | "dir";
  size?: number;
  /** node_modules, .next, and similar folders: listed but not expanded. */
  generated?: boolean;
}

export interface WorkspaceTreeResponse {
  entries: WorkspaceTreeEntry[];
  truncated: boolean;
  statuses: Record<string, WorkspaceFileStatus>;
  statusSource: "git" | "workspace";
}

export interface WorkspaceFileResponse {
  path: string;
  size: number;
  sha256?: string;
  content?: string;
  /** What the user last accepted; differs from `content` while Dione's edits await review. */
  base?: string;
  state?: string;
  binary?: boolean;
  tooLarge?: boolean;
  mime?: string;
}

/** One NDJSON line from POST /api/workspace/terminal. */
export type WorkspaceTerminalEvent =
  | { type: "start"; logName: string; cwd: string }
  | { type: "output"; text: string }
  | { type: "exit"; code: number | null; durationMs?: number; stopped?: boolean }
  /** The command keeps running after the request; output keeps streaming until it exits or the client disconnects. */
  | { type: "background"; logName: string; gui?: boolean; urls?: string[] }
  | { type: "cd"; cwd: string }
  | { type: "error"; error: string };

export interface WorkspaceLogEntry {
  path: string;
  actor: "user" | "dione";
  cwd: string;
  command: string;
  exitCode: number | null;
  durationMs: number | null;
  /** The start of the output, or its end while the command is still running. */
  output: string;
  truncated: boolean;
  updatedAt: string;
  background?: boolean;
  gui?: boolean;
}

/** A background run (server, game, desktop program) that is still running; `log` is its logs/ file name. */
export interface WorkspaceProcess {
  log: string;
  command: string;
  cwd: string;
  gui?: boolean;
  server?: boolean;
  startedAt?: string;
  urls?: string[];
}

/** Asks the Terminal tab to run a command, for example from the editor's Run button. */
export interface WorkspaceRunRequest {
  id: number;
  command: string;
  cwd: string;
  background?: boolean;
  gui?: boolean;
}

export interface WorkspaceDiagnostic {
  path: string;
  line: number;
  column: number;
  severity: "error" | "warning";
  code?: string;
  message: string;
  source: "tsc" | "python";
}

export interface WorkspaceProblemsResponse {
  diagnostics: WorkspaceDiagnostic[];
  notes: string[];
  checkedAt: string;
}
