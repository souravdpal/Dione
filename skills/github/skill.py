import base64
import hashlib
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding

GH_API = "https://api.github.com"
CACHE_PATH = Path("/tmp/dione_gh_cache.json")
BRANCH_PREFIX = "dione/"
DEFAULT_TASK_SLUG = "updates"
PROTECTED_BRANCHES = {"main", "master", "prod", "production", "trunk", "develop", "dev"}
BLOCKED_PATH_RE = re.compile(
    r"(^|/)(?:\.env(?:\..*)?|id_rsa(?:\..*)?|id_ed25519(?:\..*)?|app\.db|__pycache__|node_modules|\.next)(/|$)|\.(?:pem|key|p12|pfx|pyc|pyo|sqlite3?)$",
    re.IGNORECASE,
)


def _load_env_file():
    env_path = Path(__file__).resolve().parents[2] / ".env"
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def _read_cache() -> dict:
    try:
        if CACHE_PATH.exists():
            return json.loads(CACHE_PATH.read_text(encoding="utf-8"))
    except Exception:
        pass
    return {}


def _write_cache(data: dict):
    try:
        CACHE_PATH.write_text(json.dumps(data), encoding="utf-8")
        os.chmod(CACHE_PATH, 0o600)
    except Exception:
        pass


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _read_identity() -> dict:
    try:
        p = Path.home() / ".hina_github.json"
        if p.exists():
            d = json.loads(p.read_text(encoding="utf-8"))
            return d if isinstance(d, dict) else {}
    except Exception:
        pass
    return {}


def _read_coauthor() -> str:
    return str(_read_identity().get("coAuthor") or "").strip()


def _get_app_creds():
    _load_env_file()
    app_id = os.environ.get("GITHUB_APP_ID", "").strip()
    key_path = os.environ.get("GITHUB_APP_PRIVATE_KEY_PATH", "").strip()
    key_inline = os.environ.get("GITHUB_APP_PRIVATE_KEY", "").strip()
    if not app_id:
        return None, None
    if key_inline:
        return app_id, key_inline.replace("\\n", "\n").encode("utf-8")
    if key_path and Path(key_path).exists():
        return app_id, Path(key_path).read_bytes()
    return None, None


def _mint_jwt(app_id: str, pem_bytes: bytes) -> str:
    now = int(time.time())
    header = _b64url(json.dumps({"alg": "RS256", "typ": "JWT"}).encode())
    payload = _b64url(json.dumps({"iat": now - 60, "exp": now + 540, "iss": app_id}).encode())
    unsigned = f"{header}.{payload}".encode("ascii")
    private_key = serialization.load_pem_private_key(pem_bytes, password=None)
    sig = private_key.sign(unsigned, padding.PKCS1v15(), hashes.SHA256())
    return f"{header}.{payload}.{_b64url(sig)}"


def _gh(url: str, token: str, method: str = "GET", body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "User-Agent": "DioneSystem-App",
            "X-GitHub-Api-Version": "2022-11-28",
            **({"Content-Type": "application/json"} if data is not None else {}),
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="ignore")
        try:
            msg = json.loads(raw).get("message", raw[:200])
        except Exception:
            msg = raw[:200]
        raise RuntimeError(f"GitHub API {e.code}: {msg}")


def _split_repo(repo: str):
    r = (repo or "").strip()
    if "/" not in r:
        raise ValueError("repo must be in owner/name format, e.g. owner/repo")
    return r.split("/", 1)


def _identity_token() -> str:
    return str(_read_identity().get("token") or "").strip()


def _installation_token(owner: str, repo: str) -> str:
    """Prefer the saved agent account (a real user, so commits are not labelled [bot]), then the App, then an env PAT."""
    saved = _identity_token()
    if saved:
        return saved
    app_id, pem = _get_app_creds()
    if app_id and pem:
        now = time.time()
        cache = _read_cache()
        tok_key = f"tok:{owner}/{repo}"
        cached = cache.get(tok_key)
        if cached and cached.get("exp", 0) > now + 60 and cached.get("token"):
            return cached["token"]
        jwt = _mint_jwt(app_id, pem)
        try:
            inst = _gh(f"{GH_API}/repos/{urllib.parse.quote(owner)}/{urllib.parse.quote(repo)}/installation", jwt)
        except RuntimeError as e:
            if "404" in str(e):
                raise RuntimeError(f"Repository '{owner}/{repo}' was not found or the GitHub App is not installed on it. Call github_list_repos to see accessible repos.")
            raise
        tok = _gh(f"{GH_API}/app/installations/{inst['id']}/access_tokens", jwt, method="POST")["token"]
        cache[tok_key] = {"token": tok, "exp": now + 1500}
        _write_cache(cache)
        return tok
    pat = os.environ.get("GITHUB_BOT_TOKEN", "").strip()
    if pat:
        return pat
    raise RuntimeError("GitHub is not configured yet. Save a token under Settings → GitHub Identity.")


def _user_token() -> str:
    """A token that acts as a GitHub user (needed for /user and forks); App installation tokens cannot."""
    saved = _identity_token()
    if saved:
        return saved
    _load_env_file()
    return os.environ.get("GITHUB_BOT_TOKEN", "").strip()


def _login(tok: str) -> str:
    cache = _read_cache()
    key = "login:" + hashlib.sha256(tok.encode("utf-8")).hexdigest()[:16]
    cached = cache.get(key)
    if cached and cached.get("exp", 0) > time.time():
        return cached["login"]
    login = str(_gh(f"{GH_API}/user", tok).get("login") or "")
    if login:
        cache[key] = {"login": login, "exp": time.time() + 3600}
        _write_cache(cache)
    return login


def _branch_name(raw: str = "") -> str:
    """Mirror of dioneBranchName in lib/git-guard.ts: every write goes to dione/<task-slug>."""
    text = re.sub(r"^refs/heads/", "", (raw or "").strip(), flags=re.I)
    text = re.sub(r"^dione[/-]", "", text, flags=re.I)
    slug = re.sub(r"[^a-z0-9._/-]+", "-", text.lower())
    slug = re.sub(r"/+", "-", slug)
    slug = re.sub(r"\.{2,}", ".", slug).strip("-.")[:60].rstrip("-.")
    if not slug or slug == "dione" or slug in {"main", "master", "production"}:
        slug = DEFAULT_TASK_SLUG
    return BRANCH_PREFIX + slug


def _push_target(owner: str, name: str, tok: str) -> tuple[str, str, bool]:
    """Repository Dione writes to: the repo itself with push access, otherwise the agent's existing fork."""
    meta = _gh(f"{GH_API}/repos/{owner}/{name}", tok)
    perms = meta.get("permissions")
    if not isinstance(perms, dict) or perms.get("push"):
        return owner, name, False
    login = _login(_user_token()) if _user_token() else ""
    if login:
        try:
            fork = _gh(f"{GH_API}/repos/{login}/{name}", tok)
            parent = (fork.get("parent") or {}).get("full_name", "")
            if fork.get("fork") and parent.lower() == f"{owner}/{name}".lower():
                return login, name, True
        except RuntimeError:
            pass
    raise PermissionError(f"Dione has no push access to {owner}/{name}. Call github_fork first so changes go to a fork and arrive as a pull request.")


def _default_branch(owner: str, name: str, tok: str) -> str:
    now = time.time()
    cache = _read_cache()
    br_key = f"br:{owner}/{name}"
    cached = cache.get(br_key)
    if cached and cached.get("exp", 0) > now and cached.get("branch"):
        return cached["branch"]
    try:
        meta = _gh(f"{GH_API}/repos/{owner}/{name}", tok)
        br = str(meta.get("default_branch") or "main")
        cache[br_key] = {"branch": br, "exp": now + 3600}
        _write_cache(cache)
        return br
    except Exception:
        return "main"


def _ensure_branch(owner: str, name: str, tok: str, base: str, branch: str) -> tuple[str, str, bool]:
    """Returns (branch actually used, head sha, created). Falls back to dione-<slug> when a legacy `dione` branch blocks dione/<slug>."""
    alt = branch.replace("/", "-", 1)
    for candidate in (branch, alt):
        try:
            ref = _gh(f"{GH_API}/repos/{owner}/{name}/git/ref/heads/{urllib.parse.quote(candidate, safe='/')}", tok)
            return candidate, ref["object"]["sha"], False
        except RuntimeError as e:
            if "404" not in str(e):
                raise
    base_ref = _gh(f"{GH_API}/repos/{owner}/{name}/git/ref/heads/{urllib.parse.quote(base, safe='/')}", tok)
    sha = base_ref["object"]["sha"]
    for candidate in (branch, alt):
        try:
            _gh(f"{GH_API}/repos/{owner}/{name}/git/refs", tok, method="POST", body={"ref": f"refs/heads/{candidate}", "sha": sha})
            return candidate, sha, True
        except RuntimeError as e:
            if "422" not in str(e) or candidate == alt:
                raise
    raise RuntimeError("Could not create a working branch.")


def _check_safe_path(fp: str):
    if not fp or fp.startswith("..") or "/../" in fp:
        raise ValueError(f"Unsafe repository file path blocked: {fp!r}")
    if BLOCKED_PATH_RE.search(fp):
        raise PermissionError(f"Guardrail blocked committing sensitive or build-artifact file: {fp}")


def github_status(repo: str = "", **kwargs):
    user_tok = _user_token()
    guardrails = {
        "branchPattern": f"{BRANCH_PREFIX}<task-slug>",
        "protectedBranchesBlocked": sorted(PROTECTED_BRANCHES),
        "forkWhenNoPushAccess": True,
        "manualMergeOnly": True,
        "sensitiveFilesBlocked": True,
    }
    if user_tok:
        login = _login(user_tok)
        return {"ok": True, "configured": True, "auth": "account", "login": login or None,
                "coAuthor": _read_coauthor() or None, "guardrails": guardrails}
    app_id, pem = _get_app_creds()
    if not app_id or not pem:
        return {"ok": False, "configured": False, "error": "GitHub is not configured. Save a token under Settings → GitHub Identity."}
    jwt = _mint_jwt(app_id, pem)
    app = _gh(f"{GH_API}/app", jwt)
    installs = _gh(f"{GH_API}/app/installations", jwt)
    return {
        "ok": True,
        "configured": True,
        "auth": "app",
        "appName": app.get("name"),
        "slug": app.get("slug"),
        "coAuthor": _read_coauthor() or None,
        "guardrails": guardrails,
        "installations": [{"id": i.get("id"), "account": (i.get("account") or {}).get("login", "")} for i in installs],
    }


def github_list_repos(repo: str = "", **kwargs):
    user_tok = _user_token()
    if user_tok:
        res = _gh(f"{GH_API}/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member", user_tok)
        return {"ok": True, "repos": [r.get("full_name") for r in res if isinstance(r, dict)]}
    app_id, pem = _get_app_creds()
    if not app_id or not pem:
        return {"ok": False, "error": "GitHub is not configured. Save a token under Settings → GitHub Identity."}
    jwt = _mint_jwt(app_id, pem)
    installs = _gh(f"{GH_API}/app/installations", jwt)
    repos = []
    for inst in installs:
        tok = _gh(f"{GH_API}/app/installations/{inst['id']}/access_tokens", jwt, method="POST")["token"]
        res = _gh(f"{GH_API}/installation/repositories?per_page=100", tok)
        for r in res.get("repositories", []):
            repos.append(r.get("full_name"))
    return {"ok": True, "repos": repos}


def github_list_files(repo: str, path: str = "", branch: str = ""):
    owner, name = _split_repo(repo)
    tok = _installation_token(owner, name)
    fp = path.strip("/")
    q_owner = urllib.parse.quote(owner, safe="")
    q_name = urllib.parse.quote(name, safe="")
    q_fp = urllib.parse.quote(fp, safe="/")
    ref = branch.strip() or _default_branch(owner, name, tok)
    base_url = f"{GH_API}/repos/{q_owner}/{q_name}/contents/{q_fp}" if fp else f"{GH_API}/repos/{q_owner}/{q_name}/contents"
    url = f"{base_url}?ref={urllib.parse.quote(ref, safe='/')}"
    try:
        d = _gh(url, tok)
    except RuntimeError as e:
        if "404" in str(e):
            try:
                d = _gh(base_url, tok)
                ref = _default_branch(owner, name, tok)
            except RuntimeError as e2:
                if "404" in str(e2):
                    return {"ok": False, "error": f"Path '{fp or '/'}' not found in {owner}/{name} (tried branch '{ref}' and default branch)."}
                raise
        else:
            raise
    if isinstance(d, dict):
        return {"ok": True, "repo": repo, "branch": ref, "path": fp, "entries": [{"name": d.get("name"), "path": d.get("path"), "type": d.get("type"), "size": d.get("size", 0)}]}
    return {
        "ok": True,
        "repo": repo,
        "branch": ref,
        "path": fp,
        "entries": [{"name": i.get("name"), "path": i.get("path"), "type": i.get("type"), "size": i.get("size", 0)} for i in d[:100]],
    }


def github_get_file(repo: str, path: str, branch: str = ""):
    owner, name = _split_repo(repo)
    tok = _installation_token(owner, name)
    fp = path.strip("/")
    q_owner = urllib.parse.quote(owner, safe="")
    q_name = urllib.parse.quote(name, safe="")
    q_fp = urllib.parse.quote(fp, safe="/")
    ref = branch.strip() or _default_branch(owner, name, tok)
    base_url = f"{GH_API}/repos/{q_owner}/{q_name}/contents/{q_fp}" if fp else f"{GH_API}/repos/{q_owner}/{q_name}/contents"
    url = f"{base_url}?ref={urllib.parse.quote(ref, safe='/')}"
    try:
        d = _gh(url, tok)
    except RuntimeError as e:
        if "404" in str(e):
            try:
                d = _gh(base_url, tok)
                ref = _default_branch(owner, name, tok)
            except RuntimeError as e2:
                if "404" in str(e2):
                    return {"ok": False, "error": f"File '{fp or '/'}' not found in {owner}/{name} (tried branch '{ref}' and default branch)."}
                raise
        else:
            raise
    if isinstance(d, list):
        return {
            "ok": True,
            "repo": repo,
            "branch": ref,
            "path": fp,
            "entries": [{"name": i.get("name"), "path": i.get("path"), "type": i.get("type"), "size": i.get("size", 0)} for i in d[:100]],
        }
    content = ""
    if d.get("content") and d.get("encoding") == "base64":
        content = base64.b64decode(d["content"]).decode("utf-8", errors="replace")
    return {"ok": True, "repo": repo, "branch": ref, "path": fp, "sha": d.get("sha"), "content": content[:60000]}


def github_create_branch(repo: str, branch: str = "", base: str = ""):
    owner, name = _split_repo(repo)
    tok = _installation_token(owner, name)
    default_br = _default_branch(owner, name, tok)
    base_br = (base or default_br).strip()
    target_owner, target_name, via_fork = _push_target(owner, name, tok)
    used, sha, created = _ensure_branch(target_owner, target_name, tok, base_br, _branch_name(branch))
    return {
        "ok": True,
        "repo": f"{target_owner}/{target_name}",
        "upstream": repo,
        "viaFork": via_fork,
        "branch": used,
        "base": base_br,
        "created": created,
        "sha": sha,
        "guardrailNote": f"Working on '{used}'; '{default_br}' is never modified.",
    }


def github_commit_file(repo: str, branch: str = "", path: str = "", content: str = "", message: str = "", co_author: bool = True):
    owner, name = _split_repo(repo)
    tok = _installation_token(owner, name)
    fp = path.lstrip("/")
    _check_safe_path(fp)

    default_br = _default_branch(owner, name, tok)
    target_owner, target_name, via_fork = _push_target(owner, name, tok)
    work_branch, _, created = _ensure_branch(target_owner, target_name, tok, default_br, _branch_name(branch))

    msg = (message or f"Update {fp}").strip()
    co = _read_coauthor() if co_author else ""
    if co and "co-authored-by:" not in msg.lower():
        msg = f"{msg}\n\nCo-authored-by: {co}"

    identity = _read_identity()
    author_name = (os.environ.get("GITHUB_AUTHOR_NAME", "").strip() or str(identity.get("username") or "").strip()
                   or str(identity.get("botName") or "").strip() or "Dione")
    author_email = os.environ.get("GITHUB_AUTHOR_EMAIL", "").strip() or str(identity.get("email") or "").strip()
    body = {
        "message": msg,
        "content": base64.b64encode(content.encode("utf-8")).decode("ascii"),
        "branch": work_branch,
    }
    # Without an email GitHub attributes the commit to the token's own account, which is the agent identity.
    if author_email:
        ident = {"name": author_name, "email": author_email}
        body["author"] = ident
        body["committer"] = ident
    q_branch = urllib.parse.quote(work_branch, safe="")
    try:
        ex = _gh(f"{GH_API}/repos/{target_owner}/{target_name}/contents/{fp}?ref={q_branch}", tok)
        if ex.get("sha"):
            body["sha"] = ex["sha"]
    except Exception:
        pass

    res = _gh(f"{GH_API}/repos/{target_owner}/{target_name}/contents/{fp}", tok, method="PUT", body=body)
    commit = res.get("commit") or {}
    return {
        "ok": True,
        "repo": f"{target_owner}/{target_name}",
        "upstream": repo,
        "viaFork": via_fork,
        "branch": work_branch,
        "baseBranch": default_br,
        "branchAutoCreated": created,
        "path": fp,
        "commitSha": commit.get("sha"),
        "url": commit.get("html_url"),
        "guardrailNote": f"Committed to '{work_branch}' (never '{default_br}'). Call github_open_pr with the same branch to open or update its pull request.",
    }


def github_open_pr(repo: str, branch: str = "", title: str = "", body: str = "", base: str = ""):
    owner, name = _split_repo(repo)
    tok = _installation_token(owner, name)
    default_br = _default_branch(owner, name, tok)
    base_br = (base or default_br).strip()
    target_owner, target_name, via_fork = _push_target(owner, name, tok)
    work_branch, _, _ = _ensure_branch(target_owner, target_name, tok, base_br, _branch_name(branch))
    head = f"{target_owner}:{work_branch}"

    existing = _gh(f"{GH_API}/repos/{owner}/{name}/pulls?state=open&head={urllib.parse.quote(head, safe=':')}", tok)
    if isinstance(existing, list) and existing:
        return {
            "ok": True,
            "repo": repo,
            "branch": work_branch,
            "viaFork": via_fork,
            "base": base_br,
            "prNumber": existing[0].get("number"),
            "url": existing[0].get("html_url"),
            "reusedExistingPr": True,
            "guardrailNote": f"Updated existing open PR #{existing[0].get('number')} for manual review and merge.",
        }

    pr_title = (title or "Updates from Dione").strip()
    pr_body = (body or f"Changes from Dione on `{work_branch}`, ready for review and a manual merge.").strip()
    pr = _gh(
        f"{GH_API}/repos/{owner}/{name}/pulls",
        tok,
        method="POST",
        body={"title": pr_title, "head": work_branch if not via_fork else head, "base": base_br, "body": pr_body,
              **({"maintainer_can_modify": True} if via_fork else {})},
    )
    return {
        "ok": True,
        "repo": repo,
        "branch": work_branch,
        "viaFork": via_fork,
        "base": base_br,
        "prNumber": pr.get("number"),
        "url": pr.get("html_url"),
        "reusedExistingPr": False,
        "guardrailNote": f"Opened a pull request from '{head}' for manual review and merge on GitHub.",
    }


def github_fork(repo: str):
    """Fork a repository into the agent's account so changes can arrive as a pull request."""
    owner, name = _split_repo(repo)
    tok = _user_token()
    if not tok:
        return {"ok": False, "error": "Forking needs an account token. Save one under Settings → GitHub Identity."}
    login = _login(tok)
    if login and login.lower() == owner.lower():
        return {"ok": False, "error": f"{repo} already belongs to {login}; no fork is needed."}
    fork = _gh(f"{GH_API}/repos/{owner}/{name}/forks", tok, method="POST", body={"default_branch_only": True})
    full_name = str(fork.get("full_name") or f"{login}/{name}")
    for _ in range(10):
        try:
            _gh(f"{GH_API}/repos/{full_name}/git/ref/heads/{urllib.parse.quote(_default_branch(owner, name, tok), safe='/')}", tok)
            break
        except RuntimeError:
            time.sleep(2)
    return {"ok": True, "upstream": repo, "fork": full_name, "url": fork.get("html_url"),
            "guardrailNote": "Commits now go to dione/<task> branches on the fork and arrive upstream as pull requests."}


def github_list_prs(repo: str, state: str = "open", mine_only: bool = True):
    """List pull requests, by default only those opened from Dione's working branches."""
    owner, name = _split_repo(repo)
    if state not in {"open", "closed", "all"}:
        raise ValueError("state must be open, closed, or all.")
    tok = _installation_token(owner, name)
    prs = _gh(f"{GH_API}/repos/{owner}/{name}/pulls?state={state}&per_page=50&sort=updated&direction=desc", tok)
    out = []
    for pr in prs if isinstance(prs, list) else []:
        ref = str((pr.get("head") or {}).get("ref") or "")
        if mine_only and not (ref.startswith(BRANCH_PREFIX) or ref.startswith("dione-") or ref == "dione"):
            continue
        out.append({
            "number": pr.get("number"),
            "title": pr.get("title"),
            "state": "merged" if pr.get("merged_at") else pr.get("state"),
            "draft": bool(pr.get("draft")),
            "branch": ref,
            "base": (pr.get("base") or {}).get("ref"),
            "url": pr.get("html_url"),
            "updatedAt": pr.get("updated_at"),
        })
    return {"ok": True, "repo": repo, "pullRequests": out[:30]}
