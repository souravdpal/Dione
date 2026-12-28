import { appendFile, open, readFile } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import path from "node:path";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { getSettings } from "@/lib/setting/settings";
import { gitSafetyViolation } from "@/lib/git-guard";
import { isHostPcOwner } from "@/lib/pc-bridge";
import { destructiveCommandReason, isNetworkCommand, redactSecrets } from "@/lib/workspace/command-safety";
import { newShellLogName, runWorkspaceShell, safeDirectory, safeFilePath, stopWorkspaceProcess, workspaceRoot } from "@/lib/workspace/server";
import type { WorkspaceTerminalEvent } from "@/interface/workspace";

const MAX_STREAM_CHARS = 2_000_000;
const RESULT_LINE = /^\[HINA_RESULT\] exit_code=(-?\d+) duration_ms=([\d.]+)/;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ndjson = (events: WorkspaceTerminalEvent[]) => new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(""), { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });

/** `cd` alone moves the terminal; it never leaves project/. Returns the new cwd or an error message. */
async function resolveCd(project: string, cwd: string, rawTarget: string) {
  const target = rawTarget.trim().replace(/^(["'])(.*)\1$/, "$2");
  if (!target || target === "~" || target === "/" || target === "/workspace/project") return { cwd: "" };
  let next: string;
  if (target.startsWith("/workspace/project/")) next = target.slice("/workspace/project/".length);
  else if (target.startsWith("/") || target.startsWith("~")) return { error: "The terminal stays inside the project folder." };
  else next = path.posix.normalize(path.posix.join(cwd || ".", target));
  next = next.replace(/^\.\/?|\/+$/g, "");
  if (next === "." ) next = "";
  if (next === ".." || next.startsWith("../")) return { error: "The terminal stays inside the project folder." };
  if (next && !(await safeDirectory(project, next))) return { error: `cd: ${target}: no such folder in the project` };
  return { cwd: next };
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Please sign in to use the terminal." }, { status: 401 });
  let input: Record<string, unknown>;
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    input = body as Record<string, unknown>;
  } catch { return NextResponse.json({ error: "Invalid JSON request body." }, { status: 400 }); }
  if (typeof input.conversationId !== "string" || typeof input.command !== "string") return NextResponse.json({ error: "Invalid terminal request." }, { status: 400 });
  const command = input.command.trim();
  if (!command || command.length > 4000 || command.includes("\0")) return NextResponse.json({ error: "Commands must be 1–4000 characters." }, { status: 400 });
  const root = await workspaceRoot(user.id, input.conversationId);
  if (!root) return NextResponse.json({ error: "Workspace not found." }, { status: 404 });
  const project = path.join(root, "project");
  const cwd = typeof input.cwd === "string" ? input.cwd.replace(/^\/+|\/+$/g, "") : "";
  if (cwd && !(await safeDirectory(project, cwd))) return ndjson([{ type: "cd", cwd: "" }, { type: "error", error: `project/${cwd} no longer exists; back at the project root.` }]);

  const cd = command.match(/^cd(?:\s+(.+))?$/);
  if (cd && !/[;&|`$<>(){}\n]/.test(command)) {
    const moved = await resolveCd(project, cwd, cd[1] ?? "");
    return ndjson(moved.error ? [{ type: "error", error: moved.error }] : [{ type: "cd", cwd: moved.cwd ?? "" }]);
  }

  const violation = gitSafetyViolation(command, "user");
  if (violation) return NextResponse.json({ error: violation, blocked: true }, { status: 403 });
  const gui = input.gui === true;
  if (gui && !isHostPcOwner(user.id)) return NextResponse.json({ error: "Desktop windows open only for the admin account, after they turn on \"Use this computer\" in Settings → This Computer & Admin. Run it without a window instead.", blocked: true }, { status: 403 });
  const background = gui || input.background === true;
  const settings = await getSettings(user.id);
  const policy = settings.ok ? settings.sandboxNetworkPolicy ?? "allow" : "off";
  const network = isNetworkCommand(command);
  if (network && policy === "off") return NextResponse.json({ error: "Network access is off for the workspace. Change the network policy in Settings to run this command.", blocked: true }, { status: 403 });
  const reasons = [destructiveCommandReason(command), network && policy === "ask" ? "needs network access" : null].filter((reason): reason is string => Boolean(reason));
  if (reasons.length && input.approved !== true) return NextResponse.json({ needsApproval: true, reasons }, { status: 409 });

  const logName = newShellLogName();
  const logs = path.join(root, "logs");
  const logPath = path.join(logs, logName);
  const abort = new AbortController();
  request.signal.addEventListener("abort", () => abort.abort(), { once: true });
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open_ = true;
      const send = (event: WorkspaceTerminalEvent) => {
        if (!open_) return;
        try { controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); } catch { open_ = false; }
      };
      send({ type: "start", logName, cwd });
      const decoder = new StringDecoder("utf8");
      let offset = 0;
      let header = true;
      let carry = "";
      let sent = 0;
      let result: { code: number; durationMs: number } | null = null;
      const emit = (text: string, final = false) => {
        carry += text;
        if (header) {
          const end = carry.indexOf("\n\n");
          if (end < 0) return;
          carry = carry.slice(end + 2);
          header = false;
        }
        const cut = final ? carry.length : carry.lastIndexOf("\n") + 1;
        if (cut <= 0) return;
        const lines = carry.slice(0, cut);
        carry = carry.slice(cut);
        const visible = lines.split("\n").filter((line) => {
          const match = line.match(RESULT_LINE);
          if (match) result = { code: Number(match[1]), durationMs: Number(match[2]) };
          return !match;
        }).join("\n");
        if (!visible || sent >= MAX_STREAM_CHARS) return;
        const chunk = redactSecrets(visible).slice(0, MAX_STREAM_CHARS - sent);
        sent += chunk.length;
        send({ type: "output", text: sent >= MAX_STREAM_CHARS ? `${chunk}\n… output shortened here; the full log is saved in the workspace …\n` : chunk });
      };
      const pump = async () => {
        const safe = await safeFilePath(logs, logPath);
        if (!safe || safe.info.size <= offset) return;
        const handle = await open(safe.path, "r");
        try {
          const length = Math.min(safe.info.size - offset, 512_000);
          const buffer = Buffer.alloc(length);
          const { bytesRead } = await handle.read(buffer, 0, length, offset);
          offset += bytesRead;
          emit(decoder.write(buffer.subarray(0, bytesRead)));
        } finally { await handle.close(); }
      };

      let finished = false;
      const run = runWorkspaceShell(user.id, input.conversationId as string, command, {
        shell: { cwd, logName, actor: "user", background, gui }, networkPolicy: network && policy === "ask" ? "allow" : policy, timeoutSeconds: 300, signal: abort.signal,
      }).finally(() => { finished = true; });
      try {
        while (!finished) {
          await pump().catch(() => undefined);
          await sleep(150);
        }
        const launched = await run;
        if (launched.running) {
          // Leaving the stream only stops following the log; the program keeps running until stopped from the processes bar.
          send({ type: "background", logName, ...(gui ? { gui: true } : {}), ...(launched.urls?.length ? { urls: launched.urls } : {}) });
          while (!result && !abort.signal.aborted && open_) {
            await pump().catch(() => undefined);
            if (!result) await sleep(250);
          }
          if (abort.signal.aborted || !result) return;
        }
        await pump().catch(() => undefined);
        emit(decoder.end(), true);
        const outcome = launched;
        const stopped = abort.signal.aborted && !launched.running;
        if (stopped) {
          const safe = await safeFilePath(logs, logPath);
          // Cancelled while a background program was still starting: it already left this request's process tree.
          if (safe && /\nbackground=1\n/.test((await readFile(safe.path, "utf8").catch(() => "")).slice(0, 1000))) {
            await stopWorkspaceProcess(user.id, input.conversationId as string, logName);
          }
          if (safe && !(await readFile(safe.path, "utf8").catch(() => "")).includes("[HINA_RESULT]")) {
            await appendFile(safe.path, "\n^C\n[HINA_RESULT] exit_code=130 duration_ms=0\n").catch(() => undefined);
          }
        }
        if (offset === 0 && outcome.error) send({ type: "error", error: redactSecrets(outcome.error) });
        const final = result as { code: number; durationMs: number } | null;
        send({ type: "exit", code: stopped ? 130 : final?.code ?? outcome.exitCode, ...(final ? { durationMs: final.durationMs } : outcome.durationMs !== undefined ? { durationMs: outcome.durationMs } : {}), ...(stopped ? { stopped: true } : {}) });
      } catch (error) {
        send({ type: "error", error: error instanceof Error ? redactSecrets(error.message) : "The command failed." });
      } finally {
        open_ = false;
        try { controller.close(); } catch { /* The client already disconnected. */ }
      }
    },
    cancel() { abort.abort(); },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}
