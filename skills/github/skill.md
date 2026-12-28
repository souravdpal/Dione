---
name: GitHub
description: Browse repos, read files, commit to `dione/<task>` branches (on a fork when there is no push access), and open pull requests for manual merge.
mode: all
functions:
- github_status
- github_list_repos
- github_list_files
- github_get_file
- github_create_branch
- github_commit_file
- github_open_pr
- github_fork
- github_list_prs
---

Invoke the functions directly. NEVER print function names as chat text, NEVER mention internal auth details or tokens, and NEVER claim changes were pushed to `main`.

Branch-and-PR workflow (enforced in code and by the server):
- Dione works on `dione/<task-slug>` branches, one per task (for example `dione/fix-navbar`). Reuse the same `branch` for every commit and the pull request of one task. main, master, and production are never written, force-pushed, or deleted.
- When Dione has no push access to a repository, call `github_fork` first (the user approves it); commits then go to the fork and the pull request targets the original repository.
- Resolve repo names with `github_list_repos` first when unsure (handles typos like `phyics`).
- Read/inspect files with `github_list_files` / `github_get_file` instead of blindly re-cloning when a repo is already known.
- Commit changes via `github_commit_file`, then call `github_open_pr` with the same `branch`; an open pull request for that branch is reused.
- Commits use the saved GitHub identity (a real account, not a `[bot]`), with an optional `Co-authored-by` trailer.

## Function: github_status
Check the GitHub connection (`auth` is `account` or `app`), the account login, and the active guardrails.

## Function: github_list_repos
List accessible `owner/name` repositories, most recently pushed first.

## Function: github_list_files
List files at `path` inside `repo` (`owner/name`) on `branch` (default: the repository's default branch).

## Function: github_get_file
Read `path` from `repo` (`owner/name`) on `branch` (default: the repository's default branch).

## Function: github_create_branch
Ensure the working branch `dione/<branch>` exists for `repo`, created from `base` (default: the default branch). Any `branch` value is normalized into the `dione/` namespace.

## Function: github_commit_file
Commit `content` to `path` on the working branch `dione/<branch>` (never the default branch). Adds the configured `Co-authored-by` trailer unless `co_author` is false. Dione shows the user an approval card with the diff first; if they cancel, do not retry unless asked.

## Function: github_open_pr
Open, or reuse, the pull request from `dione/<branch>` into `base` (default: the default branch) for manual merge. The user approves the title and target in chat first.

## Function: github_fork
Fork `repo` into the agent's account so changes can arrive as a pull request. The user approves the fork in chat first.

## Function: github_list_prs
List pull requests in `repo` with `state` `open`, `closed`, or `all` (default: `open`). With `mine_only` (default: true) only pull requests from Dione's working branches are returned.
