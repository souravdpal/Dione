import { lstat, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { randomInt } from "node:crypto";
import path from "node:path";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { getSettings } from "@/lib/setting/settings";
import {
  MAX_EDITABLE_BYTES, ensureSafeDirectories, generatedProjectDirs, newShellLogName, readManifest, readReviewBase, recordProjectFile,
  runWorkspaceShell, safeDirectory, safeFilePath, safeRelative, sha256, takeRuntimeLog, workspaceRoot, writeReviewBase,
} from "@/lib/workspace/server";
import type { WorkspaceFileStatus, WorkspaceTreeEntry } from "@/interface/workspace";

const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_TREE_ENTRIES = 3000;
const IMAGE_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".avif": "image/avif" };

async function projectTree(project: string) {
  const entries: WorkspaceTreeEntry[] = [];
  let truncated = false;
  async function walk(directory: string) {
    let items;
    try { items = await readdir(directory, { withFileTypes: true }); } catch { return; }
    items.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const item of items) {
      if (entries.length >= MAX_TREE_ENTRIES) { truncated = true; return; }
      if (item.isSymbolicLink()) continue;
      const target = path.join(directory, item.name);
      const relative = path.relative(project, target).split(path.sep).join("/");
      if (item.isDirectory()) {
        const generated = generatedProjectDirs.has(item.name);
        entries.push({ path: relative, type: "dir", ...(generated ? { generated: true } : {}) });
        if (!generated) await walk(target);
      } else if (item.isFile()) {
        const info = await stat(target).catch(() => null);
        if (info) entries.push({ path: relative, type: "file", size: info.size });
      }
    }
  }
  await walk(project);
  return { entries, truncated };
}

/** Real `git status` for git projects, run inside the sandbox so repository config cannot execute on the host. */
async function gitStatus(userId: number, sessionId: string, root: string): Promise<Record<string, WorkspaceFileStatus> | null> {
  const gitDir = await lstat(path.join(root, "project", ".git")).catch(() => null);
  if (!gitDir?.isDirectory() || gitDir.isSymbolicLink()) return null;
  const settings = await getSettings(userId);
  const logName = newShellLogName();
  const run = await runWorkspaceShell(userId, sessionId, "git -c core.quotepath=off -c safe.directory='*' status --porcelain=v1 -uall", {
    shell: { actor: "system", logName }, networkPolicy: settings.ok ? settings.sandboxNetworkPolicy ?? "off" : "off", timeoutSeconds: 20, signal: AbortSignal.timeout(30_000),
  });
  const output = await takeRuntimeLog(root, logName) || run.output;
  if (run.exitCode !== 0) return null;
  const statuses: Record<string, WorkspaceFileStatus> = {};
  for (const line of output.split("\n")) {
    const match = line.match(/^([ MADRCU?!]{2}) (.+)$/);
    if (!match) continue;
    const code = match[1];
    const file = match[2].includes(" -> ") ? match[2].split(" -> ").pop()! : match[2];
    if (code === "??") statuses[file] = "U";
    else if (code.includes("A")) statuses[file] = "A";
    else if (code.includes("M") || code.includes("R")) statuses[file] = "M";
  }
  return statuses;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Please sign in to view the workspace." }, { status: 401 });
  const query = new URL(request.url).searchParams;
  const sessionId = query.get("conversationId") ?? "";
  const root = await workspaceRoot(user.id, sessionId);
  if (!root) return NextResponse.json({ error: "Workspace not found." }, { status: 404 });
  const project = path.join(root, "project");
  const manifest = await readManifest(root);
  const relative = query.get("path");

  if (relative === null) {
    const { entries, truncated } = await projectTree(project);
    const statuses: Record<string, WorkspaceFileStatus> = {};
    for (const entry of entries) {
      if (entry.type !== "file") continue;
      const state = manifest.files[`project/${entry.path}`]?.state;
      if (state === "modified") statuses[entry.path] = "M";
      else if (state === "added") statuses[entry.path] = "A";
      else if (!state) statuses[entry.path] = "U";
    }
    const git = query.get("git") === "1" ? await gitStatus(user.id, sessionId, root) : null;
    return NextResponse.json({ entries, truncated, statuses: git ?? statuses, statusSource: git ? "git" : "workspace" }, { headers: NO_STORE });
  }

  if (!safeRelative(relative)) return NextResponse.json({ error: "Invalid workspace path." }, { status: 400 });
  const file = await safeFilePath(project, path.resolve(project, relative));
  if (!file) return NextResponse.json({ error: "That file does not exist in the project.", missing: true }, { status: 404, headers: NO_STORE });
  if (query.get("meta") === "1") {
    const buffer = file.info.size <= MAX_EDITABLE_BYTES ? await readFile(file.path) : null;
    return NextResponse.json({ path: relative, size: file.info.size, sha256: buffer ? sha256(buffer) : null }, { headers: NO_STORE });
  }
  const mime = IMAGE_MIME[path.extname(relative).toLowerCase()];
  if (query.get("raw") === "1") {
    if (file.info.size > 2_000_000) return NextResponse.json({ error: "The file is too large to preview." }, { status: 413 });
    const buffer = await readFile(file.path);
    return NextResponse.json({ path: relative, encoding: "base64", mime: mime ?? "application/octet-stream", content: buffer.toString("base64") }, { headers: NO_STORE });
  }
  if (file.info.size > MAX_EDITABLE_BYTES) return NextResponse.json({ path: relative, size: file.info.size, tooLarge: true }, { headers: NO_STORE });
  const buffer = await readFile(file.path);
  if (buffer.includes(0)) return NextResponse.json({ path: relative, size: file.info.size, binary: true, ...(mime ? { mime } : {}) }, { headers: NO_STORE });
  const content = buffer.toString("utf8");
  const record = manifest.files[`project/${relative}`];
  const base = await readReviewBase(root, relative, record, content);
  return NextResponse.json({ path: relative, size: file.info.size, sha256: sha256(buffer), content, base, state: record?.state ?? "untracked" }, { headers: NO_STORE });
}

async function writeProjectFile(project: string, relative: string, content: string) {
  const target = path.resolve(project, relative);
  if (!(await ensureSafeDirectories(project, path.dirname(target)))) return "The folder path is not safe to write.";
  const existing = await lstat(target).catch(() => null);
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) return "That path is not a regular file.";
  const temp = path.join(path.dirname(target), `.dione-save-${process.pid}-${randomInt(1e9)}.tmp`);
  await writeFile(temp, content, { mode: existing ? existing.mode & 0o777 : 0o644 });
  await rename(temp, target);
  return null;
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Please sign in to edit the workspace." }, { status: 401 });
  let input: Record<string, unknown>;
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    input = body as Record<string, unknown>;
  } catch { return NextResponse.json({ error: "Invalid JSON request body." }, { status: 400 }); }
  if (typeof input.conversationId !== "string" || typeof input.path !== "string") return NextResponse.json({ error: "Invalid workspace request." }, { status: 400 });
  const relative = input.path.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  if (!safeRelative(relative) || relative.split("/").some((part) => part === ".git" || part === ".hina_manifest.json")) return NextResponse.json({ error: "Invalid workspace path." }, { status: 400 });
  const root = await workspaceRoot(user.id, input.conversationId);
  if (!root) return NextResponse.json({ error: "Workspace not found." }, { status: 404 });
  const project = path.join(root, "project");
  const target = path.resolve(project, relative);

  if (input.action === "create") {
    const existing = await lstat(target).catch(() => null);
    if (existing) return NextResponse.json({ error: `${relative} already exists.` }, { status: 409 });
    if (input.kind === "folder") {
      if (!(await ensureSafeDirectories(project, target)) || !(await safeDirectory(project, relative))) return NextResponse.json({ error: "Could not create that folder." }, { status: 400 });
      return NextResponse.json({ ok: true, path: relative, kind: "folder" });
    }
    const error = await writeProjectFile(project, relative, "");
    if (error) return NextResponse.json({ error }, { status: 400 });
    await writeReviewBase(root, relative, "");
    await recordProjectFile(root, relative, Buffer.alloc(0));
    return NextResponse.json({ ok: true, path: relative, kind: "file", sha256: sha256("") });
  }

  if (input.action !== "save") return NextResponse.json({ error: "Invalid workspace action." }, { status: 400 });
  const content = typeof input.content === "string" ? input.content : undefined;
  const base = typeof input.base === "string" ? input.base : undefined;
  if (content === undefined && base === undefined) return NextResponse.json({ error: "Nothing to save." }, { status: 400 });
  if ((content?.length ?? 0) > MAX_EDITABLE_BYTES || (base?.length ?? 0) > MAX_EDITABLE_BYTES) return NextResponse.json({ error: "Files over 1 MB cannot be edited here." }, { status: 413 });
  const current = await safeFilePath(project, target);
  const currentSha = current ? sha256(await readFile(current.path)) : null;
  if (typeof input.expectedSha256 === "string" && input.expectedSha256 !== currentSha) {
    return NextResponse.json({ error: "The file changed on disk since you opened it.", conflict: true, sha256: currentSha }, { status: 409 });
  }
  if (content !== undefined) {
    const error = await writeProjectFile(project, relative, content);
    if (error) return NextResponse.json({ error }, { status: 400 });
    await recordProjectFile(root, relative, Buffer.from(content, "utf8"));
  }
  if (base !== undefined && !(await writeReviewBase(root, relative, base))) return NextResponse.json({ error: "Could not store the review baseline." }, { status: 500 });
  const manifest = await readManifest(root);
  return NextResponse.json({ ok: true, path: relative, sha256: content !== undefined ? sha256(content) : currentSha, state: manifest.files[`project/${relative}`]?.state ?? "untracked" });
}
