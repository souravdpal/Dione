export const PROTECTED_BRANCHES = ["main", "master", "production"] as const;
const PROTECTED_BRANCH_RE = /^(?:main|master|production)$/i;
const SEGMENT_SPLIT_RE = /&&|\|\||[;|\n]/;

/**
 * Who runs the command. Dione (`agent`) may never push to a protected branch at all;
 * the user's own terminal (`user`) may, but still cannot force-push over or delete one.
 */
export type GitActor = "agent" | "user";

function shellWords(segment: string): string[] {
  const words: string[] = [];
  for (const match of segment.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g)) words.push(match[1] ?? match[2] ?? match[3] ?? "");
  return words;
}

function refName(raw: string) {
  return raw.replace(/^\+/, "").replace(/^refs\/heads\//, "");
}

/** Git options that take a separate value before the subcommand (`git -C dir push`). */
const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);

/** Dione's working branches are `dione/<task-slug>`; anything else is normalized into that namespace. */
export function dioneBranchName(raw: unknown, fallbackSlug = "updates"): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  const withoutPrefix = text.replace(/^refs\/heads\//i, "").replace(/^dione[/-]/i, "");
  const slug = withoutPrefix
    .toLowerCase()
    .replace(/[^a-z0-9._/-]+/g, "-")
    .replace(/\/+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60)
    .replace(/[-.]+$/g, "");
  const safe = slug && slug !== "dione" && !PROTECTED_BRANCH_RE.test(slug) ? slug : fallbackSlug;
  return `dione/${safe}`;
}

function pushViolation(args: string[], actor: GitActor): string | undefined {
  let force = false;
  let deleting = false;
  let mirror = false;
  let allBranches = false;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--force" || arg.startsWith("--force-with-lease") || arg === "--force-if-includes") force = true;
    else if (arg === "--delete" || arg === "-d") deleting = true;
    else if (arg === "--mirror") mirror = true;
    else if (arg === "--all" || arg === "--branches") allBranches = true;
    else if (/^-[a-zA-Z]+$/.test(arg) && arg.slice(1).includes("f")) force = true;
    else if (/^-[a-zA-Z]+$/.test(arg) && arg.slice(1).includes("d")) deleting = true;
    else if (arg === "-o" || arg === "--push-option" || arg === "--repo" || arg === "--receive-pack" || arg === "--exec") i += 1;
    else if (!arg.startsWith("-")) positional.push(arg);
  }
  const refspecs = positional.slice(1);
  if (refspecs.some((spec) => spec.startsWith("+"))) force = true;
  const destinations = refspecs.map((spec) => {
    const colon = spec.lastIndexOf(":");
    return refName(colon >= 0 ? spec.slice(colon + 1) : spec);
  });
  const deletesByRefspec = refspecs.some((spec) => spec.startsWith(":") && PROTECTED_BRANCH_RE.test(refName(spec.slice(1))));
  const touchesProtected = allBranches || destinations.some((branch) => PROTECTED_BRANCH_RE.test(branch));

  if (mirror) return "`git push --mirror` can overwrite main/master/production and is blocked.";
  if (deletesByRefspec || (deleting && touchesProtected)) return "Deleting main/master/production on a remote is blocked.";
  if (force && touchesProtected) return "Force-pushing to main/master/production is blocked. Push to a feature branch and open a pull request instead.";
  if (force && !destinations.length) return "Force pushes must name a non-protected branch explicitly (for example `git push --force-with-lease origin dione/my-task`), so main/master can never be overwritten.";
  if (actor === "agent") {
    if (touchesProtected) return "Dione never pushes to main/master/production. Push to a `dione/<task>` branch and open a pull request for review.";
    // The checked-out branch may be protected, so Dione always names the destination.
    if (!destinations.length || destinations.some((branch) => branch === "HEAD" || branch === "@")) {
      return "Name the destination branch explicitly, for example `git push -u origin HEAD:dione/my-task`, so Dione can never push to main by accident.";
    }
  }
  return undefined;
}

const TOKEN_ENV_RE = /\$\{?\w*(?:TOKEN|SECRET|PASSWORD|PRIVATE_KEY|API_KEY)\w*\}?/i;

/**
 * Returns a reason when a shell command would push to or force-push over a protected branch,
 * delete a protected branch or a repository, or print a credential. Used for every shell
 * Dione runs (workspace, host PC, approved host commands) and for the user's terminal.
 */
export function gitSafetyViolation(command: string, actor: GitActor = "agent"): string | undefined {
  if (/\.hina_github\.json\b|\.git-credentials\b/.test(command)) return "Reading the GitHub identity or credential files from a shell is blocked; tokens never leave the server.";
  for (const segment of command.split(SEGMENT_SPLIT_RE)) {
    const words = shellWords(segment.trim());
    if (!words.length) continue;
    const ghIndex = words.findIndex((word) => word === "gh" || word.endsWith("/gh"));
    if (ghIndex >= 0) {
      const [group, sub] = [words[ghIndex + 1], words[ghIndex + 2]];
      if (group === "repo" && sub === "delete") return "Deleting repositories is blocked.";
      if (group === "auth" && (sub === "token" || words.includes("--show-token") || words.includes("-t"))) return "Printing GitHub tokens is blocked.";
      if (group === "api" && words.some((word, index) => /^(?:-X|--method)$/.test(words[index - 1] ?? "") && /^delete$/i.test(word)) && words.some((word) => /^\/?repos\/[\w.-]+\/[\w.-]+\/?$/.test(word))) {
        return "Deleting repositories is blocked.";
      }
    }
    if (words.some((word) => /^(?:curl|wget|http|xh)$/.test(word.split("/").pop() ?? ""))
      && /(?:-X\s*|--request\s+)DELETE/i.test(segment)
      && /api\.github\.com\/repos\/[\w.-]+\/[\w.-]+\/?(?:["'\s]|$)/i.test(segment)) {
      return "Deleting repositories is blocked.";
    }
    if ((words[0] === "env" || words[0] === "printenv") && words.length === 1) return "Dumping the environment is blocked because it prints secrets.";
    if (/^(?:echo|printf|printenv|env|export|set)$/.test(words[0]) && (TOKEN_ENV_RE.test(segment) || (words[0] === "printenv" && words.slice(1).some((word) => /TOKEN|SECRET|PASSWORD|KEY/i.test(word))))) {
      return "Printing tokens or secrets is blocked.";
    }

    const gitIndex = words.findIndex((word) => word === "git" || word.endsWith("/git"));
    if (gitIndex < 0) continue;
    let index = gitIndex + 1;
    while (index < words.length && words[index].startsWith("-")) index += GIT_OPTIONS_WITH_VALUE.has(words[index]) ? 2 : 1;
    const sub = words[index];
    const args = words.slice(index + 1);
    if (sub === "push") {
      const violation = pushViolation(args, actor);
      if (violation) return violation;
    } else if (sub === "branch") {
      const deleting = args.some((arg) => arg === "-D" || arg === "-d" || arg === "--delete" || (/^-[a-zA-Z]+$/.test(arg) && /[dD]/.test(arg.slice(1))));
      if (deleting && args.some((arg) => PROTECTED_BRANCH_RE.test(refName(arg)))) return "Deleting the main/master/production branch is blocked.";
    } else if (sub === "config" && args.some((arg) => /credential|token|password/i.test(arg)) && !args.some((arg) => /^--(?:unset|unset-all)$/.test(arg))) {
      return "Reading or writing git credentials from a shell is blocked.";
    } else if (sub === "credential") {
      return "Reading git credentials from a shell is blocked.";
    } else if (actor === "agent" && sub === "update-ref" && args.includes("-d") && args.some((arg) => PROTECTED_BRANCH_RE.test(refName(arg)))) {
      return "Deleting the main/master/production branch is blocked.";
    }
  }
  return undefined;
}
