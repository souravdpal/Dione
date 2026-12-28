/**
 * Shared checks for workspace shell commands, used by the IDE terminal route and
 * by Dione's own run_shell calls. Hard blocks (protected branches, credential
 * reads) live in `lib/git-guard.ts`; these only decide what needs approval.
 */

const NETWORK_COMMAND_RE = /(?:\b(?:curl|wget)\b|\bgit\s+(?:clone|fetch|pull|submodule\s+update)\b|\b(?:npm|npx)\b(?:\s+--?[\w=-]+)*\s+(?:install|i|ci|add|update|exec|create|init)\b|\bnpx\b|\bpnpm\b(?:\s+--?[\w=-]+)*\s+(?:install|i|add|update|dlx|create|fetch)\b|\byarn\b(?:\s+--?[\w=-]+)*\s+(?:install|add|upgrade|create|dlx)\b|\bbunx\b|\bbun\b(?:\s+--?[\w=-]+)*\s+(?:install|add|x|create)\b|\b(?:pip3?|python(?:3(?:\.\d+)?)?\s+-m\s+pip)\s+install\b|\buv\s+(?:pip\s+install|add|sync|run\s+--with)\b|\bcargo\s+(?:install|add|update)\b|\bgo\s+(?:install|get)\b|\bdotnet\s+(?:add\s+package|restore)\b)/i;

export function isNetworkCommand(command: string) {
  return NETWORK_COMMAND_RE.test(command);
}

const SYSTEM_PATH = String.raw`\/(?:etc|usr|bin|sbin|lib|lib64|boot|sys|proc|root|var|opt|dev\/(?!null\b|stdout\b|stderr\b|tty\b))`;
const SYSTEM_WRITE_RES: Array<[RegExp, string]> = [
  [/(?:^|[;&|(]\s*|\s)(?:sudo|su|doas|pkexec)\b/, "runs as another user"],
  [new RegExp(String.raw`(?:>>?|\btee\b(?:\s+-a)?)\s*${SYSTEM_PATH}`), "writes to a system path"],
  [new RegExp(String.raw`\b(?:cp|mv|install|ln|rsync)\b[^;&|\n]*\s${SYSTEM_PATH}\S*\s*(?:$|[;&|\n])`), "copies into a system path"],
  [/\bdd\b[^;&|\n]*\bof=\/(?!workspace\b|tmp\b)/, "writes a raw device or system file"],
  [/\bmkfs(?:\.\w+)?\b|\bwipefs\b|\bfdisk\b|\bparted\b/, "formats a disk"],
  [/\b(?:chmod|chown|chgrp)\b[^;&|\n]*\s-[a-zA-Z]*R[a-zA-Z]*\b[^;&|\n]*\s(?:\/|~)(?:\s|$)/, "changes permissions recursively from / or ~"],
  [/\b(?:shutdown|reboot|poweroff|halt)\b|\bsystemctl\s+(?:start|stop|restart|disable|enable|mask|poweroff|reboot)\b/, "controls the system"],
  [/:\s*\(\s*\)\s*\{[^}]*:\s*\|\s*:/, "is a fork bomb"],
];

/** Commands that delete work or touch the system: the terminal asks before running them. */
export function destructiveCommandReason(command: string): string | null {
  for (const segment of command.split(/(?:&&|\|\||[;|\n])/)) {
    const words = segment.trim().split(/\s+/);
    const rmIndex = words.findIndex((word) => word === "rm" || word.endsWith("/rm"));
    if (rmIndex >= 0) {
      const flags = words.slice(rmIndex + 1).filter((word) => word.startsWith("-"));
      const recursive = flags.some((flag) => flag === "--recursive" || /^-[a-zA-Z]*[rR]/.test(flag));
      const force = flags.some((flag) => flag === "--force" || /^-[a-zA-Z]*f/.test(flag));
      if (recursive && force) return "deletes files recursively without prompting (rm -rf)";
    }
  }
  if (/\bfind\b[^;&|\n]*(?:\s-delete\b|-exec\s+rm\b)/.test(command)) return "deletes the files that find matches";
  if (/\bgit\b[^;&|\n]*\bclean\b[^;&|\n]*\s-[a-zA-Z]*f/.test(command)) return "deletes untracked files (git clean -f)";
  if (/\bgit\b[^;&|\n]*\breset\b[^;&|\n]*\s--hard\b/.test(command)) return "discards uncommitted changes (git reset --hard)";
  if (/\bgit\b[^;&|\n]*\bpush\b[^;&|\n]*(?:\s--force(?:-with-lease|-if-includes)?\b|\s-[a-zA-Z]*f\b|\s\+[^\s+]+)/.test(command)) return "rewrites remote history (git push --force)";
  for (const [pattern, reason] of SYSTEM_WRITE_RES) if (pattern.test(command)) return reason;
  return null;
}

const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const AUTH_HEADER = /(\bauthorization\b["']?\s*[:=]\s*["']?(?:(?:bearer|basic|token)\s+)?|\bbearer\s+)([^\s"',;]+)/gi;
const SECRET_ASSIGNMENT = /((?<![\w-])[\w.-]*?(?:api[_-]?key|secret(?:[_-]?key)?|token|passw(?:or)?d|pwd|private[_-]?key|credentials?|access[_-]?key(?:[_-]?id)?)(?![\w-])["']?\s*[:=]\s*["']?)([^\s"',;]+)/gi;
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)[^/\s@]+@/gi;
const SECRET_SHAPES = /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{30,})\b/g;

/** Mirrors `_redact_sensitive` in skills/manage-files/skill.py; keep the two in step. */
export function redactSecrets(text: string) {
  return text
    .replace(PRIVATE_KEY_BLOCK, "[REDACTED PRIVATE KEY]")
    .replace(AUTH_HEADER, "$1[REDACTED]")
    .replace(SECRET_ASSIGNMENT, "$1[REDACTED]")
    .replace(URL_CREDENTIALS, "$1[REDACTED]@")
    .replace(SECRET_SHAPES, "[REDACTED]");
}
