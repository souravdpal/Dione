export interface LineDiff {
  /** Unified diff text with 3 lines of context; empty when the inputs are identical. */
  diff: string;
  additions: number;
  deletions: number;
  /** The inputs were too large for an exact diff, so the whole file is shown as replaced. */
  approximate: boolean;
}

const MAX_LCS_CELLS = 4_000_000;
const CONTEXT = 3;

type Op = { type: " " | "-" | "+"; line: string; oldNo: number; newNo: number };

function splitLines(text: string) {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function lcsOps(a: string[], b: string[]): Op[] {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const table = new Uint32Array(rows * cols);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * cols + j] = a[i] === b[j] ? table[(i + 1) * cols + j + 1] + 1 : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { ops.push({ type: " ", line: a[i], oldNo: i + 1, newNo: j + 1 }); i++; j++; }
    else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) { ops.push({ type: "-", line: a[i], oldNo: i + 1, newNo: j }); i++; }
    else { ops.push({ type: "+", line: b[j], oldNo: i, newNo: j + 1 }); j++; }
  }
  for (; i < a.length; i++) ops.push({ type: "-", line: a[i], oldNo: i + 1, newNo: j });
  for (; j < b.length; j++) ops.push({ type: "+", line: b[j], oldNo: i, newNo: j + 1 });
  return ops;
}

/** Line-based unified diff for previews (approval cards, workspace changes). Not a patch generator. */
export function unifiedDiff(oldText: string, newText: string, oldLabel = "a", newLabel = "b", maxChars = 100_000): LineDiff {
  if (oldText === newText) return { diff: "", additions: 0, deletions: 0, approximate: false };
  const a = splitLines(oldText);
  const b = splitLines(newText);
  // Trim the shared prefix and suffix so the quadratic part only covers the changed middle.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const approximate = (midA.length + 1) * (midB.length + 1) > MAX_LCS_CELLS;
  const middle: Op[] = approximate
    ? [...midA.map((line, k) => ({ type: "-" as const, line, oldNo: start + k + 1, newNo: start })), ...midB.map((line, k) => ({ type: "+" as const, line, oldNo: endA, newNo: start + k + 1 }))]
    : lcsOps(midA, midB).map((op) => ({ ...op, oldNo: op.oldNo + start, newNo: op.newNo + start }));
  const ops: Op[] = [
    ...a.slice(0, start).map((line, k) => ({ type: " " as const, line, oldNo: k + 1, newNo: k + 1 })),
    ...middle,
    ...a.slice(endA).map((line, k) => ({ type: " " as const, line, oldNo: endA + k + 1, newNo: endB + k + 1 })),
  ];

  const additions = ops.filter((op) => op.type === "+").length;
  const deletions = ops.filter((op) => op.type === "-").length;
  const out = [`--- ${oldLabel}`, `+++ ${newLabel}`];
  let index = 0;
  while (index < ops.length) {
    while (index < ops.length && ops[index].type === " ") index++;
    if (index >= ops.length) break;
    const hunkStart = Math.max(0, index - CONTEXT);
    let hunkEnd = index;
    let quiet = 0;
    while (hunkEnd < ops.length && quiet <= CONTEXT * 2) {
      quiet = ops[hunkEnd].type === " " ? quiet + 1 : 0;
      hunkEnd++;
    }
    hunkEnd = Math.min(ops.length, hunkEnd - Math.max(0, quiet - CONTEXT));
    const hunk = ops.slice(hunkStart, hunkEnd);
    const oldStart = hunk.find((op) => op.type !== "+")?.oldNo ?? hunk[0].oldNo;
    const newStart = hunk.find((op) => op.type !== "-")?.newNo ?? hunk[0].newNo;
    const oldCount = hunk.filter((op) => op.type !== "+").length;
    const newCount = hunk.filter((op) => op.type !== "-").length;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of hunk) out.push(`${op.type}${op.line}`);
    index = hunkEnd;
  }
  let diff = out.join("\n");
  if (diff.length > maxChars) diff = `${diff.slice(0, maxChars)}\n… diff truncated …`;
  return { diff, additions, deletions, approximate };
}
