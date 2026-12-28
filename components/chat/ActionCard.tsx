"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Check, ChevronDown, FileDiff, GitBranch, GitFork, GitPullRequest, Loader2, MessageSquareText, ShieldCheck, X } from "lucide-react";
import type { ChatActionFile, ChatChoiceForm, ChatGitWriteDetails, SkillGuiArtifact } from "@/interface";

const FILE_STATUS_STYLE: Record<ChatActionFile["status"], { letter: string; className: string }> = {
  added: { letter: "A", className: "border-emerald-400/40 bg-emerald-500/15 text-emerald-300" },
  modified: { letter: "M", className: "border-amber-400/40 bg-amber-500/15 text-amber-200" },
  deleted: { letter: "D", className: "border-rose-400/40 bg-rose-500/15 text-rose-300" },
};

export function FileStatusBadge({ status }: { status: ChatActionFile["status"] }) {
  const style = FILE_STATUS_STYLE[status];
  return (
    <span title={status} className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[9px] font-bold ${style.className}`}>
      {style.letter}
    </span>
  );
}

export function DiffPreview({ diff, maxHeight = "max-h-72" }: { diff: string; maxHeight?: string }) {
  const lines = useMemo(() => diff.split("\n").slice(0, 1500), [diff]);
  return (
    <pre className={`${maxHeight} overflow-auto rounded-xl border border-white/10 bg-black/45 py-2 font-mono text-[11px] leading-[1.15rem]`}>
      {lines.map((line, index) => {
        const tone = line.startsWith("+++") || line.startsWith("---")
          ? "text-zinc-500"
          : line.startsWith("@@")
            ? "bg-sky-500/10 text-sky-300"
            : line.startsWith("+")
              ? "bg-emerald-500/10 text-emerald-300"
              : line.startsWith("-")
                ? "bg-rose-500/10 text-rose-300"
                : "text-zinc-400";
        return <div key={index} className={`whitespace-pre-wrap break-all px-3 ${tone}`}>{line || " "}</div>;
      })}
    </pre>
  );
}

export interface GitApprovalEdits {
  repo: string;
  title: string;
  includeCoAuthor: boolean;
}

/**
 * Presentational approval card for a GitHub write. Chat approvals show fixed
 * details; the workspace panel passes `editable` so the user can set the repo,
 * message, and co-author before committing.
 */
export function GitApprovalCard({
  details,
  editable = false,
  busy = false,
  status = "",
  closed = false,
  approveLabel,
  onApprove,
  onCancel,
  children,
}: {
  details: ChatGitWriteDetails;
  editable?: boolean;
  busy?: boolean;
  status?: string;
  closed?: boolean;
  approveLabel?: string;
  onApprove: (edits: GitApprovalEdits) => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const [repo, setRepo] = useState(details.repo);
  const [title, setTitle] = useState(details.title);
  const [includeCoAuthor, setIncludeCoAuthor] = useState(Boolean(details.coAuthor));
  const [showDiff, setShowDiff] = useState(!editable && Boolean(details.diff) && (details.diff?.length ?? 0) < 6000);
  const isCommit = details.operation === "commit";
  const isFork = details.operation === "fork";
  const totals = details.files.reduce((sum, file) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }), { additions: 0, deletions: 0 });
  const repoValid = /^[\w.-]+\/[\w.-]+$/.test(repo.trim());
  const canApprove = !busy && !status && !closed && repoValid && (isFork || Boolean(title.trim())) && (!isCommit || details.files.length > 0);
  const inputClass = "w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-violet-400/60 focus:outline-none";

  return (
    <section
      className={`col-span-full rounded-2xl border border-violet-400/30 bg-[#0d0d14]/95 p-4 text-zinc-200 shadow-[0_0_24px_rgba(139,92,246,0.10)] ${closed ? "pointer-events-none opacity-50" : ""}`}
    >
      <header className="flex flex-wrap items-center gap-2">
        {isCommit ? <GitBranch className="h-4 w-4 text-violet-300" /> : isFork ? <GitFork className="h-4 w-4 text-violet-300" /> : <GitPullRequest className="h-4 w-4 text-violet-300" />}
        <h3 className="text-sm font-semibold text-zinc-100">{isCommit ? "Approve GitHub commit" : isFork ? "Approve fork" : "Approve pull request"}</h3>
        <span className="rounded-full border border-violet-400/30 bg-violet-500/10 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-violet-200">Write access</span>
      </header>

      <dl className="mt-3 grid grid-cols-[88px_1fr] items-center gap-x-3 gap-y-2 text-xs">
        <dt className="text-zinc-500">Repository</dt>
        <dd className="min-w-0">
          {editable
            ? <input aria-label="Repository" value={repo} onChange={(event) => setRepo(event.target.value)} placeholder="owner/name" className={inputClass} />
            : <span className="font-mono text-zinc-100">{details.repo}</span>}
        </dd>
        {isFork ? (
          <>
            <dt className="text-zinc-500">Creates</dt>
            <dd className="min-w-0 text-zinc-300">A copy of this repository in Dione&apos;s GitHub account. Changes then arrive here as pull requests.</dd>
          </>
        ) : (
          <>
            <dt className="text-zinc-500">Branch</dt>
            <dd className="flex min-w-0 items-center gap-1.5 font-mono text-zinc-100">
              <span className="truncate">{details.branch}</span>
              {details.baseBranch && <span className="shrink-0 text-zinc-500">→ {details.baseBranch}</span>}
              {!details.baseBranch && !isCommit && <span className="shrink-0 text-zinc-500">→ default branch</span>}
            </dd>
            <dt className="text-zinc-500">{isCommit ? "Message" : "Title"}</dt>
            <dd className="min-w-0">
              {editable
                ? <input aria-label={isCommit ? "Commit message" : "Pull request title"} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Describe the change" className={inputClass} />
                : <span className="whitespace-pre-wrap break-words text-zinc-100">{details.title}</span>}
            </dd>
          </>
        )}
        {details.coAuthor && (
          <>
            <dt className="text-zinc-500">Co-author</dt>
            <dd className="min-w-0">
              {editable
                ? (
                  <label className="inline-flex items-center gap-2 text-zinc-300">
                    <input type="checkbox" checked={includeCoAuthor} onChange={(event) => setIncludeCoAuthor(event.target.checked)} className="accent-violet-500" />
                    <span className="truncate">{details.coAuthor}</span>
                  </label>
                )
                : <span className="truncate text-zinc-300">{details.coAuthor}</span>}
            </dd>
          </>
        )}
      </dl>

      {details.body && <p className="mt-3 max-h-32 overflow-auto whitespace-pre-wrap rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-zinc-300">{details.body}</p>}

      {details.files.length > 0 && (
        <div className="mt-3">
          <div className="mb-1.5 flex items-center gap-2 text-[11px] text-zinc-500">
            <span>{details.files.length} {details.files.length === 1 ? "file" : "files"}</span>
            <span className="text-emerald-400">+{totals.additions}</span>
            <span className="text-rose-400">−{totals.deletions}</span>
          </div>
          <ul className="max-h-40 space-y-1 overflow-auto">
            {details.files.map((file) => (
              <li key={file.path} className="flex min-w-0 items-center gap-2 rounded-lg bg-white/[0.03] px-2 py-1 text-[11px]">
                <FileStatusBadge status={file.status} />
                <span className="min-w-0 flex-1 truncate font-mono text-zinc-200">{file.path}</span>
                <span className="shrink-0 tabular-nums text-emerald-400">+{file.additions}</span>
                <span className="shrink-0 tabular-nums text-rose-400">−{file.deletions}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {details.diff && (
        <div className="mt-3">
          <button type="button" onClick={() => setShowDiff((value) => !value)} aria-expanded={showDiff} className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400 hover:text-zinc-200">
            <FileDiff className="h-3.5 w-3.5" />
            {showDiff ? "Hide diff" : "Show diff"}
            <ChevronDown className={`h-3 w-3 transition-transform ${showDiff ? "rotate-180" : ""}`} />
          </button>
          {showDiff && <div className="mt-1.5"><DiffPreview diff={details.diff} /></div>}
          {details.diffApproximate && <p className="mt-1 text-[10.5px] text-amber-300/80">The file is large, so this preview may show more lines as changed than the real commit.</p>}
        </div>
      )}

      {children}

      <p className="mt-3 flex items-center gap-1.5 text-[10.5px] text-zinc-500">
        <ShieldCheck className="h-3.5 w-3.5 text-emerald-400/80" />
        Writes only to <code className="font-mono text-zinc-400">dione/&lt;task&gt;</code> branches. main, master, and production are never written, force-pushed, or deleted.
      </p>

      {status ? (
        <p className="mt-3 flex items-center gap-1.5 text-xs font-medium text-zinc-200">
          {/cancel|denied|fail|error|expired/i.test(status) ? <X className="h-3.5 w-3.5 text-rose-400" /> : <Check className="h-3.5 w-3.5 text-emerald-400" />}
          {status}
        </p>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!canApprove}
            onClick={() => onApprove({ repo: repo.trim(), title: title.trim(), includeCoAuthor })}
            className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-zinc-200 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            {approveLabel ?? (isCommit ? "Approve commit" : isFork ? "Approve fork" : "Approve pull request")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-lg border border-white/15 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/10 disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      )}
    </section>
  );
}

function PendingGitApproval({ artifact, details, active }: { artifact: SkillGuiArtifact; details: ChatGitWriteDetails; active: boolean }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const respond = async (decision: "once" | "deny") => {
    if (!artifact.permissionId || busy || status) return;
    setBusy(true);
    try {
      const response = await fetch("/api/permissions/respond", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: artifact.permissionId, decision }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string };
      setStatus(response.ok ? (decision === "deny" ? "Cancelled" : "Approved — Dione is writing to GitHub") : body.error || "This approval expired");
    } catch {
      setStatus("Could not send your decision");
    } finally {
      setBusy(false);
    }
  };
  return (
    <GitApprovalCard
      details={details}
      busy={busy}
      status={status}
      closed={!active && !status && !busy}
      onApprove={() => void respond("once")}
      onCancel={() => void respond("deny")}
    />
  );
}

/** Native rendering of the question skill's card; answers go through the same interaction channel as the JSX card. */
export function ChoiceFormCard({ artifact, form, active }: { artifact: SkillGuiArtifact; form: ChatChoiceForm; active: boolean }) {
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState("");
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const closed = !active || expired;

  const send = async (action: string, fields: Record<string, string>, label: string) => {
    if (!artifact.runId || !artifact.requestId || busy || sent || closed) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/skills/interaction", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: artifact.runId, requestId: artifact.requestId, value: { action, fields } }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (response.status === 409) { setExpired(true); return; }
      if (!response.ok) throw new Error(body.error || "Could not send this answer.");
      setSent(label);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send this answer.");
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <section className="col-span-full flex items-center gap-2 rounded-2xl border border-violet-400/25 bg-[#0d0d14]/95 px-4 py-3">
        <Check className="h-4 w-4 shrink-0 text-emerald-400" />
        <p className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-100">{sent}</p>
        <span className="text-[11px] text-zinc-500">Sent to Dione</span>
      </section>
    );
  }
  return (
    <section className={`col-span-full rounded-2xl border border-violet-400/25 bg-[#0d0d14]/95 p-4 text-zinc-200 ${closed ? "opacity-60" : ""}`}>
      <header className="flex items-center gap-2">
        <MessageSquareText className="h-4 w-4 text-violet-300" />
        <h3 className="text-xs font-semibold uppercase tracking-wider text-violet-200">{artifact.label || "Dione has a question"}</h3>
        {closed && <span className="ml-auto text-[11px] text-zinc-500">Closed</span>}
      </header>
      <p className="mt-2 whitespace-pre-wrap text-sm text-zinc-100">{form.question}</p>
      {form.choices.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {form.choices.map((choice) => (
            <button
              key={choice}
              type="button"
              disabled={busy || closed}
              onClick={() => void send(choice, {}, choice)}
              className="rounded-full border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:border-violet-400/50 hover:bg-violet-500/10 disabled:opacity-50"
            >
              {choice}
            </button>
          ))}
        </div>
      )}
      {form.allowFreeText && (
        <form
          className="mt-3 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            const text = answer.trim();
            if (!text) { setError("Type an answer first, or pick a choice."); return; }
            void send("submit", { answer: text }, text);
          }}
        >
          <textarea
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            disabled={busy || closed}
            rows={2}
            placeholder={form.choices.length ? "Or answer in your own words…" : "Type your answer…"}
            className="w-full resize-y rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-violet-400/60 focus:outline-none"
          />
          <div className="flex gap-2">
            <button type="submit" disabled={busy || closed || !answer.trim()} className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-zinc-200 disabled:opacity-50">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              Send answer
            </button>
            <button type="button" disabled={busy || closed} onClick={() => void send("skip", {}, "Skipped")} className="rounded-lg border border-white/15 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-white/10 disabled:opacity-50">
              Skip
            </button>
          </div>
        </form>
      )}
      {error && !closed && <p role="alert" className="mt-2 text-xs text-rose-400">{error}</p>}
    </section>
  );
}

/** Renders approval and choice artifacts that carry structured details; returns null for anything else. */
export function ActionCard({ artifact, active = true }: { artifact: SkillGuiArtifact; active?: boolean }) {
  if (artifact.kind === "permission_request" && artifact.actionDetails?.kind === "git_write") {
    return <PendingGitApproval artifact={artifact} details={artifact.actionDetails} active={active} />;
  }
  if (artifact.kind === "jsx" && artifact.form) {
    return <ChoiceFormCard artifact={artifact} form={artifact.form} active={active} />;
  }
  return null;
}
