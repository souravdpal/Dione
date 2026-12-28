const PROTECTED_BRANCH_RE = /^(?:main|master)$/i;
const SEGMENT_SPLIT_RE = /&&|\|\||[;|\n]/;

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

/**
 * Returns a reason when a shell command would force-push to (or delete) main/master.
 * A force push without an explicit destination branch is blocked too, because the
 * current branch may be main. Used for workspace shells, host commands, and git actions.
 */
export function protectedPushViolation(command: string): string | undefined {
  for (const segment of command.split(SEGMENT_SPLIT_RE)) {
    const words = shellWords(segment.trim());
    const gitIndex = words.findIndex((word) => word === "git" || word.endsWith("/git"));
    if (gitIndex < 0) continue;
    let index = gitIndex + 1;
    while (index < words.length && words[index].startsWith("-")) index += GIT_OPTIONS_WITH_VALUE.has(words[index]) ? 2 : 1;
    if (words[index] !== "push") continue;

    const args = words.slice(index + 1);
    let force = false;
    let deleting = false;
    let mirror = false;
    const positional: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--force" || arg.startsWith("--force-with-lease") || arg === "--force-if-includes") force = true;
      else if (arg === "--delete" || arg === "-d") deleting = true;
      else if (arg === "--mirror") mirror = true;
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
    const touchesProtected = destinations.some((branch) => PROTECTED_BRANCH_RE.test(branch));

    if (mirror) return "`git push --mirror` can overwrite main/master and is blocked.";
    if (deletesByRefspec || (deleting && touchesProtected)) return "Deleting main/master on a remote is blocked.";
    if (force && touchesProtected) return "Force-pushing to main/master is blocked. Push to a feature branch and open a pull request instead.";
    if (force && !destinations.length) return "Force pushes must name a non-protected branch explicitly (for example `git push --force-with-lease origin my-branch`), so main/master can never be overwritten.";
  }
  return undefined;
}
