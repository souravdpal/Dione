"use client";

import { useState } from "react";
import { ExternalLink, GitBranch, Loader2 } from "lucide-react";
import type { ChatActionFile, ChatGitWriteDetails } from "@/interface";
import { GitApprovalCard, type GitApprovalEdits } from "./ActionCard";

type CommitResult = {
  commits: Array<{ path: string; url?: string }>;
  pullRequest?: { number?: number; url?: string; reused: boolean };
  pullRequestError?: string;
};

const repoStorageKey = (conversationId: string) => `dione:workspace-repo:${conversationId}`;

/** Compose, review, and commit selected workspace files to the repository's `dione` branch. */
export function WorkspaceCommit({ conversationId, files, onClose }: { conversationId: string; files: Array<{ path: string; status: ChatActionFile["status"] }>; onClose: () => void }) {
  const [details, setDetails] = useState<ChatGitWriteDetails | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [openPr, setOpenPr] = useState(true);
  const [result, setResult] = useState<CommitResult | null>(null);

  const prepare = async () => {
    setLoading(true);
    setError("");
    try {
      const [config, diffs] = await Promise.all([
        fetch("/api/github/config", { cache: "no-store" }).then(async (response): Promise<{ coAuthor?: string }> => response.ok ? await response.json() as { coAuthor?: string } : {}).catch((): { coAuthor?: string } => ({})),
        Promise.all(files.map(async (file) => {
          const response = await fetch(`/api/workspace?conversationId=${encodeURIComponent(conversationId)}&path=${encodeURIComponent(file.path)}`, { cache: "no-store" });
          const body = await response.json().catch(() => ({})) as { diff?: string; additions?: number; deletions?: number; approximate?: boolean; error?: string };
          if (!response.ok) throw new Error(body.error || `Could not read ${file.path}`);
          return { file, diff: body.diff ?? "", additions: body.additions ?? 0, deletions: body.deletions ?? 0, approximate: body.approximate === true };
        })),
      ]);
      const combined = diffs.map((entry) => entry.diff).filter(Boolean).join("\n");
      setDetails({
        kind: "git_write",
        operation: "commit",
        repo: window.localStorage.getItem(repoStorageKey(conversationId)) ?? "",
        branch: "dione",
        title: files.length === 1 ? `Update ${files[0].path}` : `Update ${files.length} files from the Dione workspace`,
        ...(typeof config.coAuthor === "string" && config.coAuthor ? { coAuthor: config.coAuthor } : {}),
        files: diffs.map((entry) => ({ path: entry.file.path, status: entry.file.status, additions: entry.additions, deletions: entry.deletions })),
        diff: combined.length > 120_000 ? `${combined.slice(0, 120_000)}\n… diff preview truncated …` : combined,
        ...(diffs.some((entry) => entry.approximate) || combined.length > 120_000 ? { diffApproximate: true } : {}),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not prepare the commit.");
    } finally {
      setLoading(false);
    }
  };

  const commit = async (edits: GitApprovalEdits) => {
    setBusy(true);
    setError("");
    window.localStorage.setItem(repoStorageKey(conversationId), edits.repo);
    try {
      const response = await fetch("/api/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId,
          action: "github_commit",
          repo: edits.repo,
          message: edits.title,
          paths: files.map((file) => file.path),
          includeCoAuthor: edits.includeCoAuthor,
          openPr,
          ...(repoPath.trim() ? { repoPath: repoPath.trim() } : {}),
        }),
      });
      const body = await response.json().catch(() => ({})) as CommitResult & { error?: string };
      if (!response.ok) throw new Error(body.error || "The commit failed.");
      setResult(body);
      setStatus(`Committed ${body.commits.length} ${body.commits.length === 1 ? "file" : "files"} to dione`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The commit failed.");
    } finally {
      setBusy(false);
    }
  };

  if (!details) {
    return (
      <div className="space-y-2">
        <button
          type="button"
          disabled={loading || !files.length}
          onClick={() => void prepare()}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-2 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-white dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitBranch className="h-3.5 w-3.5" />}
          {files.length ? `Commit ${files.length} ${files.length === 1 ? "file" : "files"} to GitHub…` : "Select files to commit"}
        </button>
        {error && <p role="alert" className="text-xs text-rose-500">{error}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <GitApprovalCard
        details={details}
        editable
        busy={busy}
        status={status}
        approveLabel="Commit to dione"
        onApprove={(edits) => void commit(edits)}
        onCancel={onClose}
      >
        <div className="mt-3 space-y-2 text-xs">
          <label className="block">
            <span className="text-zinc-500">Folder in repository (optional)</span>
            <input
              value={repoPath}
              onChange={(event) => setRepoPath(event.target.value)}
              disabled={busy || Boolean(status)}
              placeholder="e.g. src"
              className="mt-1 w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-violet-400/60 focus:outline-none"
            />
          </label>
          <label className="inline-flex items-center gap-2 text-zinc-300">
            <input type="checkbox" checked={openPr} disabled={busy || Boolean(status)} onChange={(event) => setOpenPr(event.target.checked)} className="accent-violet-500" />
            Open or update the dione pull request
          </label>
        </div>
      </GitApprovalCard>
      {error && <p role="alert" className="text-xs text-rose-500">{error}</p>}
      {result && (
        <div className="space-y-1 rounded-xl border border-emerald-400/25 bg-emerald-500/5 p-3 text-[11px]">
          {result.pullRequest?.url && (
            <a href={result.pullRequest.url} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 font-medium text-emerald-400 hover:underline">
              <ExternalLink className="h-3 w-3" />
              {result.pullRequest.reused ? "Updated" : "Opened"} pull request{result.pullRequest.number ? ` #${result.pullRequest.number}` : ""}
            </a>
          )}
          {result.pullRequestError && <p className="text-amber-400">Pull request: {result.pullRequestError}</p>}
          {result.commits.map((entry) => (
            entry.url
              ? <a key={entry.path} href={entry.url} target="_blank" rel="noreferrer" className="block truncate font-mono text-zinc-400 hover:text-zinc-200 hover:underline">{entry.path}</a>
              : <p key={entry.path} className="truncate font-mono text-zinc-400">{entry.path}</p>
          ))}
          <button type="button" onClick={onClose} className="mt-1 text-zinc-400 hover:text-zinc-200">Done</button>
        </div>
      )}
    </div>
  );
}
