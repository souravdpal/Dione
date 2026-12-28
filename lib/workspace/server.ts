import { createHash, randomInt } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { skillOutputDirectory } from "@/lib/files/user-output";
import { runSkillFunction, type WorkspaceShellOptions } from "@/lib/ai/skills";
import type { WorkspaceProcess } from "@/interface/workspace";

export const WORKSPACE_DIRS = ["input_copies", "project", "exports", "logs", ".pylib", "meta", "uploads"] as const;
export const generatedProjectDirs = new Set(["node_modules", ".next", ".git", ".turbo", "dist", "build", "out", "coverage", ".cache", ".venv", "venv", "__pycache__"]);
export const MAX_EDITABLE_BYTES = 1_000_000;

export const safeSession = (value: string) => /^[\w-]{1,100}$/.test(value);
export const safeRelative = (value: string) => {
  const normalized = value.replaceAll("\\", "/");
  return Boolean(normalized && normalized.length <= 500 && !normalized.startsWith("/") && !/^[A-Za-z]:/.test(normalized) && !/[\0\n\r]/.test(normalized) && normalized.split("/").every((part) => part && part !== "." && part !== ".."));
};
export const within = (root: string, target: string) => {
  const relative = path.relative(root, target);
  return Boolean(relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};
export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** Resolves an existing regular file under `base` without following symlinks anywhere on the way. */
export async function safeFilePath(base: string, target: string) {
  if (!within(base, target)) return null;
  const relative = path.relative(base, target).split(path.sep);
  let current = base;
  try {
    const baseInfo = await lstat(base);
    if (!baseInfo.isDirectory() || baseInfo.isSymbolicLink()) return null;
    for (let index = 0; index < relative.length; index++) {
      current = path.join(current, relative[index]);
      const info = await lstat(current);
      if (info.isSymbolicLink()) return null;
      if (index < relative.length - 1 && !info.isDirectory()) return null;
      if (index === relative.length - 1 && !info.isFile()) return null;
    }
    const realBase = await realpath(base);
    const realTarget = await realpath(target);
    return within(realBase, realTarget) ? { path: realTarget, info: await stat(realTarget) } : null;
  } catch { return null; }
}

/** True when `relative` (possibly empty) names a real directory under `base` with no symlinks. */
export async function safeDirectory(base: string, relative: string) {
  if (relative && !safeRelative(relative)) return false;
  let current = base;
  try {
    for (const part of ["", ...(relative ? relative.split("/") : [])]) {
      if (part) current = path.join(current, part);
      const info = await lstat(current);
      if (!info.isDirectory() || info.isSymbolicLink()) return false;
    }
    return true;
  } catch { return false; }
}

export async function ensureSafeDirectories(base: string, parent: string) {
  if (parent !== base && !within(base, parent)) return false;
  const relative = parent === base ? [] : path.relative(base, parent).split(path.sep);
  let current = base;
  try {
    const baseInfo = await lstat(base);
    if (!baseInfo.isDirectory() || baseInfo.isSymbolicLink()) return false;
    for (const part of relative) {
      current = path.join(current, part);
      await mkdir(current, { mode: 0o700 }).catch(() => undefined);
      const info = await lstat(current);
      if (!info.isDirectory() || info.isSymbolicLink()) return false;
    }
    return true;
  } catch { return false; }
}

/** The caller's own workspace for this conversation; ownership comes from the per-user output directory. */
export async function workspaceRoot(userId: number, sessionId: string) {
  if (!safeSession(sessionId)) return null;
  try {
    const output = path.resolve(skillOutputDirectory(userId, "manage-files"));
    await mkdir(output, { recursive: true, mode: 0o700 });
    const outputInfo = await lstat(output);
    if (!outputInfo.isDirectory() || outputInfo.isSymbolicLink()) return null;
    const expected = path.join(output, "sessions", sessionId);
    if (!(await ensureSafeDirectories(output, expected))) return null;
    const root = await realpath(expected);
    for (const name of WORKSPACE_DIRS) {
      const target = path.join(root, name);
      const info = await lstat(target).catch(() => null);
      if (info?.isSymbolicLink()) await unlink(target);
      else if (info && !info.isDirectory()) return null;
      if (!info || info.isSymbolicLink()) await mkdir(target, { mode: 0o700 });
    }
    const manifest = path.join(root, ".hina_manifest.json");
    const manifestInfo = await lstat(manifest).catch(() => null);
    if (manifestInfo?.isSymbolicLink()) await unlink(manifest);
    else if (manifestInfo && !manifestInfo.isFile()) return null;
    if (!manifestInfo || manifestInfo.isSymbolicLink()) await writeFile(manifest, JSON.stringify({ version: 1, files: {}, updatedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
    const baseline = path.join(root, "meta", "baseline.json");
    const baselineInfo = await lstat(baseline).catch(() => null);
    if (baselineInfo?.isSymbolicLink()) await unlink(baseline);
    else if (baselineInfo && !baselineInfo.isFile()) return null;
    if (!baselineInfo || baselineInfo.isSymbolicLink()) await writeFile(baseline, JSON.stringify({ version: 1, directories: WORKSPACE_DIRS, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
    return root === expected ? root : null;
  } catch { return null; }
}

// --- Manifest --------------------------------------------------------------

export type ManifestRecord = { state?: string; size?: number; sha256?: string; originalSha256?: string; updatedAt?: string; originUpload?: string; originZip?: string };
export type Manifest = { version?: number; files: Record<string, ManifestRecord>; updatedAt?: string };

export async function readManifest(root: string): Promise<Manifest> {
  const safe = await safeFilePath(root, path.join(root, ".hina_manifest.json"));
  try {
    if (safe) {
      const parsed = JSON.parse(await readFile(safe.path, "utf8")) as Partial<Manifest>;
      return { ...parsed, files: parsed.files && typeof parsed.files === "object" ? parsed.files : {} };
    }
  } catch { /* Older sessions may not have a manifest yet. */ }
  return { version: 1, files: {} };
}

async function writeAtomic(target: string, data: string | Buffer) {
  const temp = `${target}.${process.pid}.${randomInt(1e9)}.tmp`;
  await writeFile(temp, data, { mode: 0o600 });
  await rename(temp, target);
}

/** Mirrors `_refresh_manifest` in manage-files for one project file the IDE wrote. */
export async function recordProjectFile(root: string, relative: string, content: Buffer | null) {
  const manifest = await readManifest(root);
  const key = `project/${relative}`;
  const prior = manifest.files[key] ?? {};
  if (content === null) {
    if (prior.state && prior.state !== "deleted") manifest.files[key] = { ...prior, state: "deleted", updatedAt: new Date().toISOString() };
  } else {
    const digest = sha256(content);
    const state = prior.originalSha256 ? (digest === prior.originalSha256 && prior.state !== "modified" ? "original" : "modified") : "added";
    manifest.files[key] = { ...prior, state, size: content.length, sha256: digest, updatedAt: new Date().toISOString() };
  }
  manifest.updatedAt = new Date().toISOString();
  const manifestPath = path.join(root, ".hina_manifest.json");
  const info = await lstat(manifestPath).catch(() => null);
  if (info && (info.isSymbolicLink() || !info.isFile())) return;
  await writeAtomic(manifestPath, JSON.stringify(manifest, null, 2));
}

/** The uploaded original of a project file, when one exists. */
export async function originalFilePath(root: string, relative: string, record: ManifestRecord | undefined) {
  const originalBase = path.join(root, "input_copies");
  let candidate = path.resolve(originalBase, relative);
  if (typeof record?.originUpload === "string") {
    const entries = await readdir(originalBase).catch(() => []);
    const match = entries.find((name) => name.startsWith(`${record.originUpload}--`));
    if (match) candidate = path.join(originalBase, match);
  }
  return safeFilePath(originalBase, candidate);
}

// --- Review baseline -------------------------------------------------------
// meta/ is mounted read-only inside the sandbox, so Dione's commands cannot move the baseline.

const reviewBase = (root: string) => path.join(root, "meta", "review");

/**
 * What the user last accepted for a file. Without a stored baseline: the uploaded
 * original, empty for files Dione added, otherwise the current text (nothing to review).
 */
export async function readReviewBase(root: string, relative: string, record: ManifestRecord | undefined, current: string): Promise<string> {
  const stored = await safeFilePath(reviewBase(root), path.join(reviewBase(root), relative));
  if (stored && stored.info.size <= MAX_EDITABLE_BYTES) return readFile(stored.path, "utf8");
  const original = await originalFilePath(root, relative, record);
  if (original) {
    if (original.info.size > MAX_EDITABLE_BYTES) return current;
    const buffer = await readFile(original.path);
    return buffer.includes(0) ? current : buffer.toString("utf8");
  }
  return record?.state === "added" ? "" : current;
}

export async function writeReviewBase(root: string, relative: string, content: string) {
  const base = reviewBase(root);
  if (!(await ensureSafeDirectories(path.join(root, "meta"), base))) return false;
  const target = path.join(base, relative);
  if (!(await ensureSafeDirectories(base, path.dirname(target)))) return false;
  const existing = await lstat(target).catch(() => null);
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) return false;
  await writeAtomic(target, content);
  return true;
}

export async function clearReviewBase(root: string, relative: string) {
  const stored = await safeFilePath(reviewBase(root), path.join(reviewBase(root), relative));
  if (stored) await unlink(stored.path).catch(() => undefined);
}

// --- Sandboxed shell -------------------------------------------------------

export const newShellLogName = () => `cmd_${Date.now()}${String(randomInt(1_000_000)).padStart(6, "0")}.log`;

export type ShellRunResult = {
  ok: boolean;
  error?: string;
  exitCode: number | null;
  output: string;
  durationMs?: number;
  /** Still running in the background after run_shell returned. */
  running?: boolean;
  urls?: string[];
};

/** Runs a command through manage-files run_shell, which applies the Docker or Bubblewrap sandbox and its limits. */
export async function runWorkspaceShell(userId: number, sessionId: string, command: string, options: {
  shell: WorkspaceShellOptions;
  networkPolicy: "off" | "ask" | "allow";
  timeoutSeconds?: number;
  signal?: AbortSignal;
}): Promise<ShellRunResult> {
  const raw = await runSkillFunction("coding", "manage-files", "run_shell", { command, timeout_seconds: options.timeoutSeconds ?? 300, max_output_chars: 12_000, show_card: false }, undefined, "", userId, [], sessionId, { sandboxNetworkPolicy: options.networkPolicy, shell: options.shell }, options.signal);
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const result = parsed.result && typeof parsed.result === "object" ? parsed.result as Record<string, unknown> : parsed;
    const error = typeof result.error === "string" ? result.error : typeof parsed.error === "string" ? parsed.error : undefined;
    const exitCode = typeof result.exit_code === "number" ? result.exit_code : null;
    const output = typeof result.output === "string" ? result.output : typeof result.stdout_preview === "string" ? result.stdout_preview : "";
    const urls = Array.isArray(result.servers) ? result.servers.map((server) => (server as { url?: unknown })?.url).filter((url): url is string => typeof url === "string") : [];
    return {
      ok: !error && parsed.ok !== false, ...(error ? { error } : {}), exitCode, output,
      ...(typeof result.duration_ms === "number" ? { durationMs: result.duration_ms } : {}),
      ...(result.background === true && result.running === true ? { running: true } : {}),
      ...(urls.length ? { urls } : {}),
    };
  } catch {
    return { ok: false, error: "The workspace returned an unreadable response.", exitCode: null, output: "" };
  }
}

async function runProcessFunction(userId: number, sessionId: string, name: "list_processes" | "stop_process", args: Record<string, unknown>) {
  const raw = await runSkillFunction("coding", "manage-files", name, args, undefined, "", userId, [], sessionId);
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return (parsed.result && typeof parsed.result === "object" ? parsed.result : parsed) as Record<string, unknown>;
  } catch {
    return { ok: false, error: "The workspace returned an unreadable response." };
  }
}

export async function listWorkspaceProcesses(userId: number, sessionId: string): Promise<WorkspaceProcess[]> {
  const result = await runProcessFunction(userId, sessionId, "list_processes", {});
  return Array.isArray(result.processes) ? result.processes.flatMap((item) => {
    const entry = item as Record<string, unknown>;
    if (typeof entry.log !== "string" || typeof entry.command !== "string") return [];
    return [{
      log: entry.log, command: entry.command, cwd: typeof entry.cwd === "string" ? entry.cwd : "",
      ...(entry.gui === true ? { gui: true } : {}), ...(entry.server === true ? { server: true } : {}),
      ...(typeof entry.startedAt === "string" ? { startedAt: entry.startedAt } : {}),
      ...(Array.isArray(entry.urls) ? { urls: entry.urls.filter((url): url is string => typeof url === "string") } : {}),
    }];
  }) : [];
}

export async function stopWorkspaceProcess(userId: number, sessionId: string, logName: string) {
  const result = await runProcessFunction(userId, sessionId, "stop_process", { log_name: logName });
  return { ok: result.ok === true, ...(typeof result.error === "string" ? { error: result.error } : {}) };
}

/** Reads and removes the log a `system` run left in .runtime/. */
export async function takeRuntimeLog(root: string, logName: string) {
  const runtime = path.join(root, ".runtime");
  const safe = await safeFilePath(runtime, path.join(runtime, logName));
  if (!safe) return "";
  const content = safe.info.size <= 4_000_000 ? await readFile(safe.path, "utf8").catch(() => "") : "";
  await unlink(safe.path).catch(() => undefined);
  const bodyStart = content.indexOf("\n\n");
  return (bodyStart >= 0 ? content.slice(bodyStart + 2) : content).replace(/\n?\[HINA_RESULT\][^\n]*\n?/g, "\n");
}
