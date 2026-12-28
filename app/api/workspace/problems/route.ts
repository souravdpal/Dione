import path from "node:path";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { redactSecrets } from "@/lib/workspace/command-safety";
import { newShellLogName, runWorkspaceShell, takeRuntimeLog, workspaceRoot } from "@/lib/workspace/server";
import type { WorkspaceDiagnostic, WorkspaceProblemsResponse } from "@/interface/workspace";

const PYTHON_CHECK = String.raw`
import os
skip = {"node_modules", ".venv", "venv", ".git", "__pycache__", "dist", "build", ".next", ".cache"}
count = 0
for top, dirs, files in os.walk("."):
    dirs[:] = sorted(d for d in dirs if d not in skip)
    for name in sorted(files):
        if not name.endswith(".py") or count >= 400:
            continue
        count += 1
        path = os.path.join(top, name)[2:]
        try:
            with open(path, "rb") as handle:
                compile(handle.read(), path, "exec")
        except SyntaxError as error:
            message = (error.msg or "Syntax error").replace("\n", " ")
            print(f"== PY {path}:{error.lineno or 1}:{error.offset or 1}: {message}")
        except (OSError, ValueError):
            pass
`;

/** tsc for each tsconfig root (nearest three, dependencies installed) plus a Python syntax pass over the project. */
const CHECK_COMMAND = [
  "find . -name tsconfig.json -not -path '*/node_modules/*' -not -path '*/.next/*' -maxdepth 4 2>/dev/null | sort | head -3 | while IFS= read -r cfg; do",
  "  r=$(dirname \"$cfg\")",
  "  if [ -x \"$r/node_modules/.bin/tsc\" ]; then echo \"== ROOT $r\"; (cd \"$r\" && timeout 240 node_modules/.bin/tsc --noEmit -p . --pretty false 2>&1 | head -400); echo \"== END $r\"",
  "  else echo \"== SKIP $r\"; fi",
  "done",
  `python3 - <<'DIONE_PY'\n${PYTHON_CHECK}\nDIONE_PY`,
  "echo '== DONE'",
].join("\n");

const TSC_LINE = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/;
const PY_LINE = /^== PY (.+?):(\d+):(\d+): (.*)$/;

function parseProblems(output: string): WorkspaceProblemsResponse {
  const diagnostics: WorkspaceDiagnostic[] = [];
  const notes: string[] = [];
  let tscRoot: string | null = null;
  let last: WorkspaceDiagnostic | null = null;
  let tscRuns = 0;
  for (const line of output.split("\n")) {
    const root = line.match(/^== ROOT (.+)$/);
    if (root) { tscRoot = root[1].replace(/^\.\/?/, ""); tscRuns++; continue; }
    if (/^== END /.test(line)) { tscRoot = null; last = null; continue; }
    const skipped = line.match(/^== SKIP (.+)$/);
    if (skipped) { notes.push(`TypeScript is not installed in ${skipped[1] === "." ? "the project" : skipped[1]}; run npm install in the terminal to check it.`); continue; }
    const py = line.match(PY_LINE);
    if (py) {
      diagnostics.push({ path: py[1], line: Number(py[2]), column: Number(py[3]), severity: "error", message: py[4], source: "python" });
      continue;
    }
    if (tscRoot === null) continue;
    const tsc = line.match(TSC_LINE);
    if (tsc) {
      last = { path: path.posix.normalize(path.posix.join(tscRoot || ".", tsc[1])).replace(/^\.\//, ""), line: Number(tsc[2]), column: Number(tsc[3]), severity: tsc[4] as "error" | "warning", code: tsc[5], message: tsc[6], source: "tsc" };
      diagnostics.push(last);
    } else if (last && /^\s+\S/.test(line)) {
      last.message = `${last.message}\n${line.trim()}`.slice(0, 2000);
    } else if (line.trim() && !last) {
      notes.push(line.trim().slice(0, 300));
    }
  }
  if (!tscRuns && !notes.some((note) => note.startsWith("TypeScript"))) notes.push("No tsconfig.json found, so TypeScript was not checked.");
  return { diagnostics: diagnostics.slice(0, 500), notes: notes.slice(0, 10), checkedAt: new Date().toISOString() };
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Please sign in to check the workspace." }, { status: 401 });
  let input: Record<string, unknown>;
  try { input = await request.json() as Record<string, unknown>; } catch { return NextResponse.json({ error: "Invalid JSON request body." }, { status: 400 }); }
  if (typeof input?.conversationId !== "string") return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const root = await workspaceRoot(user.id, input.conversationId);
  if (!root) return NextResponse.json({ error: "Workspace not found." }, { status: 404 });
  const logName = newShellLogName();
  const run = await runWorkspaceShell(user.id, input.conversationId, CHECK_COMMAND, {
    shell: { actor: "system", logName }, networkPolicy: "off", timeoutSeconds: 290, signal: AbortSignal.any([request.signal, AbortSignal.timeout(300_000)]),
  });
  const output = await takeRuntimeLog(root, logName) || run.output;
  if (!output.includes("== DONE")) {
    return NextResponse.json({ error: redactSecrets(run.error || "The check did not finish. Try again, or run it in the terminal to see why.") }, { status: 502 });
  }
  return NextResponse.json(parseProblems(redactSecrets(output)), { headers: { "Cache-Control": "private, no-store" } });
}
