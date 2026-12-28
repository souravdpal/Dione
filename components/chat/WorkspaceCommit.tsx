"use client";

import { useState } from "react";
import { ExternalLink, GitBranch, GitPullRequest, Loader2, RefreshCw } from "lucide-react";
import type { ChatActionFile, ChatGitWriteDetails } from "@/interface";
import { GitApprovalCard, type GitApprovalEdits } from "./ActionCard";

type CommitResult = {
  branch?: string;
  commits: Array<{ path: string; url?: string }>;
  pullRequest?: { number?: number; url?: string; reused: boolean };
  pullRequestError?: string;
};

type PullRequestSummary = { number: number; title: string; state: string; draft?: boolean; branch: string; base?: string; url: string };

const repoStorageKey = (conversationId: string) => `dione:workspace-repo:${conversationId}`;
const branchStorageKey = (conversationId: string) => `dione:workspace-branch:${conversationId}`;
const PR_STATE_STYLE: Record<string, string> = {
  open: "border-emerald-400/30 bg-emerald-500/10 text-emerald-300",
  merged: "border-violet-400/30 bg-violet-500/10 text-violet-200",
  closed: "border-zinc-500/30 bg-zinc-500/10 text-zinc-400",
};

/** Lists the pull requests Dione opened from its `dione/*` branches in a repository. */
function DionePullRequests({ conversationId, repo }: { conversationId: string; repo: string }) {
  const [prs, setPrs] = useState<PullRequestSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, action: "github_prs", repo }),
      });
      const body = await response.json().catch(() => ({})) as { pullRequests?: PullRequestSummary[]; error?: string };
      if (!response.ok) throw new Error(body.error || "Could not list pull requests.");
      setPrs(body.pullRequests ?? []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not list pull requests.");
    } finally {
      setLoading(false);
    }
  };
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5 text-[11px]">
      <div className="flex items-center gap-1.5 text-zinc-400">
        <GitPullRequest className="h-3.5 w-3.5" />
        <span className="min-w-0 flex-1 truncate">Dione&apos;s pull requests in <span className="font-mono text-zinc-300">{repo}</span></span>
        <button type="button" onClick={() => void load()} disabled={loading} title="Refresh" className="rounded p-1 hover:bg-white/10 disabled:opacity-50">
          {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
        </button>
      </div>
      {error && <p className="mt-1.5 text-rose-400">{error}</p>}
      {prs === null && !loading && !error && <button type="button" onClick={() => void load()} className="mt-1.5 text-zinc-500 hover:text-zinc-300">Show pull requests</button>}
      {prs && !prs.length && <p className="mt-1.5 text-zinc-500">No pull requests from dione/* branches yet.</p>}
      {prs && prs.length > 0 && (
        <ul className="mt-1.5 space-y-1">
          {prs.map((pr) => (
            <li key={pr.number}>
              <a href={pr.url} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-white/[0.05]">
                <span className={`shrink-0 rounded-full border px-1.5 py-px text-[9.5px] font-semibold uppercase ${PR_STATE_STYLE[pr.state] ?? PR_STATE_STYLE.closed}`}>{pr.draft ? "draft" : pr.state}</span>
                <span className="shrink-0 tabular-nums text-zinc-500">#{pr.number}</span>
                <span className="min-w-0 flex-1 truncate text-zinc-200">{pr.title}</span>
                <span className="hidden shrink-0 font-mono text-zinc-500 sm:inline">{pr.branch}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Compose, review, and commit selected workspace files to a `dione/<task>` branch. */
export function WorkspaceCommit({ conversationId, files, onClose }: { conversationId: string; files: Array<{ path: string; status: ChatActionFile["status"] }>; onClose: () => void }) {
  const [details, setDetails] = useState<ChatGitWriteDetails | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [branch, setBranch] = useState("");
  const [committedRepo, setCommittedRepo] = useState("");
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
      const savedBranch = window.localStorage.getItem(branchStorageKey(conversationId)) ?? "";
      setBranch(savedBranch);
      setDetails({
        kind: "git_write",
        operation: "commit",
        repo: window.localStorage.getItem(repoStorageKey(conversationId)) ?? "",
        branch: savedBranch ? `dione/${savedBranch}` : "dione/workspace",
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
    window.localStorage.setItem(branchStorageKey(conversationId), branch.trim());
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
          ...(branch.trim() ? { branch: branch.trim() } : {}),
          ...(repoPath.trim() ? { repoPath: repoPath.trim() } : {}),
        }),
      });
      const body = await response.json().catch(() => ({})) as CommitResult & { error?: string };
      if (!response.ok) throw new Error(body.error || "The commit failed.");
      setResult(body);
      setCommittedRepo(edits.repo);
      setStatus(`Committed ${body.commits.length} ${body.commits.length === 1 ? "file" : "files"} to ${body.branch ?? "the working branch"}`);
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
        approveLabel="Commit to branch"
        onApprove={(edits) => void commit(edits)}
        onCancel={onClose}
      >
        <div className="mt-3 space-y-2 text-xs">
          <label className="block">
            <span className="text-zinc-500">Task branch</span>
            <div className="mt-1 flex items-center rounded-lg border border-white/10 bg-black/40 font-mono text-xs focus-within:border-violet-400/60">
              <span className="pl-2.5 text-zinc-500">dione/</span>
              <input
                value={branch}
                onChange={(event) => setBranch(event.target.value.replace(/^dione\//i, ""))}
                disabled={busy || Boolean(status)}
                placeholder="workspace"
                aria-label="Task branch name"
                className="w-full bg-transparent py-1.5 pr-2.5 text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
            </div>
          </label>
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
            Open or update this branch&apos;s pull request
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
      <DionePullRequests key={committedRepo || details.repo} conversationId={conversationId} repo={committedRepo || details.repo} />
    </div>
  );
}
