/**
 * Final-answer critic. Deterministic checks run on every reply; one model review
 * runs for research and chart turns. The caller performs at most one correction
 * pass from the returned issues, then applies `sanitizeReply` to the final text.
 */

export type CriticIssueKind =
  | "unverified_link"
  | "meta_summary"
  | "ungrounded"
  | "category_mixing"
  | "chart"
  | "formatting"
  | "code_check"
  | "unbacked_visual"
  | "stale";

export interface CriticIssue {
  kind: CriticIssueKind;
  detail: string;
}

export interface ChartEvidence {
  title: string;
  chartType: string;
  labels: string[];
  values: number[];
}

export interface CodeCheckResult {
  ok: boolean;
  skipped: boolean;
  output: string;
}

export interface ToolEvidenceRecord {
  tool: string;
  skillId?: string;
  functionName?: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
  isError: boolean;
}

const WEB_TOOLS = new Set(["web_search", "delegate_subagents"]);
const WEB_SKILL_FUNCTIONS = new Set(["search_text", "fetch_site", "search_news"]);
const CHECK_COMMAND_RE = /\b(?:tsc|pytest|py_compile|compileall|vitest|jest|npm\s+(?:run\s+)?(?:test|typecheck|lint|build)|pnpm\s+(?:run\s+)?(?:test|typecheck)|cargo\s+(?:test|check|build)|go\s+(?:test|vet|build)|mypy|ruff|eslint)\b/i;

/** Collects what this turn's tools actually returned, for grounding and code checks. */
export function createTurnEvidence() {
  let usedWebTools = false;
  let workspaceDirty = false;
  const charts: ChartEvidence[] = [];
  const changedFiles = new Set<string>();

  return {
    record(call: ToolEvidenceRecord) {
      if (call.isError) return;
      if (WEB_TOOLS.has(call.tool) && call.args.kind !== "images") usedWebTools = true;
      if (call.skillId === "web" && call.functionName && WEB_SKILL_FUNCTIONS.has(call.functionName)) usedWebTools = true;
      if (call.skillId === "visual-explainer" && call.functionName === "show_chart") {
        const labels = Array.isArray(call.args.labels) ? call.args.labels.map((label) => String(label).slice(0, 80)) : [];
        const values = Array.isArray(call.args.values) ? call.args.values.map(Number).filter(Number.isFinite) : [];
        if (labels.length && labels.length === values.length) {
          charts.push({ title: String(call.args.title ?? "Chart").slice(0, 160), chartType: String(call.args.chart_type ?? "bar"), labels, values });
        }
      }
      if (call.skillId === "manage-files" && call.functionName === "run_shell") {
        const changed = Array.isArray(call.result.changed_files) ? call.result.changed_files.filter((file): file is string => typeof file === "string") : [];
        if (changed.length) {
          workspaceDirty = true;
          for (const file of changed) changedFiles.add(file);
        } else if (CHECK_COMMAND_RE.test(String(call.args.command ?? "")) && call.result.ok === true) {
          workspaceDirty = false;
        }
      }
    },
    get usedWebTools() { return usedWebTools; },
    get charts() { return charts; },
    /** Source files edited after the last passing check in this turn. */
    uncheckedChanges(): string[] {
      return workspaceDirty ? [...changedFiles] : [];
    },
  };
}

export type TurnEvidence = ReturnType<typeof createTurnEvidence>;

// --- Links ---------------------------------------------------------------

const MARKDOWN_LINK_RE = /(!?)\[([^\]\n]{0,300})\]\((https?:\/\/[^\s()<>]+(?:\([^\s()<>]*\)[^\s()<>]*)*)\)/g;
const BARE_URL_RE = /https?:\/\/[^\s<>"'`\\\]()]+(?:\([^\s<>"'`\\()]*\)[^\s<>"'`\\\]()]*)*/g;

export function canonicalUrl(raw: string): string {
  const trimmed = raw.trim().replace(/[.,;:!?]+$/, "");
  try {
    const url = new URL(trimmed);
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_.+|ref|ref_src|fbclid|gclid|mc_cid|mc_eid)$/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    const host = url.hostname.toLowerCase().replace(/^(?:www|m)\./, "");
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    return `${host}${pathname}${url.search}`;
  } catch {
    return trimmed.toLowerCase();
  }
}

/** Every URL that appears in tool output, search context, or the conversation so far. */
export function verifiedUrlSet(texts: string[]): Set<string> {
  const urls = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    const decoded = text
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\\//g, "/");
    for (const match of decoded.matchAll(BARE_URL_RE)) urls.add(canonicalUrl(match[0]));
  }
  return urls;
}

/** Applies `transform` to prose only, leaving fenced code blocks untouched. */
function mapOutsideCode(text: string, transform: (prose: string) => string) {
  return text.split(/(```[\s\S]*?(?:```|$))/).map((part, index) => index % 2 === 1 ? part : transform(part)).join("");
}

function replyLinks(text: string) {
  const links: Array<{ label: string; url: string; image: boolean }> = [];
  mapOutsideCode(text, (prose) => {
    for (const match of prose.matchAll(MARKDOWN_LINK_RE)) links.push({ image: match[1] === "!", label: match[2], url: match[3] });
    const withoutMarkdown = prose.replace(MARKDOWN_LINK_RE, " ");
    for (const match of withoutMarkdown.matchAll(BARE_URL_RE)) links.push({ image: false, label: "", url: match[0] });
    return prose;
  });
  return links;
}

function unverifiedLinks(text: string, verified: Set<string>) {
  return [...new Set(replyLinks(text).filter((link) => !link.image && !verified.has(canonicalUrl(link.url))).map((link) => link.url))];
}

// --- Deterministic review ------------------------------------------------

const META_SUMMARY_RE = /\b(?:I(?:'ve| have)?\s+(?:searched|looked (?:it )?up|gathered|compiled|found (?:several|some|a few|multiple) (?:sources|results|articles))|here(?:'s| is) a (?:brief )?(?:summary|overview) of (?:the|what) (?:sources|results|search)|the (?:sources|results|articles) (?:discuss|cover|mention|provide|offer)|(?:you can|feel free to) (?:check|visit|read) the (?:sources|links|results))\b/i;

function numberAppears(value: number, evidence: string) {
  const forms = new Set<string>([String(value)]);
  if (!Number.isInteger(value)) {
    forms.add(value.toFixed(1));
    forms.add(value.toFixed(2));
  } else if (Math.abs(value) >= 1000) {
    forms.add(value.toLocaleString("en-US"));
  }
  return [...forms].some((form) => new RegExp(`(?<![\\d.])${form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\d])`).test(evidence));
}

export interface ReplyReviewInput {
  reply: string;
  verifiedUrls: Set<string>;
  checkLinks: boolean;
  usedWebTools: boolean;
  charts: ChartEvidence[];
  evidenceText: string;
  codeCheck?: CodeCheckResult;
  /** Present when the turn tried to find images; `shown` is true only if a gallery with results was attached. */
  imageSearch?: { shown: boolean; subject: string };
  /** Enables the stale-year check on web turns. */
  currentYear?: number;
}

// --- Math and recency ------------------------------------------------------

/** Returns what is wrong with the reply's LaTeX, or null when every delimiter and environment is balanced. */
export function findLatexProblem(text: string): string | null {
  const problems: string[] = [];
  mapOutsideCode(text, (prose) => {
    const withoutInlineCode = prose.replace(/`[^`\n]*`/g, " ");
    const display = (withoutInlineCode.match(/(?<!\\)\$\$/g) ?? []).length;
    if (display % 2) problems.push("a `$$` display block is not closed");
    const openParen = (withoutInlineCode.match(/\\\(/g) ?? []).length;
    const closeParen = (withoutInlineCode.match(/\\\)/g) ?? []).length;
    if (openParen !== closeParen) problems.push("`\\(` and `\\)` do not pair up");
    const openBracket = (withoutInlineCode.match(/\\\[/g) ?? []).length;
    const closeBracket = (withoutInlineCode.match(/\\\]/g) ?? []).length;
    if (openBracket !== closeBracket) problems.push("`\\[` and `\\]` do not pair up");
    const environments: string[] = [];
    for (const match of withoutInlineCode.matchAll(/\\(begin|end)\{([a-zA-Z*]+)\}/g)) {
      if (match[1] === "begin") environments.push(match[2]);
      else if (environments.pop() !== match[2]) {
        problems.push(`\\end{${match[2]}} does not match its \\begin`);
        break;
      }
    }
    if (environments.length) problems.push(`\\begin{${environments[environments.length - 1]}} is never closed`);
    for (const math of withoutInlineCode.matchAll(/\$\$([\s\S]+?)\$\$|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g)) {
      const body = (math[1] ?? math[2] ?? math[3] ?? "").replace(/\\[{}]/g, "");
      let depth = 0;
      for (const char of body) {
        depth += char === "{" ? 1 : char === "}" ? -1 : 0;
        if (depth < 0) break;
      }
      if (depth !== 0) {
        problems.push(`braces are unbalanced in \`${body.trim().slice(0, 40)}\``);
        break;
      }
    }
    return prose;
  });
  return problems.length ? [...new Set(problems)].slice(0, 3).join("; ") : null;
}

const YEAR = String.raw`(19[5-9]\d|20\d\d)`;
const CURRENT_YEAR_CLAIM_RE = new RegExp([
  String.raw`\bas of (?:(?:early|mid|late|[A-Z][a-z]+) )?${YEAR}\b`,
  String.raw`\b(?:latest|most recent|newest|current) (?:available )?(?:data|figures?|numbers?|estimates?|statistics|stats|reports?|counts?|census|survey|rankings?|release|version)\b[^.\n]{0,60}?\b${YEAR}\b`,
  String.raw`\bthis year \(?${YEAR}\b`,
  String.raw`\b(?:currently|right now|today),? in ${YEAR}\b`,
].join("|"), "gi");
const YEAR_RE = /\b(?:19[5-9]\d|20\d\d)\b/g;

/** The reply calls an old year current ("as of 2023", "latest data … 2022") while the evidence has newer dated information. */
export function findStaleYearClaim(reply: string, evidence: string, currentYear: number): string | null {
  const evidenceYears = [...evidence.matchAll(YEAR_RE)].map((match) => Number(match[0])).filter((year) => year <= currentYear);
  if (!evidenceYears.length) return null;
  const newestEvidence = Math.max(...evidenceYears);
  const prose = reply.replace(/```[\s\S]*?```/g, " ");
  for (const match of prose.matchAll(CURRENT_YEAR_CLAIM_RE)) {
    const year = Number(match.slice(1).find(Boolean));
    if (year <= currentYear - 2 && newestEvidence > year) {
      return `"${match[0].slice(0, 120)}" presents ${year} as current, but the sources include ${newestEvidence} information (it is now ${currentYear}). Use the newest dated figures, or say plainly that the newest data found is from ${year}.`;
    }
  }
  return null;
}

// --- Image claims --------------------------------------------------------

const GALLERY_OPEN_RE = /<(?:hina|dione|vina)-gallery\b/i;
const IMAGE_NOUN_RE = /\b(?:pics?|pictures?|photos?|photographs?|images?|shots?|snaps?|visuals?|gallery|galleries|portraits?|wallpapers?|selfies?|(?:iconic|best|favou?rite|signature|classic|her|his|their|some|these|those) looks)\b/i;
const IMAGE_PRESENT_RE = /\b(?:here(?:'s|’s| is| are)|i(?:'ve|’ve| have)?\s+(?:just\s+|also\s+)?(?:pulled|found|gathered|grabbed|rounded|put|attached|shared|brought|collected|picked|got|added|included)|(?:pulled|rounded) up|take a look|check (?:out|these|them)|feast your eyes|as you can see|showing|enjoy|above|below|these (?:pics?|pictures?|photos?|images?|shots?|looks))\b/i;
const IMAGE_NEGATION_RE = /\b(?:couldn't|couldn’t|could not|can't|can’t|cannot|unable|failed|fails|didn't|didn’t|did not|wasn't|wasn’t|was not|isn't|isn’t|no (?:images?|photos?|pictures?|pics?|results?|gallery)|nothing came back|not (?:able|available|attached))\b/i;
const SENTENCE_SPLIT_RE = /(?<=[.!?…])\s+/;

function claimsImagesInSentence(sentence: string) {
  return IMAGE_NOUN_RE.test(sentence) && IMAGE_PRESENT_RE.test(sentence) && !IMAGE_NEGATION_RE.test(sentence);
}

/** True when prose (outside code) says images are shown, attached, or above/below. */
export function claimsImagesShown(text: string): boolean {
  const prose = text.replace(/```[\s\S]*?```/g, " ");
  if (GALLERY_OPEN_RE.test(prose)) return true;
  return prose.split(/\n+/).some((line) => line.split(SENTENCE_SPLIT_RE).some(claimsImagesInSentence));
}

/**
 * Deterministic last resort when no images were shown but the reply still says
 * otherwise: drop the claiming sentences and say plainly that the search failed.
 */
export function replaceImageClaims(text: string, subject: string): string {
  const notice = `I couldn't show images of ${subject || "that"} this time — the image search didn't return anything I could display. Try again in a moment.`;
  const kept = text
    .replace(GALLERY_TAG_RE, "")
    .split("\n")
    .map((line) => line.split(SENTENCE_SPLIT_RE).filter((sentence) => !claimsImagesInSentence(sentence)).join(" "))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return kept.length >= 80 ? `${notice}\n\n${kept}` : notice;
}

export function findReplyIssues(input: ReplyReviewInput): CriticIssue[] {
  const issues: CriticIssue[] = [];
  if (input.checkLinks) {
    const unverified = unverifiedLinks(input.reply, input.verifiedUrls);
    if (unverified.length) {
      issues.push({ kind: "unverified_link", detail: `These links were not returned by any tool this turn: ${unverified.slice(0, 6).join(", ")}. Use only URLs from the results, or drop the link.` });
    }
  }
  if (input.usedWebTools && input.reply.length < 900 && !replyLinks(input.reply).length && META_SUMMARY_RE.test(input.reply)) {
    issues.push({ kind: "meta_summary", detail: "The reply describes the search instead of answering. Write the actual facts, figures, and dates, and link each source as [Title](exact_url)." });
  }
  if (input.usedWebTools && input.evidenceText) {
    for (const chart of input.charts) {
      const missing = chart.values.filter((value) => !numberAppears(value, input.evidenceText));
      if (missing.length > Math.max(1, chart.values.length * 0.4)) {
        issues.push({ kind: "chart", detail: `Chart "${chart.title}": ${missing.length} of ${chart.values.length} values (${missing.slice(0, 5).join(", ")}) do not appear in the fetched sources. Say plainly which figures could not be verified.` });
      }
    }
  }
  if (input.codeCheck && !input.codeCheck.ok && !input.codeCheck.skipped) {
    issues.push({ kind: "code_check", detail: `The workspace check failed after this turn's edits:\n${input.codeCheck.output.slice(0, 3000)}` });
  }
  if (input.imageSearch && !input.imageSearch.shown && claimsImagesShown(input.reply)) {
    issues.push({ kind: "unbacked_visual", detail: `Every image search for "${input.imageSearch.subject}" failed or returned nothing, so no images are shown in chat. Do not say you pulled up, found, attached, or are showing images, and do not describe a gallery. Say plainly that the image search did not work this time, then help in text if you can.` });
  }
  if ((input.reply.match(/^\s*```/gm) ?? []).length % 2 === 1) {
    issues.push({ kind: "formatting", detail: "A code block is not closed." });
  }
  const latex = findLatexProblem(input.reply);
  if (latex) {
    issues.push({ kind: "formatting", detail: `The math markup is broken: ${latex}. Write inline math as \\( … \\) and display math as $$ … $$ on their own lines, with balanced braces, including inside tables and lists.` });
  }
  if (input.usedWebTools && input.currentYear && input.evidenceText) {
    const stale = findStaleYearClaim(input.reply, input.evidenceText, input.currentYear);
    if (stale) issues.push({ kind: "stale", detail: stale });
  }
  return issues;
}

// --- Model review --------------------------------------------------------

const MODEL_ISSUE_KINDS = new Set<CriticIssueKind>(["ungrounded", "category_mixing", "chart", "meta_summary", "formatting", "stale"]);

export function buildModelReviewMessages(input: { userRequest: string; reply: string; evidenceText: string; charts: ChartEvidence[]; today?: string }) {
  const charts = input.charts.length
    ? `\n\nCharts rendered this turn:\n${input.charts.map((chart) => `- "${chart.title}" (${chart.chartType}): ${chart.labels.map((label, index) => `${label}=${chart.values[index]}`).join(", ")}`).join("\n").slice(0, 3000)}`
    : "";
  return [
    {
      role: "system" as const,
      content: [
        "You are a strict reviewer of an assistant's final answer. Check only these points against the evidence:",
        "1. Grounding: every specific fact, number, date, and name in the answer is supported by the evidence (general knowledge phrasing is fine).",
        "2. No category mixing: lists, tables, and charts compare like with like (one metric, one survey question, one category per chart or ranking).",
        "3. Charts: pie or donut charts only for parts of one whole that sum to about 100%; otherwise a bar chart. Chart values match the evidence.",
        "4. The answer gives the actual content the user asked for, not a description of having searched.",
        `5. Recency: when the user wants the latest or current information, the answer uses the newest dated facts in the evidence and never presents an older year as current${input.today ? ` (today is ${input.today})` : ""}.`,
        "Report only concrete problems. Return JSON only: {\"issues\":[{\"kind\":\"ungrounded|category_mixing|chart|meta_summary|formatting|stale\",\"detail\":\"what is wrong and how to fix it\"}]}. Return {\"issues\":[]} when the answer is sound.",
      ].join("\n"),
    },
    {
      role: "user" as const,
      content: `User request:\n${input.userRequest.slice(0, 2000)}\n\nEvidence from tools:\n${input.evidenceText.slice(0, 12_000) || "(none)"}${charts}\n\nAnswer to review:\n${input.reply.slice(0, 8000)}`,
    },
  ];
}

export function parseModelReview(raw: string): CriticIssue[] {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as { issues?: unknown };
    if (!Array.isArray(parsed.issues)) return [];
    return parsed.issues.flatMap((item): CriticIssue[] => {
      if (!item || typeof item !== "object") return [];
      const record = item as Record<string, unknown>;
      const kind = record.kind as CriticIssueKind;
      const detail = typeof record.detail === "string" ? record.detail.trim().slice(0, 500) : "";
      return MODEL_ISSUE_KINDS.has(kind) && detail ? [{ kind, detail }] : [];
    }).slice(0, 5);
  } catch {
    return [];
  }
}

export function buildRevisionRequest(issues: CriticIssue[]) {
  return [
    "Revise your previous answer to fix these review findings:",
    ...issues.map((issue, index) => `${index + 1}. [${issue.kind}] ${issue.detail}`),
    "Keep everything that was correct, keep the same language and tone, and link sources only as [Title](exact_url) with URLs copied from the tool results. Do not mention this review. Output only the revised answer.",
  ].join("\n");
}

// --- Code checks ---------------------------------------------------------

const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * A bounded check for files edited in the sandboxed project: tsc for TypeScript
 * (nearest tsconfig with a local install), py_compile plus pytest for Python.
 */
export function buildCodeCheckCommand(changedFiles: string[]): string | null {
  const safe = changedFiles.filter((file) => file && !/[\n\r\0]/.test(file) && !file.startsWith("/") && !file.split("/").includes("..")).slice(0, 40);
  const ts = safe.filter((file) => /\.(?:ts|tsx|mts|cts)$/.test(file));
  const py = safe.filter((file) => /\.py$/.test(file));
  if (!ts.length && !py.length) return null;
  const lines = ["status=0", "ran=0"];
  if (ts.length) {
    lines.push(
      "roots=$(for f in " + ts.map(shellQuote).join(" ") + "; do d=$(dirname \"$f\"); while :; do if [ -f \"$d/tsconfig.json\" ]; then echo \"$d\"; break; fi; [ \"$d\" = \".\" ] && break; d=$(dirname \"$d\"); done; done | sort -u | head -3)",
      "while IFS= read -r r; do [ -n \"$r\" ] || continue; if [ -x \"$r/node_modules/.bin/tsc\" ]; then echo \"== tsc --noEmit ($r)\"; ran=1; (cd \"$r\" && node_modules/.bin/tsc --noEmit -p . 2>&1 | head -60; exit ${PIPESTATUS[0]}) || status=1; else echo \"== tsc skipped in $r (dependencies not installed)\"; fi; done <<< \"$roots\"",
    );
  }
  if (py.length) {
    lines.push(
      "py_files=(); for f in " + py.map(shellQuote).join(" ") + "; do [ -f \"$f\" ] && py_files+=(\"$f\"); done",
      "if [ ${#py_files[@]} -gt 0 ]; then echo '== python -m py_compile'; ran=1; python3 -m py_compile \"${py_files[@]}\" 2>&1 | head -40; [ ${PIPESTATUS[0]} -eq 0 ] || status=1; fi",
      "if { [ -d tests ] || ls test_*.py >/dev/null 2>&1; } && python3 -c 'import pytest' 2>/dev/null; then echo '== pytest -q -x'; timeout 120 python3 -m pytest -q -x 2>&1 | tail -40; [ ${PIPESTATUS[0]} -eq 0 ] || status=1; fi",
    );
  }
  lines.push("echo", "if [ \"$ran\" = 0 ]; then echo DIONE_CHECK=skip; exit 0; fi", "[ \"$status\" = 0 ] && echo DIONE_CHECK=pass || echo DIONE_CHECK=fail", "exit $status");
  return lines.join("\n");
}

export function parseCodeCheck(result: Record<string, unknown>): CodeCheckResult {
  const output = typeof result.output === "string" ? result.output : typeof result.stdout_preview === "string" ? result.stdout_preview : "";
  // No pass/fail marker means the sandbox could not run the check at all; that is not a code failure.
  const skipped = !/DIONE_CHECK=(?:pass|fail)/.test(output);
  return { ok: /DIONE_CHECK=pass/.test(output), skipped, output: output.replace(/DIONE_CHECK=\w+\s*/g, "").trim().slice(0, 4000) };
}

// --- Final cleanup -------------------------------------------------------

const LEAKED_BLOCK_RE = /<tool_call>[\s\S]*?<\/tool_call>|<\|[a-z_]{1,40}\|>|^.*HINA_GUI_EVENT.*$/gim;
const LEAKED_LINE_RE = /^\s*\[?\s*(?:skill_[a-z0-9_]+|web_search|run_skill|delegate_subagents|task_done)\s*\(.*\)\s*\]?\s*$|^\s*\{\s*"(?:ok|results|tool_call_id|function|arguments)"\s*:.*\}\s*$/gim;
const GALLERY_TAG_RE = /<\/?(?:hina|dione|vina)-gallery\b[^>]*>/gi;

export function sanitizeReply(text: string, options: { galleryAttached: boolean; verifiedUrls: Set<string>; checkLinks: boolean }) {
  let output = mapOutsideCode(text, (prose) => {
    let next = prose.replace(LEAKED_BLOCK_RE, "").replace(LEAKED_LINE_RE, "");
    if (!options.galleryAttached) next = next.replace(GALLERY_TAG_RE, "");
    if (options.checkLinks) {
      next = next.replace(MARKDOWN_LINK_RE, (full, bang: string, label: string, url: string) => (
        bang || options.verifiedUrls.has(canonicalUrl(url)) ? full : label
      ));
    }
    return next;
  });
  if ((output.match(/^\s*```/gm) ?? []).length % 2 === 1) output = `${output.trimEnd()}\n\`\`\``;
  return output.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
