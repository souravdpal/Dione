import html as html_lib
import fnmatch
import hashlib
import importlib.metadata
import json
import os
import platform
import re
import shlex
import signal
import shutil
import subprocess
import sys
import threading
import time
import zipfile
import difflib
from datetime import datetime, timezone
from pathlib import Path
from gui import progress, output_dir, download, html, jsx, terminal_card, file_tree, diff_card

_CORE_DIRS = ("input_copies", "project", "exports", "logs", ".pylib", "meta", "uploads")
_MANIFEST_NAME = ".hina_manifest.json"
_IGNORED_PROJECT_DIRS = {"node_modules", ".next", ".git", ".turbo", "dist", "build", "out", "coverage", ".cache", ".venv", "venv"}
_MAX_ZIP_FILES = 5000
_MAX_ZIP_UNPACKED = 512 * 1024 * 1024
_NETWORK_COMMAND = re.compile(
    r"(?:\b(?:curl|wget)\b|\bgit\s+(?:clone|fetch|pull|submodule\s+update)\b|"
    r"\b(?:npm|npx)\b(?:\s+--?[\w=-]+)*\s+(?:install|i|ci|add|update|exec|create|init)\b|\bnpx\b|"
    r"\bpnpm\b(?:\s+--?[\w=-]+)*\s+(?:install|i|add|update|dlx|create|fetch)\b|"
    r"\byarn\b(?:\s+--?[\w=-]+)*\s+(?:install|add|upgrade|create|dlx)\b|\bbunx\b|"
    r"\bbun\b(?:\s+--?[\w=-]+)*\s+(?:install|add|x|create)\b|"
    r"\b(?:pip3?|python(?:3(?:\.\d+)?)?\s+-m\s+pip)\s+install\b|"
    r"\buv\s+(?:pip\s+install|add|sync|run\s+--with)\b|\bcargo\s+(?:install|add|update)\b|"
    r"\bgo\s+(?:install|get)\b|\bdotnet\s+(?:add\s+package|restore)\b)",
    re.IGNORECASE,
)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _iter_files(base: Path, ignore_generated: bool = False):
    for directory, subdirectories, filenames in os.walk(base, followlinks=False):
        if ignore_generated:
            subdirectories[:] = [name for name in subdirectories if name not in _IGNORED_PROJECT_DIRS]
        for filename in filenames:
            path = Path(directory) / filename
            if path.is_file() and not path.is_symlink():
                yield path


def _project_snapshot(project_root: Path) -> dict[str, str]:
    return {
        path.relative_to(project_root).as_posix(): _sha256(path)
        for path in _iter_files(project_root, ignore_generated=True)
    }


_PRIVATE_KEY_BLOCK = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)")
_SECRET_ASSIGNMENT = re.compile(r"(?i)((?<![\w-])[\w.-]*?(?:api[_-]?key|secret(?:[_-]?key)?|token|passw(?:or)?d|pwd|private[_-]?key|credentials?|access[_-]?key(?:[_-]?id)?)(?![\w-])[\"']?\s*[:=]\s*[\"']?)([^\s\"',;]+)")
_AUTH_HEADER = re.compile(r"(?i)(\bauthorization\b[\"']?\s*[:=]\s*[\"']?(?:(?:bearer|basic|token)\s+)?|\bbearer\s+)([^\s\"',;]+)")
_SECRET_SHAPES = re.compile(r"\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{30,})\b")


def _redact_sensitive(value: str) -> str:
    value = _PRIVATE_KEY_BLOCK.sub("[REDACTED PRIVATE KEY]", value)
    value = _AUTH_HEADER.sub(r"\1[REDACTED]", value)
    value = _SECRET_ASSIGNMENT.sub(r"\1[REDACTED]", value)
    value = re.sub(r"(\b[a-z][a-z0-9+.-]*://[^/\s:@]+:)[^/\s@]+@", r"\1[REDACTED]@", value)
    return _SECRET_SHAPES.sub("[REDACTED]", value)


def _terminal_request(project_root: Path) -> tuple[str, str, str, str]:
    """Optional settings from the workspace terminal: log name, actor, and a working directory inside project/."""
    log_name = os.environ.get("HINA_SHELL_LOG_NAME", "")
    if not re.fullmatch(r"cmd_\d{10,25}\.log", log_name):
        log_name = ""
    actor = os.environ.get("HINA_SHELL_ACTOR", "")
    if actor not in {"user", "system"}:
        actor = ""
    cwd = os.environ.get("HINA_SHELL_CWD", "").strip().strip("/")
    if not cwd:
        return log_name, actor, "", ""
    parts = cwd.split("/")
    if any(part in {"", ".", ".."} for part in parts) or len(cwd) > 400:
        return log_name, actor, "", "The working directory must be a folder inside the project."
    current = project_root
    for part in parts:
        current = current / part
        if current.is_symlink() or not current.is_dir():
            return log_name, actor, "", f"project/{cwd} is not a folder."
    return log_name, actor, cwd, ""


def _ensure_skeleton(root: Path, preserve_exports: bool = True) -> list[str]:
    """Restore required directories and a baseline manifest without deleting user data."""
    created: list[str] = []
    for name in _CORE_DIRS:
        directory = root / name
        if directory.is_symlink():
            directory.unlink(missing_ok=True)
            directory.mkdir(parents=True, exist_ok=True, mode=0o700)
            created.append(name)
        elif not directory.is_dir() and not directory.exists():
            directory.mkdir(parents=True, exist_ok=True, mode=0o700)
            created.append(name)
        elif not directory.is_dir():
            raise ValueError(f"Workspace core path {name!r} is not a directory; refusing to overwrite it.")
    manifest_path = root / _MANIFEST_NAME
    if manifest_path.is_symlink():
        manifest_path.unlink(missing_ok=True)
    if not manifest_path.is_file():
        manifest_path.write_text(json.dumps({"version": 1, "files": {}, "updatedAt": _now_iso()}, indent=2), encoding="utf-8")
        created.append(_MANIFEST_NAME)
    baseline_path = root / "meta" / "baseline.json"
    if baseline_path.is_symlink():
        baseline_path.unlink(missing_ok=True)
    if not baseline_path.is_file():
        baseline_path.write_text(json.dumps({"version": 1, "directories": list(_CORE_DIRS), "createdAt": _now_iso()}, indent=2), encoding="utf-8")
        created.append("meta/baseline.json")
    project = root / "project"
    copies = root / "input_copies"
    for snapshot in copies.iterdir():
        if not snapshot.is_file() or snapshot.is_symlink():
            continue
        original_name = re.sub(r"^[0-9a-f]{8}-[0-9a-f-]{27}--", "", snapshot.name, flags=re.IGNORECASE)
        if original_name == snapshot.name:
            continue
        restored = project / original_name
        if not restored.exists():
            restored.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            shutil.copy2(snapshot, restored)
            created.append(f"project/{original_name}")
    return created


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _manifest(root: Path | None = None) -> dict:
    root = root or _workspace_root()
    _ensure_skeleton(root)
    path = root / _MANIFEST_NAME
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("files"), dict):
            return data
    except (OSError, json.JSONDecodeError):
        pass
    data = {"version": 1, "files": {}, "updatedAt": _now_iso()}
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return data


def _save_manifest(data: dict, root: Path | None = None) -> None:
    root = root or _workspace_root()
    data["updatedAt"] = _now_iso()
    # Independent skill calls may update the same session in parallel.
    tmp = root / f"{_MANIFEST_NAME}.{os.getpid()}.{time.time_ns()}.tmp"
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
    try:
        tmp.replace(root / _MANIFEST_NAME)
    finally:
        tmp.unlink(missing_ok=True)


def _refresh_manifest(root: Path | None = None) -> dict:
    root = root or _workspace_root()
    data = _manifest(root)
    records = data["files"]
    tracked = {key: value for key, value in records.items() if value.get("state") in {"original", "exported"}}
    active: set[str] = set()
    for directory in ("input_copies", "project", "exports"):
        base = root / directory
        if not base.is_dir():
            continue
        for path in _iter_files(base, ignore_generated=directory == "project"):
            rel = path.relative_to(root).as_posix()
            if rel == _MANIFEST_NAME:
                continue
            active.add(rel)
            digest = _sha256(path)
            prior = records.get(rel, {})
            state = "exported" if directory == "exports" else ("original" if directory == "input_copies" else ("modified" if prior.get("originalSha256") and digest != prior.get("originalSha256") else prior.get("state", "added")))
            if directory == "project" and not prior.get("originalSha256"):
                state = "added"
            info = path.stat()
            updated_at = prior.get("updatedAt") if prior.get("sha256") == digest else datetime.fromtimestamp(info.st_mtime, timezone.utc).isoformat(timespec="seconds")
            records[rel] = {
                **prior,
                "state": state,
                "size": info.st_size,
                "sha256": digest,
                "updatedAt": updated_at,
            }
            if directory == "input_copies":
                project_rel = f"project/{path.relative_to(base).as_posix()}"
                project_copy = root / project_rel
                if not project_copy.exists():
                    project_copy.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                    shutil.copy2(path, project_copy)
                    records[project_rel] = {"state": "original", "size": path.stat().st_size, "sha256": digest, "originalSha256": digest, "updatedAt": _now_iso()}
                    active.add(project_rel)
    for rel, prior in list(records.items()):
        if rel.startswith("project/") and _IGNORED_PROJECT_DIRS.intersection(Path(rel).parts[1:]):
            records.pop(rel, None)
            continue
        if rel.startswith("project/") and rel not in active and prior.get("state") not in {"deleted", "exported"}:
            records[rel] = {**prior, "state": "deleted", "updatedAt": _now_iso()}
    _save_manifest(data, root)
    return data


def _output_root() -> Path:
    """Return the user's persistent skill output folder."""
    return output_dir().resolve()


def _workspace_root() -> Path:
    """Return this conversation's persistent working folder."""
    output_root = _output_root()
    configured = os.environ.get("HINA_SESSION_DIR", "").strip()
    root = Path(configured).expanduser().resolve() if configured else output_root
    if root != output_root and not root.is_relative_to(output_root):
        raise ValueError("The session workspace must stay inside the private output folder.")
    root.mkdir(parents=True, exist_ok=True)
    root.chmod(0o700)
    _ensure_skeleton(root)
    return root


def _session_file_refs() -> list[dict[str, str]]:
    raw_json = os.environ.get("HINA_SESSION_FILE_REFS_JSON", "").strip()
    input_dir = os.environ.get("HINA_INPUT_DIR", "").strip()
    if not raw_json or not input_dir:
        return []
    try:
        items = json.loads(raw_json)
    except json.JSONDecodeError:
        return []
    if not isinstance(items, list):
        return []
    input_root = Path(input_dir).expanduser().resolve()
    refs: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        file_id = str(item.get("id", ""))
        filename = Path(str(item.get("filename", "upload")).replace("\\", "/")).name
        if not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", file_id, re.IGNORECASE):
            continue
        if not filename or filename in {".", ".."} or file_id in seen:
            continue
        seen.add(file_id)
        refs.append({
            "id": file_id,
            "filename": filename,
            "input_path": str(input_root / f"{file_id}--{filename}"),
            "mime_type": str(item.get("mimeType", "application/octet-stream"))[:120],
        })
    return refs


_DOCKER_WORKSPACE_IMAGE = "hina-workspace:node26"
_WORKSPACE_SERVER_PORTS = tuple(range(3000, 3011)) + (4173, 4200, 4321, 5000) + tuple(range(5173, 5181)) + tuple(range(8000, 8011)) + tuple(range(8080, 8091)) + (8888, 9000)


def _workspace_container_name(root: Path) -> str:
    identity = hashlib.sha256(str(root.resolve()).encode("utf-8")).hexdigest()[:20]
    return f"hina-workspace-{identity}"


def _docker_workspace_available() -> bool:
    """Use Docker when this Dione process can reach its daemon; otherwise use bwrap."""
    docker = shutil.which("docker")
    if not docker:
        return False
    try:
        result = subprocess.run([docker, "info", "--format", "{{.ServerVersion}}"], capture_output=True, text=True, timeout=3)
        return result.returncode == 0 and bool(result.stdout.strip())
    except (OSError, subprocess.TimeoutExpired):
        return False


def _ensure_docker_workspace_image(docker: str, allow_download: bool) -> tuple[bool, str]:
    try:
        present = subprocess.run([docker, "image", "inspect", _DOCKER_WORKSPACE_IMAGE], capture_output=True, text=True, timeout=8)
        if present.returncode == 0:
            return True, ""
        if not allow_download:
            return False, ""
        progress("Preparing the private Docker workspace image")
        dockerfile = Path(__file__).with_name("Dockerfile.workspace")
        built = subprocess.run(
            [docker, "build", "--pull", "-t", _DOCKER_WORKSPACE_IMAGE, "-f", str(dockerfile), str(dockerfile.parent)],
            capture_output=True, text=True, timeout=240,
        )
        if built.returncode == 0:
            return True, ""
        detail = (built.stdout + "\n" + built.stderr).strip()[-3000:]
        return False, f"Could not prepare the Docker workspace image: {detail}"
    except subprocess.TimeoutExpired:
        return False, "Preparing the Docker workspace image exceeded 240 seconds. Retry after Docker can download the base image."
    except OSError as exc:
        return False, f"Could not start Docker: {exc}"


def _docker_command(docker: str, *arguments: str, timeout: int = 10) -> subprocess.CompletedProcess[str]:
    return subprocess.run([docker, *arguments], capture_output=True, text=True, timeout=timeout)


def _published_host_port(docker: str, container_name: str, container_port: int) -> int | None:
    result = _docker_command(docker, "inspect", "--format={{json .NetworkSettings.Ports}}", container_name)
    try:
        bindings = json.loads(result.stdout.strip()) if result.returncode == 0 else {}
        candidates = bindings.get(f"{container_port}/tcp") or []
        host_port = int(candidates[0]["HostPort"]) if candidates else 0
        if host_port > 0:
            return host_port
    except (json.JSONDecodeError, KeyError, TypeError, ValueError, IndexError):
        pass
    # `docker port` is authoritative on engines where inspect does not include
    # the allocated host port in NetworkSettings yet.
    result = _docker_command(docker, "port", container_name, f"{container_port}/tcp")
    match = re.search(r"127\.0\.0\.1:(\d+)", result.stdout)
    return int(match.group(1)) if result.returncode == 0 and match else None


def _ensure_docker_workspace_container(docker: str, root: Path, network_policy: str) -> tuple[bool, str, str]:
    name = _workspace_container_name(root)
    inspected = _docker_command(docker, "inspect", "--format={{.State.Running}}", name)
    exists = inspected.returncode == 0
    if exists:
        bindings_raw = _docker_command(docker, "inspect", "--format={{json .HostConfig.PortBindings}}", name).stdout.strip()
        try:
            bindings = json.loads(bindings_raw) if bindings_raw else {}
        except json.JSONDecodeError:
            bindings = {}
        if not all(bindings.get(f"{port}/tcp") for port in _WORKSPACE_SERVER_PORTS):
            progress("Updating this chat's Docker workspace to publish local development ports")
            removed = _docker_command(docker, "rm", "-f", name, timeout=20)
            if removed.returncode != 0:
                return False, name, (removed.stderr or removed.stdout).strip()[-2000:]
            exists = False
    if exists:
        if inspected.stdout.strip() != "true":
            started = _docker_command(docker, "start", name, timeout=30)
            if started.returncode != 0:
                return False, name, (started.stderr or started.stdout).strip()[-2000:]
    else:
        progress("Creating this chat's persistent Docker workspace")
        workspace_mounts = [
            "--mount", f"type=bind,source={root.resolve()},target=/workspace",
            "--mount", f"type=bind,source={root / 'input_copies'},target=/workspace/input_copies,readonly",
            "--mount", f"type=bind,source={root / 'uploads'},target=/workspace/uploads,readonly",
            "--mount", f"type=bind,source={root / 'meta'},target=/workspace/meta,readonly",
            "--mount", f"type=bind,source={root / _MANIFEST_NAME},target=/workspace/{_MANIFEST_NAME},readonly",
        ]
        create_args = [
            "create", "--name", name, "--restart", "unless-stopped", "--init", "--read-only",
            "--network", "bridge" if network_policy == "allow" else "none",
            *( ["--dns", "1.1.1.1", "--dns", "8.8.8.8"] if network_policy == "allow" else [] ),
            "--label", "com.hina.workspace=true",
            "--label", f"com.hina.workspace-id={name.removeprefix('hina-workspace-')}",
            "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "--pids-limit", "512", "--memory", "4g", "--cpus", "2",
            "--user", f"{os.getuid()}:{os.getgid()}", "--hostname", "hina-workspace",
            "--tmpfs", "/tmp:rw,nosuid,nodev,size=1g",
            *[argument for port in _WORKSPACE_SERVER_PORTS for argument in ("--publish", f"127.0.0.1::{port}")],
            *workspace_mounts,
            "--env", "HOME=/workspace", "--env", "TMPDIR=/tmp",
            "--env", "PYTHONPATH=/workspace/.pylib", "--env", "PYTHONUNBUFFERED=1",
            "--entrypoint", "/bin/bash", _DOCKER_WORKSPACE_IMAGE,
            "-lc", "while :; do sleep 3600; done",
        ]
        created = _docker_command(docker, *create_args, timeout=30)
        if created.returncode != 0:
            return False, name, (created.stderr or created.stdout).strip()[-2000:]
        started = _docker_command(docker, "start", name, timeout=30)
        if started.returncode != 0:
            _docker_command(docker, "rm", "-f", name, timeout=15)
            return False, name, (started.stderr or started.stdout).strip()[-2000:]

    networks_raw = _docker_command(docker, "inspect", "--format={{json .NetworkSettings.Networks}}", name).stdout.strip()
    try:
        networks = json.loads(networks_raw) if networks_raw else {}
    except json.JSONDecodeError:
        networks = {}
    has_bridge = "bridge" in networks
    if network_policy == "allow" and not has_bridge:
        connected = _docker_command(docker, "network", "connect", "bridge", name)
        if connected.returncode != 0 and "already exists" not in connected.stderr.lower():
            return False, name, connected.stderr.strip()[-2000:]
    elif network_policy != "allow" and has_bridge:
        disconnected = _docker_command(docker, "network", "disconnect", "bridge", name)
        if disconnected.returncode != 0:
            return False, name, disconnected.stderr.strip()[-2000:]
    return True, name, ""


def manage_workspace_container(action: str = "status") -> dict:
    """Inspect, destroy, or recreate this chat's persistent Docker environment. Workspace files are kept."""
    if action not in {"status", "destroy", "recreate"}:
        return {"ok": False, "error": "action must be status, destroy, or recreate."}
    root = _workspace_root()
    docker = shutil.which("docker")
    if not docker or not _docker_workspace_available():
        return {"ok": False, "error": "Docker is not available to Dione's server process."}
    name = _workspace_container_name(root)
    if action == "status":
        result = _docker_command(docker, "inspect", "--format={{.State.Running}}", name)
        return {"ok": True, "container": name, "status": "running" if result.returncode == 0 and result.stdout.strip() == "true" else "stopped" if result.returncode == 0 else "not_created"}
    removed = _docker_command(docker, "rm", "-f", name, timeout=20)
    if removed.returncode != 0 and "no such container" not in removed.stderr.lower():
        return {"ok": False, "container": name, "error": (removed.stderr or removed.stdout).strip()[-2000:]}
    if action == "destroy":
        progress("Removed this chat's Docker container; workspace files were kept")
        return {"ok": True, "container": name, "status": "destroyed", "workspace_files_kept": True}
    policy = os.environ.get("HINA_SANDBOX_NETWORK_POLICY", "allow").strip().lower()
    if policy not in {"off", "ask", "allow"}:
        policy = "off"
    image_ready, image_error = _ensure_docker_workspace_image(docker, policy == "allow")
    if not image_ready:
        return {"ok": False, "container": name, "error": image_error or "The Docker workspace image is not available."}
    ready, _, error = _ensure_docker_workspace_container(docker, root, policy)
    if not ready:
        return {"ok": False, "container": name, "error": error}
    return {"ok": True, "container": name, "status": "running", "workspace_files_kept": True}


def _sync_uploads(root: Path) -> list[str]:
    """Copy only files attached to this conversation, and never replace edits."""
    refs = _session_file_refs()
    synced: list[str] = []
    if refs:
        uploads_dir = root / "uploads"
        uploads_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        for ref in refs:
            src = Path(ref["input_path"])
            name = f"{ref['id']}--{ref['filename']}"
            dest = uploads_dir / name
            if src.is_file() and not dest.exists():
                shutil.copy2(src, dest)
            if dest.is_file():
                synced.append(f"uploads/{name}")
                original = root / "input_copies" / name
                if not original.exists():
                    shutil.copy2(dest, original)
                active = root / "project" / ref["filename"]
                if not active.exists():
                    active.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                    shutil.copy2(original, active)
                manifest = _manifest(root)
                digest = _sha256(original)
                manifest["files"][f"input_copies/{name}"] = {"state": "original", "size": original.stat().st_size, "sha256": digest, "updatedAt": _now_iso()}
                project_rel = f"project/{ref['filename']}"
                manifest["files"].setdefault(project_rel, {"state": "original", "size": active.stat().st_size, "sha256": _sha256(active), "originalSha256": digest, "updatedAt": _now_iso(), "originUpload": ref["id"]})
                _save_manifest(manifest, root)
    return synced


def _safe_rel_path(rel_path: str) -> Path:
    cleaned = rel_path.replace("\\", "/").strip().lstrip("/")
    parts = [p for p in cleaned.split("/") if p not in {"", ".", ".."}]
    if not parts:
        raise ValueError(f"Invalid relative path: {rel_path!r}")
    return Path(*parts)


def _resolve_in_workspace(rel_path: str) -> Path:
    root = _workspace_root()
    target = (root / _safe_rel_path(rel_path)).resolve()
    if not target.is_relative_to(root):
        raise ValueError("Path escapes workspace boundary.")
    return target


def _file_metadata(base: Path, limit: int = 200, exclude_top_level: set[str] | None = None) -> list[dict]:
    excluded = exclude_top_level or set()
    files: list[dict] = []
    if not base.is_dir():
        return files
    for item in _iter_files(base, ignore_generated=base.name == "project"):
        try:
            relative = item.relative_to(base)
            if (
                (relative.parts and relative.parts[0] in excluded)
                or ".metadata" in relative.parts
            ):
                continue
            info = item.stat()
            files.append({
                "path": relative.as_posix(),
                "bytes": info.st_size,
                "modified": int(info.st_mtime),
                "extension": item.suffix.lower(),
            })
            if len(files) >= limit:
                break
        except OSError:
            continue
    return files


def _render_terminal_card(title: str, command: str, output: str, exit_code: int, duration_ms: float) -> None:
    """Render a compact terminal card in Dione's chat UI."""
    badge_color = "#22c55e" if exit_code == 0 else "#ef4444"
    status = f"EXIT {exit_code}"
    doc = f"""<!DOCTYPE html>
<html><head><style>
  body {{ background:#090d16; color:#e2e8f0; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; padding:14px; margin:0; font-size:12.5px; }}
  .top {{ display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #1e293b; padding-bottom:8px; margin-bottom:10px; font-family:system-ui,sans-serif; }}
  .badge {{ background:{badge_color}22; color:{badge_color}; border:1px solid {badge_color}55; padding:2px 8px; border-radius:999px; font-weight:600; font-size:11px; }}
  .cmd {{ color:#38bdf8; margin-bottom:8px; white-space:pre-wrap; word-break:break-all; }}
  pre {{ margin:0; background:#0f172a; padding:10px; border-radius:6px; white-space:pre-wrap; line-height:1.45; max-height:240px; overflow:auto; }}
</style></head>
<body>
  <div class="top">
    <span><strong>{html_lib.escape(title)}</strong> · {duration_ms} ms</span>
    <span class="badge">{status}</span>
  </div>
  <div class="cmd">$ {html_lib.escape(command)}</div>
  <pre>{html_lib.escape(output.strip() or "(no output)")}</pre>
</body></html>"""
    html(doc, title=title, height=320)


# ---------------------------------------------------------------------------
# 1. Token-Lean Workspace Map (Metadata Only, Zero File Dumps)
# ---------------------------------------------------------------------------

def workspace_overview() -> dict:
    """List this chat's files and persistent output files without reading file bodies."""
    progress("Checking this chat's workspace and output files...")
    root = _workspace_root()
    synced_uploads = _sync_uploads(root)
    output_root = _output_root()

    pkgs = sorted(
        dist.metadata["Name"]
        for dist in importlib.metadata.distributions()
        if dist.metadata.get("Name")
    )[:60]

    return {
        "cwd": str(root),
        "os": f"{platform.system()} {platform.release()}",
        "python": platform.python_version(),
        "runtime_tools": {
            name: tool_path
            for name in ("node", "npm", "npx", "pnpm", "yarn", "bun", "python3", "uv", "git")
            if (tool_path := shutil.which(name))
        },
        "uploaded_files": synced_uploads,
        "workspace_files": _file_metadata(root),
        "output_files": _file_metadata(output_root, exclude_top_level={"sessions"}),
        "installed_packages_sample": pkgs,
        "token_saving_hint": "Use list_files for a focused listing and inspect_code_slice or run_shell to read only the needed part of a file.",
    }


def list_files(location: str = "session", pattern: str = "", limit: int = 100) -> dict:
    """List files in this session, the user's output folder, or the upload inbox; never reads contents."""
    if not isinstance(location, str) or location not in {"session", "output", "input"}:
        return {"error": "location must be session, output, or input."}
    pattern = pattern.strip().lower() if isinstance(pattern, str) else ""
    try:
        limit = max(1, min(200, int(limit)))
    except (TypeError, ValueError):
        return {"error": "limit must be an integer between 1 and 200."}

    if location == "session":
        root = _workspace_root()
        _sync_uploads(root)
        records = _file_metadata(root, limit=5000)
    elif location == "output":
        root = _output_root()
        records = _file_metadata(root, limit=5000, exclude_top_level={"sessions"})
    else:
        input_dir = os.environ.get("HINA_INPUT_DIR", "").strip()
        root = Path(input_dir).expanduser().resolve() if input_dir else Path()
        records = []
        if input_dir and root.is_dir():
            for item in sorted(root.iterdir()):
                try:
                    if not item.is_file() or item.is_symlink():
                        continue
                    match = re.match(r"^([0-9a-f-]{36})--(.+)$", item.name, re.IGNORECASE)
                    info = item.stat()
                    file_id = match.group(1) if match else ""
                    session_copy = _workspace_root() / "uploads" / item.name
                    mime_type = "application/octet-stream"
                    if file_id:
                        try:
                            metadata = json.loads((root / ".metadata" / f"{file_id}.json").read_text(encoding="utf-8"))
                            if isinstance(metadata.get("mimeType"), str):
                                mime_type = metadata["mimeType"]
                        except (OSError, json.JSONDecodeError):
                            pass
                    records.append({
                        "id": file_id,
                        "filename": match.group(2) if match else item.name,
                        "path": f"input/{item.name}",
                        "bytes": info.st_size,
                        "modified": int(info.st_mtime),
                        "mime_type": mime_type,
                        "session_copy": session_copy.is_file(),
                        "session_path": f"uploads/{item.name}" if session_copy.is_file() else "",
                    })
                except OSError:
                    continue

    if pattern:
        records = [item for item in records if fnmatch.fnmatch(item["path"].lower(), pattern) or pattern in Path(item["path"]).name.lower()]
    truncated = len(records) > limit
    return {"location": location, "files": records[:limit], "count": min(len(records), limit), "truncated": truncated}


def remove_input_file(file_id: str) -> dict:
    """Remove one input upload after preserving it in this chat's workspace."""
    if not isinstance(file_id, str) or not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", file_id, re.IGNORECASE):
        return {"error": "Pass the upload id returned by list_files(location='input')."}
    input_dir = os.environ.get("HINA_INPUT_DIR", "").strip()
    if not input_dir:
        return {"error": "The private input folder is unavailable in this skill run."}
    input_root = Path(input_dir).expanduser().resolve()
    matches = [item for item in input_root.glob(f"{file_id}--*") if item.is_file() and not item.is_symlink()]
    if not matches:
        return {"status": "already_removed", "file_id": file_id}
    source = matches[0].resolve()
    if not source.is_relative_to(input_root):
        return {"error": "That upload path is outside the user's input folder."}

    preserved = import_input_file(file_id)
    if preserved.get("status") not in {"imported", "already_in_session"}:
        return {"error": str(preserved.get("error", "The session copy could not be verified; the original upload was kept."))}
    metadata_source = input_root / ".metadata" / f"{file_id}.json"
    try:
        source.unlink()
        metadata_source.unlink(missing_ok=True)
    except OSError as error:
        return {"error": f"The session copy is safe, but the input upload could not be removed: {error}"}
    progress(f"Removed the original upload for {source.name}; its session copy is retained.")
    return {"status": "removed", "file_id": file_id, "filename": source.name.split("--", 1)[-1], "session_path": preserved.get("session_path", "")}


def import_input_file(file_id: str) -> dict:
    """Copy one input upload into this chat's persistent workspace without deleting the original."""
    if not isinstance(file_id, str) or not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", file_id, re.IGNORECASE):
        return {"error": "Pass the upload id returned by list_files(location='input')."}
    input_dir = os.environ.get("HINA_INPUT_DIR", "").strip()
    if not input_dir:
        return {"error": "The private input folder is unavailable in this skill run."}
    input_root = Path(input_dir).expanduser().resolve()
    matches = [item for item in input_root.glob(f"{file_id}--*") if item.is_file() and not item.is_symlink()]
    if not matches:
        existing = _workspace_root() / "uploads"
        retained = next((item for item in existing.glob(f"{file_id}--*") if item.is_file() and not item.is_symlink()), None)
        if retained:
            return {"status": "already_in_session", "file_id": file_id, "session_path": retained.relative_to(_workspace_root()).as_posix()}
        return {"error": "The input file no longer exists and has no copy in this conversation's workspace."}
    source = matches[0].resolve()
    if not source.is_relative_to(input_root):
        return {"error": "That upload path is outside the user's input folder."}

    root = _workspace_root()
    _sync_uploads(root)
    session_copy = root / "uploads" / source.name
    session_copy.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if session_copy.is_symlink():
        return {"error": "The session path is not a safe regular file; the original upload was kept."}
    if not session_copy.exists():
        shutil.copy2(source, session_copy)
    if not session_copy.is_file():
        return {"error": "The session copy could not be verified; the original upload was kept."}

    metadata_source = input_root / ".metadata" / f"{file_id}.json"
    metadata_target = root / ".metadata" / f"{file_id}.json"
    try:
        if metadata_source.is_file() and not metadata_target.exists():
            metadata_target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            shutil.copy2(metadata_source, metadata_target)
    except OSError as error:
        return {"error": f"The file was copied, but its metadata could not be preserved: {error}"}
    return {"status": "imported", "file_id": file_id, "filename": source.name.split("--", 1)[-1], "session_path": f"uploads/{source.name}"}


def export_file(rel_path: str, filename: str = "", title: str = "") -> dict:
    """Copy a finished session file into the user output folder and show a download card."""
    source = _resolve_in_workspace(rel_path)
    if not source.is_file() or source.is_symlink():
        return {"error": f"Session file not found: {rel_path}"}
    requested = filename.strip() or source.name
    safe_name = Path(requested.replace("\\", "/")).name
    safe_name = re.sub(r"[\x00-\x1f\x7f]", "_", safe_name).strip(" .")
    if not safe_name or safe_name in {".", ".."}:
        return {"error": "filename must be a valid single file name."}

    session_exports = _workspace_root() / "exports"
    user_exports = _output_root() / "exports"
    session_exports.mkdir(parents=True, exist_ok=True, mode=0o700)
    user_exports.mkdir(parents=True, exist_ok=True, mode=0o700)
    stem, suffix = Path(safe_name).stem, Path(safe_name).suffix
    number = 1
    while True:
        candidate = safe_name if number == 1 else f"{stem}-{number}{suffix}"
        if not (session_exports / candidate).exists() and not (user_exports / candidate).exists():
            break
        number += 1
    target = session_exports / candidate
    shutil.copy2(source, target)
    shutil.copy2(source, user_exports / candidate)
    manifest = _manifest()
    rel_export = f"exports/{target.name}"
    manifest["files"][rel_export] = {"state": "exported", "size": target.stat().st_size, "sha256": _sha256(target), "updatedAt": _now_iso(), "source": rel_path}
    _save_manifest(manifest)
    download(target.name, title=title.strip() or target.name, description=f"Exported from this chat: {rel_path}")
    return {"status": "exported", "path": f"exports/{target.name}", "filename": target.name}


def workspace_status() -> dict:
    """Return a compact manifest summary grouped by file state."""
    data = _refresh_manifest()
    grouped = {key: [] for key in ("Modified", "Added", "Deleted", "Original", "Exported")}
    state_names = {"modified": "Modified", "added": "Added", "deleted": "Deleted", "original": "Original", "exported": "Exported"}
    for path, item in sorted(data["files"].items()):
        group = state_names.get(item.get("state"))
        if group:
            grouped[group].append({"path": path, "size": item.get("size", 0), "sha256": item.get("sha256", ""), "updatedAt": item.get("updatedAt", ""), "originZip": item.get("originZip")})
    return {"workspace": "/workspace", "groups": grouped, "counts": {name: len(files) for name, files in grouped.items()}}


def diff_file(rel_path: str) -> dict:
    """Show a unified diff from the immutable input copy or initial project snapshot."""
    rel = _safe_rel_path(rel_path).as_posix()
    if rel.startswith("project/"):
        rel = rel[len("project/"):]
    project_path = _resolve_in_workspace(f"project/{rel}")
    original_path = _resolve_in_workspace(f"input_copies/{rel}")
    data = _manifest()
    record = data["files"].get(f"project/{rel}", {})
    if not original_path.is_file() and isinstance(record.get("originUpload"), str):
        candidates = list((_workspace_root() / "input_copies").glob(f"{record['originUpload']}--*"))
        original_path = candidates[0] if candidates else original_path
    if not original_path.is_file():
        candidate = record
        original_hash = candidate.get("originalSha256")
        if not original_hash:
            state = candidate.get("state", "added")
            diff_card(f"project/{rel}", "", state if state in {"modified", "added", "deleted", "original", "exported"} else "added")
            return {"path": rel, "state": state, "diff": "", "message": "No original snapshot exists; this file is new."}
        diff_card(f"project/{rel}", "", "modified")
        return {"path": rel, "state": candidate.get("state", "unknown"), "diff": "", "message": "The initial snapshot is unavailable."}
    before = original_path.read_text(encoding="utf-8", errors="replace").splitlines(keepends=True)
    after = project_path.read_text(encoding="utf-8", errors="replace").splitlines(keepends=True) if project_path.is_file() else []
    patch = "".join(difflib.unified_diff(before, after, fromfile=f"input_copies/{rel}", tofile=f"project/{rel}"))
    state = "modified" if project_path.exists() and patch else "deleted" if not project_path.exists() else "original"
    diff_card(f"project/{rel}", patch[:100_000], state)
    return {"path": rel, "state": state, "diff": patch[:100_000]}


def extract_zip(file_id_or_path: str, dest: str = "project") -> dict:
    """Safely extract a workspace ZIP after enforcing traversal and size limits."""
    if dest != "project":
        return {"error": "dest must be project."}
    source_path = file_id_or_path
    if re.fullmatch(r"[0-9a-f]{8}-[0-9a-f-]{27}", file_id_or_path, re.IGNORECASE):
        matches = list((_workspace_root() / "uploads").glob(f"{file_id_or_path}--*"))
        if matches:
            source_path = matches[0].relative_to(_workspace_root()).as_posix()
    source = _resolve_in_workspace(source_path)
    if not source.is_file() or not zipfile.is_zipfile(source):
        return {"error": "ZIP file was not found or is invalid."}
    target_root = _resolve_in_workspace("project")
    created_files: list[Path] = []
    total_written = 0
    try:
        with zipfile.ZipFile(source) as archive:
            members = archive.infolist()
            if len(members) > _MAX_ZIP_FILES or sum(item.file_size for item in members) > _MAX_ZIP_UNPACKED:
                return {"error": "ZIP exceeds the safe extraction limits (5,000 files or 512 MiB expanded)."}
            cleaned = []
            seen_members: set[str] = set()
            for member in members:
                name = member.filename.replace("\\", "/")
                path = Path(name)
                mode = member.external_attr >> 16
                file_type = mode & 0o170000
                if not name or path.is_absolute() or re.match(r"^[A-Za-z]:", name) or any(part in {"..", ""} for part in path.parts) or file_type not in {0, 0o100000, 0o040000}:
                    return {"error": f"Unsafe archive member rejected: {member.filename[:160]}"}
                destination = (target_root / path).resolve()
                if not destination.is_relative_to(target_root):
                    return {"error": "ZIP contains a path outside the project directory."}
                relative = destination.relative_to(target_root).as_posix()
                if relative in seen_members:
                    return {"error": f"ZIP contains duplicate path: {relative}"}
                seen_members.add(relative)
                if not member.is_dir() and destination.exists():
                    return {"error": f"Extraction would overwrite an existing project file: {relative}. Move or rename it first."}
                cleaned.append((member, destination))
            for member, destination in cleaned:
                if member.is_dir():
                    destination.mkdir(parents=True, exist_ok=True, mode=0o700)
                    continue
                destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                created_files.append(destination)
                with archive.open(member) as reader, destination.open("xb") as writer:
                    while chunk := reader.read(1024 * 1024):
                        total_written += len(chunk)
                        if total_written > _MAX_ZIP_UNPACKED:
                            raise ValueError("Archive expanded beyond the 512 MiB safety limit.")
                        writer.write(chunk)
    except (OSError, ValueError, zipfile.BadZipFile, RuntimeError) as error:
        for created in reversed(created_files):
            try:
                created.unlink(missing_ok=True)
            except OSError:
                pass
        return {"error": f"ZIP extraction failed: {error}"}
    manifest = _manifest()
    extracted = []
    for _member, destination in cleaned:
        if destination.is_file():
            rel = destination.relative_to(_workspace_root()).as_posix()
            manifest["files"][rel] = {"state": "added", "size": destination.stat().st_size, "sha256": _sha256(destination), "updatedAt": _now_iso(), "originZip": file_id_or_path}
            extracted.append(destination.relative_to(target_root).as_posix())
    _save_manifest(manifest)
    file_tree(extracted, title=f"ZIP contents · {len(extracted)} files")
    return {"status": "extracted", "count": len(extracted), "files": extracted[:200], "truncated": len(extracted) > 200}


def export_changes(mode: str = "changed_or_zip") -> dict:
    """Export modified/new project files individually or as a clean project archive."""
    if mode not in {"changed_or_zip", "files", "zip"}:
        return {"error": "mode must be changed_or_zip, files, or zip."}
    status = workspace_status()
    changed = [item["path"] for name in ("Modified", "Added") for item in status["groups"][name] if item["path"].startswith("project/")]
    if mode == "zip" or (mode == "changed_or_zip" and any(Path(path).suffix.lower() == ".zip" for path in changed)):
        root = _resolve_in_workspace("project")
        exports = _resolve_in_workspace("exports")
        name = f"project-{int(time.time())}.zip"
        archive_path = exports / name
        excluded = {".pylib", "__pycache__", "node_modules"}
        with zipfile.ZipFile(archive_path, "w", zipfile.ZIP_DEFLATED) as archive:
            for path in sorted(root.rglob("*")):
                if path.is_symlink() or not path.is_file() or any(part in excluded for part in path.relative_to(root).parts):
                    continue
                archive.write(path, path.relative_to(root).as_posix())
        manifest = _manifest()
        manifest["files"][f"exports/{name}"] = {"state": "exported", "size": archive_path.stat().st_size, "sha256": _sha256(archive_path), "updatedAt": _now_iso(), "source": "project/"}
        _save_manifest(manifest)
        download(name, title=name, description="Clean project archive")
        return {"status": "exported", "path": f"exports/{name}", "filename": name}
    results = [export_file(path, title=Path(path).name) for path in changed]
    return {"status": "exported", "files": results, "count": sum(1 for item in results if item.get("status") == "exported")}


def reset_workspace(preserve_exports: bool = True) -> dict:
    """Reset the editable project and logs, restore input copies, and optionally preserve exports."""
    if not preserve_exports and os.environ.get("HINA_ALLOW_DESTRUCTIVE_RESET") != "1":
        return {"error": "Destructive reset requires an approved permission and is currently disabled."}
    root = _workspace_root()
    if preserve_exports:
        for name in ("project", "logs", ".pylib"):
            target = root / name
            if target.exists() and not target.is_symlink():
                shutil.rmtree(target)
    else:
        manifest = _manifest(root)
        exported_names = [Path(rel).name for rel, item in manifest["files"].items() if rel.startswith("exports/") and item.get("state") == "exported"]
        global_exports = _output_root() / "exports"
        for name in exported_names:
            for candidate in (root / "exports" / name, global_exports / name):
                if candidate.is_file() and not candidate.is_symlink():
                    candidate.unlink()
        for name in ("input_copies", "project", "exports", "logs", ".pylib", "uploads"):
            path = root / name
            if path.exists():
                shutil.rmtree(path)
    restored = _ensure_skeleton(root)
    _save_manifest({"version": 1, "files": {}, "updatedAt": _now_iso()}, root)
    if preserve_exports:
        _refresh_manifest(root)
    return {"status": "ready", "created": restored, "preserved_exports": preserve_exports}


# ---------------------------------------------------------------------------
# 2. Sandboxed Linux Terminal Inside Workspace (sed, grep, cat << 'EOF', python)
# ---------------------------------------------------------------------------

_SANDBOX_MEMORY_MAX = "4G"
_SANDBOX_TASKS_MAX = "512"
_SANDBOX_FILE_SIZE_MAX = 1024 * 1024 * 1024


def _limit_child_resources() -> None:
    """Runs in the forked child before exec: no core dumps, and no single file over 1 GiB."""
    try:
        import resource
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_FSIZE, (_SANDBOX_FILE_SIZE_MAX, _SANDBOX_FILE_SIZE_MAX))
    except (ImportError, ValueError, OSError):
        pass


def _cgroup_limit_prefix(env: dict[str, str]) -> list[str]:
    """Bubblewrap has no memory or process cap, so wrap it in a transient user systemd scope when one is available."""
    if os.environ.get("HINA_SANDBOX_CGROUP", "1").strip() == "0":
        return []
    systemd_run = shutil.which("systemd-run")
    if not systemd_run or not env.get("XDG_RUNTIME_DIR"):
        return []
    # Without --expand-environment=no (systemd 254+), systemd-run rewrites $VAR in the command itself.
    prefix = [systemd_run, "--user", "--scope", "--quiet", "--collect", "--expand-environment=no",
              "-p", f"MemoryMax={_SANDBOX_MEMORY_MAX}", "-p", "MemorySwapMax=0", "-p", f"TasksMax={_SANDBOX_TASKS_MAX}", "--"]
    try:
        probe = subprocess.run([*prefix, "/bin/true"], env=env, capture_output=True, timeout=4)
        return prefix if probe.returncode == 0 else []
    except (OSError, subprocess.SubprocessError):
        return []


# Background runs: servers, games, watchers, and desktop (GUI) programs keep running after
# run_shell returns. Each one is recorded under meta/processes/, which sandboxed commands can
# only read, so a workspace command cannot point Stop at an arbitrary host process.
_PROCESS_LOG_RE = re.compile(r"^cmd_\d{10,25}\.log$")
_BACKGROUND_LOG_LIMIT = 4_000_000
_SERVER_COMMAND = re.compile(
    r"\b(?:npm|pnpm|yarn|bun)\s+run\s+(?:dev|start|preview|serve)\b|"
    r"\b(?:npx\s+)?next\s+(?:dev|start)\b|\b(?:npx\s+)?vite(?!\s+build)(?:\s+preview)?\b|"
    r"\buvicorn\s+[\w.]+|\bflask\s+run\b|\bmanage\.py\s+runserver\b|"
    r"\bhttp-server\b|\bpython(?:3(?:\.\d+)?)?\s+-m\s+http\.server\b",
    re.IGNORECASE,
)


def _process_dir(root: Path) -> Path:
    directory = root / "meta" / "processes"
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def _host_start_time(pid: int) -> str:
    """Field 22 of /proc/<pid>/stat; it changes when a pid is reused."""
    try:
        stat = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
        return stat[stat.rindex(")") + 2:].split()[19]
    except (OSError, ValueError, IndexError):
        return ""


def _background_wrapper(log_inside: str, command: str, pgid_file: str = "") -> str:
    """Runs the command, keeps the log under the per-command cap without stopping the program, and records its exit."""
    log = shlex.quote(log_inside)
    lines = [f"echo $$ > {shlex.quote(pgid_file)}"] if pgid_file else []
    lines += [
        "hina_start=$(date +%s%3N)",
        f"/bin/bash --noprofile --norc -c {shlex.quote(command)} < /dev/null 2>&1 | {{ stdbuf -o0 head -c {_BACKGROUND_LOG_LIMIT} 2>/dev/null || cat; cat > /dev/null; }} >> {log}",
        "hina_code=${PIPESTATUS[0]}",
        f"printf '\\n[HINA_RESULT] exit_code=%s duration_ms=%s\\n' \"$hina_code\" \"$(( $(date +%s%3N) - hina_start ))\" >> {log}",
    ]
    return "\n".join(lines)


def _gui_bwrap_args() -> list[str]:
    """Display, GPU, and audio sockets for a desktop program, mounted after the private /tmp."""
    args = ["--dev-bind-try", "/dev/dri", "/dev/dri"]
    display = re.fullmatch(r"(?:unix)?:(\d+)(?:\.\d+)?", os.environ.get("DISPLAY", "").strip())
    if display and Path(f"/tmp/.X11-unix/X{display.group(1)}").exists():
        socket = f"/tmp/.X11-unix/X{display.group(1)}"
        args += ["--dir", "/tmp/.X11-unix", "--bind", socket, socket, "--setenv", "DISPLAY", f":{display.group(1)}"]
        xauthority = os.environ.get("XAUTHORITY", "")
        if xauthority and Path(xauthority).is_file():
            args += ["--ro-bind", xauthority, "/tmp/.Xauthority", "--setenv", "XAUTHORITY", "/tmp/.Xauthority"]
    runtime = os.environ.get("XDG_RUNTIME_DIR", "")
    if runtime and Path(runtime).is_dir():
        args += ["--dir", "/tmp/xdg-runtime", "--setenv", "XDG_RUNTIME_DIR", "/tmp/xdg-runtime"]
        wayland = os.environ.get("WAYLAND_DISPLAY", "").strip()
        if wayland and "/" not in wayland and Path(runtime, wayland).exists():
            args += ["--bind", str(Path(runtime, wayland)), f"/tmp/xdg-runtime/{wayland}", "--setenv", "WAYLAND_DISPLAY", wayland]
        for audio in ("pulse/native", "pipewire-0"):
            if Path(runtime, audio).exists():
                args += ["--bind", str(Path(runtime, audio)), f"/tmp/xdg-runtime/{audio}"]
    return args


def _log_result(log_path: Path) -> tuple[int, float] | None:
    try:
        with log_path.open("rb") as handle:
            handle.seek(max(0, log_path.stat().st_size - 400))
            tail = handle.read().decode("utf-8", errors="replace")
    except OSError:
        return None
    match = re.search(r"\[HINA_RESULT\] exit_code=(-?\d+) duration_ms=([\d.]+)", tail)
    return (int(match.group(1)), float(match.group(2))) if match else None


def _log_body(log_path: Path, limit: int = 3000) -> str:
    try:
        with log_path.open("rb") as handle:
            size = log_path.stat().st_size
            head = handle.read(2000).decode("utf-8", errors="replace")
            start = head.find("\n\n") + 2 if "\n\n" in head else 0
            handle.seek(max(start, size - limit * 2))
            body = handle.read().decode("utf-8", errors="replace")
    except OSError:
        return ""
    body = re.sub(r"\n?\[HINA_RESULT\][^\n]*\n?", "\n", body).strip()
    return _redact_sensitive(body[-limit:])


def _finish_log(log_path: Path, exit_code: int, started_at: float, note: str = "") -> None:
    if _log_result(log_path):
        return
    try:
        with log_path.open("a", encoding="utf-8") as log_file:
            log_file.write(f"\n{note}\n" if note else "\n")
            log_file.write(f"[HINA_RESULT] exit_code={exit_code} duration_ms={round((time.time() - started_at) * 1000)}\n")
    except OSError:
        pass


def _read_process(path: Path) -> dict | None:
    try:
        entry = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(entry, dict) or not _PROCESS_LOG_RE.match(str(entry.get("log", ""))) or entry.get("backend") not in {"docker", "host"}:
        return None
    return entry


def _docker_pgid(root: Path, entry: dict, wait: bool = False) -> int:
    """The container-side process group; it lives in .runtime/ until the launch records it, so it only ever targets the container."""
    if int(entry.get("pgid") or 0) > 1:
        return int(entry["pgid"])
    marker = root / ".runtime" / f"{entry['log']}.pgid"
    for _ in range(20 if wait else 1):
        try:
            value = marker.read_text(encoding="utf-8").strip()
            if value.isdigit():
                return int(value)
        except OSError:
            pass
        if wait:
            time.sleep(0.1)
    return 0


def _process_alive(entry: dict, root: Path) -> bool:
    if entry["backend"] == "host":
        pid = int(entry.get("pid") or 0)
        return pid > 1 and bool(entry.get("starttime")) and _host_start_time(pid) == entry["starttime"]
    docker = shutil.which("docker")
    pgid = _docker_pgid(root, entry)
    if pgid <= 1:
        # Still launching: the container has not reported its process group yet.
        return time.time() - float(entry.get("startedEpoch") or 0) < 20
    if not docker:
        return False
    try:
        return _docker_command(docker, "exec", str(entry.get("container", "")), "/bin/bash", "-c", f"kill -0 -- -{pgid}", timeout=5).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def _signal_process(entry: dict, sig: signal.Signals, root: Path) -> None:
    if entry["backend"] == "host":
        pid = int(entry.get("pid") or 0)
        if pid > 1 and _host_start_time(pid) == entry.get("starttime"):
            try:
                os.killpg(pid, sig)
            except (ProcessLookupError, PermissionError):
                pass
        return
    docker = shutil.which("docker")
    pgid = _docker_pgid(root, entry, wait=True)
    if docker and pgid > 1:
        try:
            _docker_command(docker, "exec", str(entry.get("container", "")), "/bin/bash", "-c", f"kill -{int(sig)} -- -{pgid}", timeout=5)
        except (OSError, subprocess.SubprocessError):
            pass


def _host_server_urls(text: str) -> list[dict[str, int | str]]:
    """Only ports the program printed: other services on this computer must not be reported as its server."""
    import socket as socket_module
    urls: list[dict[str, int | str]] = []
    for port in sorted({int(match.group(1)) for match in re.finditer(r"https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::\]|[\d.]+):(\d{2,5})", text)}):
        if not 1 <= port <= 65535:
            continue
        try:
            with socket_module.create_connection(("127.0.0.1", port), timeout=0.5):
                urls.append({"container_port": port, "host_port": port, "url": f"http://127.0.0.1:{port}"})
        except OSError:
            continue
    return urls


def _docker_server_urls(docker: str, container_name: str, text: str) -> tuple[list[dict[str, int | str]], list[int]]:
    reported = {int(match.group(1)) for match in re.finditer(r"https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0|[\d.]+):(\d{1,5})", text) if 1 <= int(match.group(1)) <= 65535}
    candidates = sorted(set(_WORKSPACE_SERVER_PORTS) | reported)
    probe = "for p in " + " ".join(str(port) for port in candidates) + "; do (echo >/dev/tcp/127.0.0.1/$p) >/dev/null 2>&1 && echo $p; done; true"
    try:
        checked = _docker_command(docker, "exec", container_name, "/bin/bash", "-c", probe, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return [], []
    open_ports = [int(line) for line in checked.stdout.splitlines() if line.strip().isdigit()]
    urls: list[dict[str, int | str]] = []
    for container_port in open_ports:
        host_port = _published_host_port(docker, container_name, container_port)
        if host_port:
            urls.append({"container_port": container_port, "host_port": host_port, "url": f"http://127.0.0.1:{host_port}"})
    return urls, open_ports


def _launch_background(
    *, root: Path, log_path: Path, log_name: str, header: str, command_args: list[str], env: dict[str, str],
    use_docker: bool, docker: str | None, container_name: str, safe_command: str, cwd: str, gui: bool, server: bool, show_card: bool,
) -> dict:
    started_at = time.time()
    log_path.write_text(header + "\n", encoding="utf-8")
    entry: dict = {"log": log_name, "command": safe_command[:400], "cwd": cwd, "gui": gui, "server": server,
                   "startedAt": _now_iso(), "startedEpoch": started_at, "backend": "docker" if use_docker else "host"}
    registry = _process_dir(root) / f"{log_name}.json"
    try:
        if use_docker and docker:
            entry["container"] = container_name
            # Recorded before launch so a cancelled request can still find and stop the program.
            registry.write_text(json.dumps(entry), encoding="utf-8")
            launched = subprocess.run(command_args, cwd=str(root), env=env, capture_output=True, text=True, timeout=20)
            if launched.returncode != 0:
                registry.unlink(missing_ok=True)
                _finish_log(log_path, 127, started_at, _redact_sensitive((launched.stderr or launched.stdout).strip()[-2000:]))
                return {"ok": False, "error": "The workspace could not start the background command.", "log_path": f"logs/{log_name}"}
            pgid = _docker_pgid(root, entry, wait=True)
            entry["pgid"] = pgid
            root.joinpath(".runtime", f"{log_name}.pgid").unlink(missing_ok=True)
        else:
            with log_path.open("a", encoding="utf-8") as host_output:
                process = subprocess.Popen(command_args, cwd=str(root), env=env, stdin=subprocess.DEVNULL, stdout=host_output, stderr=host_output,
                                           start_new_session=True, preexec_fn=_limit_child_resources)
            entry.update({"pid": process.pid, "starttime": _host_start_time(process.pid)})
    except (OSError, subprocess.SubprocessError) as exc:
        registry.unlink(missing_ok=True)
        _finish_log(log_path, 127, started_at, f"Could not run the workspace command: {exc}")
        return {"ok": False, "error": f"Could not run the workspace command: {exc}", "log_path": f"logs/{log_name}"}
    registry.write_text(json.dumps(entry), encoding="utf-8")

    progress("Running in the background" + (" · the window opens on your desktop" if gui else "") + " · output streams to the Terminal tab")
    servers: list[dict[str, int | str]] = []
    open_ports: list[int] = []
    deadline = time.time() + (15 if server else 4)
    while time.time() < deadline:
        if _log_result(log_path):
            break
        if server:
            output_so_far = _log_body(log_path, 20000)
            if use_docker and docker:
                servers, open_ports = _docker_server_urls(docker, container_name, output_so_far)
            else:
                servers = _host_server_urls(output_so_far)
            if servers or open_ports:
                break
        time.sleep(0.5)
    result = _log_result(log_path)
    output = _log_body(log_path)
    if result:
        registry.unlink(missing_ok=True)
        exit_code, duration_ms = result
        if show_card:
            terminal_card(safe_command[:400], exit_code, duration_ms, output, log_path=f"logs/{log_name}")
        return {"ok": exit_code == 0, "background": True, "running": False, "exit_code": exit_code, "duration_ms": duration_ms,
                "command": safe_command[:400], "output": output, "log_path": f"logs/{log_name}", "gui": gui,
                "sandbox": "docker" if use_docker else "bubblewrap", "servers": []}
    if not _process_alive(entry, root):
        registry.unlink(missing_ok=True)
        _finish_log(log_path, -1, started_at, "The process ended without reporting an exit code.")
        return {"ok": False, "background": True, "running": False, "exit_code": -1, "command": safe_command[:400], "output": output, "log_path": f"logs/{log_name}"}
    message = f"Still running in the background (log logs/{log_name}). The user sees its live output in the Terminal tab and can stop it there; call stop_process(\"{log_name}\") to stop it, list_processes() to see what is running."
    if gui:
        message += " Its window was opened on the user's desktop."
    if servers:
        message += " Server available from your browser: " + ", ".join(str(item["url"]) for item in servers)
    elif server:
        message += (f" It listens on port(s) {', '.join(map(str, open_ports))}, but no host port mapping was found." if open_ports else " No listening port was verified yet; check the log before reporting a URL.") + " Do not guess localhost ports."
    if servers:
        entry["urls"] = [item["url"] for item in servers]
        registry.write_text(json.dumps(entry), encoding="utf-8")
    return {"ok": True, "background": True, "running": True, "command": safe_command[:400], "output": output, "message": message,
            "log_path": f"logs/{log_name}", "gui": gui, "sandbox": "docker" if use_docker else "bubblewrap", "servers": servers}


def list_processes() -> dict:
    """List this chat's background processes (servers, games, GUI programs) that are still running."""
    root = _workspace_root()
    running = []
    for path in sorted(_process_dir(root).glob("cmd_*.log.json")):
        entry = _read_process(path)
        if not entry:
            path.unlink(missing_ok=True)
            continue
        log_path = root / "logs" / entry["log"]
        if _log_result(log_path):
            path.unlink(missing_ok=True)
            continue
        if not _process_alive(entry, root):
            _finish_log(log_path, -1, float(entry.get("startedEpoch") or time.time()), "The process ended without reporting an exit code.")
            path.unlink(missing_ok=True)
            continue
        running.append({key: entry.get(key) for key in ("log", "command", "cwd", "gui", "server", "startedAt", "urls", "backend") if entry.get(key) is not None})
    return {"ok": True, "processes": running}


def stop_process(log_name: str) -> dict:
    """Stop a background process started by run_shell, identified by its log file name (cmd_….log)."""
    name = Path(str(log_name or "")).name
    if not _PROCESS_LOG_RE.match(name):
        return {"ok": False, "error": "Pass the log name of a background run, like cmd_1700000000000123456.log."}
    root = _workspace_root()
    registry = _process_dir(root) / f"{name}.json"
    entry = _read_process(registry) if registry.exists() else None
    if not entry:
        return {"ok": False, "error": "No running background process uses that log."}
    log_path = root / "logs" / name
    if _process_alive(entry, root):
        _signal_process(entry, signal.SIGTERM, root)
        for _ in range(30):
            if not _process_alive(entry, root):
                break
            time.sleep(0.1)
        if _process_alive(entry, root):
            _signal_process(entry, signal.SIGKILL, root)
    _finish_log(log_path, 143, float(entry.get("startedEpoch") or time.time()), "^C stopped")
    registry.unlink(missing_ok=True)
    return {"ok": True, "stopped": name, "command": entry.get("command", "")}


def run_shell(
    command: str,
    timeout_seconds: int = 180,
    max_output_chars: int = 4000,
    show_card: bool = True,
    background: bool = False,
    gui: bool = False,
) -> dict:
    """Execute a Linux shell command in this chat's isolated persistent workspace.

    Batch related inspection, setup, and verification into one call where practical;
    do not probe optional package managers with separate help/version calls. Commands
    that fetch code or dependencies use the workspace network permission policy.

    Ideal for:
    - Surgical edits: `sed -i 's/old/new/g' app.py` or `cat << 'EOF' > src/main.py ... EOF`
    - Targeted inspection: `sed -n '1,60p' app.py`, `grep -rn "def " src/`, `wc -l *.py`
    - Running & debugging Python: `python3 main.py` or `pytest -q`
    Full redacted output is saved under logs/ while the model receives a compact preview.

    background=True starts long-running programs (servers, games, watchers) and returns after
    a few seconds of output; dev-server commands start in the background automatically.
    gui=True opens a desktop program's window on the user's screen (implies background);
    it runs only after the desktop owner approves it.
    """
    if not command or not command.strip():
        return {"error": "command cannot be empty."}
    gui_allowed = os.environ.get("HINA_SHELL_GUI", "").strip() == "1"
    if gui and not gui_allowed:
        return {"ok": False, "error": "Desktop (GUI) runs need approval from the owner of this computer; the command was not run."}
    gui = gui_allowed
    background = bool(background) or gui or os.environ.get("HINA_SHELL_BACKGROUND", "").strip() == "1"

    root = _workspace_root()
    _sync_uploads(root)
    project_root = root / "project"
    terminal_log_name, actor, shell_cwd, cwd_error = _terminal_request(project_root)
    if cwd_error:
        return {"ok": False, "error": cwd_error}
    container_workdir = "/workspace/project" + (f"/{shell_cwd}" if shell_cwd else "")
    before = _project_snapshot(project_root)

    sandbox = shutil.which("bwrap")

    timeout_seconds = max(1, min(300, int(timeout_seconds)))
    max_output_chars = max(500, min(12000, int(max_output_chars)))

    short_label = _redact_sensitive(command.strip().splitlines()[0][:60])
    progress(f"Terminal: {short_label}")

    network_policy = os.environ.get("HINA_SANDBOX_NETWORK_POLICY", "allow").strip().lower()
    if network_policy not in {"off", "ask", "allow"}:
        network_policy = "off"
    if _NETWORK_COMMAND.search(command) and network_policy in {"off", "ask"}:
        message = "Network access is turned off for this workspace." if network_policy == "off" else "This command needs network access. Approve it in the permission prompt, or change the workspace network policy in Settings."
        return {"ok": False, "error": message, "network_required": True, "network_policy": network_policy}
    host_paths: list[str] = []
    raw_host_paths = os.environ.get("HINA_HOST_READONLY_PATHS_JSON", "")
    if raw_host_paths:
        try:
            parsed_paths = json.loads(raw_host_paths)
            if isinstance(parsed_paths, list):
                host_paths = [str(item) for item in parsed_paths[:10] if isinstance(item, str)]
        except json.JSONDecodeError:
            host_paths = []
    docker = shutil.which("docker")
    # Desktop programs need the host display, so they always use the local sandbox.
    use_docker = bool(docker and not host_paths and not gui and _docker_workspace_available())
    if use_docker:
        image_ready, image_error = _ensure_docker_workspace_image(docker, network_policy == "allow")
        if not image_ready:
            use_docker = False
            if image_error:
                progress("Docker workspace could not start; using the local isolated shell")
    container_name = ""
    if use_docker:
        container_ready, container_name, container_error = _ensure_docker_workspace_container(docker, root, network_policy)
        if not container_ready:
            use_docker = False
            progress(f"Persistent Docker workspace unavailable; using the local isolated shell · {container_error[:240]}")
    if not use_docker and not sandbox:
        return {"error": "No isolated workspace runtime is available. Install Docker or Bubblewrap (bwrap); the command was not run."}

    requested_command = command
    server_start_requested = bool(_SERVER_COMMAND.search(requested_command))
    background = background or server_start_requested
    runtime_dir = root / ".runtime"
    runtime_dir.mkdir(mode=0o700, exist_ok=True)
    log_name = terminal_log_name or f"cmd_{time.time_ns()}.log"
    # System checks (Problems tab, git status) stay out of the shared terminal history.
    log_dir_name = ".runtime" if actor == "system" else "logs"
    log_path = root / log_dir_name / log_name
    if background:
        progress("Starting in the background" + (" with desktop access" if gui else ""))
        command = _background_wrapper(
            f"/workspace/{log_dir_name}/{log_name}",
            re.sub(r"(?<![&>])&\s*$", "", requested_command.strip()).rstrip(),
            f"/workspace/.runtime/{log_name}.pgid" if use_docker else "",
        )

    command_args: list[str]
    remote_pid_marker: Path | None = None
    if use_docker:
        command_args = [
            docker, "exec", *(["--detach"] if background else []), "--workdir", container_workdir,
            "--env", "HOME=/workspace", "--env", "TMPDIR=/tmp",
            "--env", "PYTHONPATH=/workspace/.pylib", "--env", "PYTHONUNBUFFERED=1",
        ]
        if network_policy == "allow":
            for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE"):
                value = os.environ.get(key)
                if value:
                    command_args.extend(["--env", f"{key}={value}"])
        if background:
            command_args.extend([container_name, "setsid", "/bin/bash", "--noprofile", "--norc", "-c", command])
        else:
            remote_pid_marker = runtime_dir / f"{log_name}.pid"
            container_marker = f"/workspace/.runtime/{log_name}.pid"
            wrapped_command = f"echo $$ > {shlex.quote(container_marker)}; exec /bin/bash --noprofile --norc -c {shlex.quote(command)}"
            command_args.extend([container_name, "/bin/bash", "-lc", wrapped_command])
        progress("Running the command in this chat's Docker workspace")
    else:
        command_args = [
            sandbox,
            "--die-with-parent",
            "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts",
            "--ro-bind", "/usr", "/usr",
        ]
        if network_policy in {"off", "ask"}:
            command_args.insert(3, "--unshare-net")
        if host_paths:
            command_args.extend(["--dir", "/host"])
            for index, configured in enumerate(host_paths):
                candidate = Path(configured).expanduser().resolve()
                if candidate.is_dir() and candidate != Path("/"):
                    command_args.extend(["--ro-bind", str(candidate), f"/host/path-{index + 1}"])
        for system_path in ("/bin", "/sbin", "/lib", "/lib64", "/etc"):
            if Path(system_path).exists():
                command_args.extend(["--ro-bind", system_path, system_path])
        # Mount the resolved DNS file when /etc/resolv.conf points into /run.
        try:
            resolver_config = Path("/etc/resolv.conf").resolve(strict=True)
            run_dir = Path("/run")
            if network_policy == "allow" and resolver_config.is_file() and resolver_config.is_relative_to(run_dir):
                for directory in reversed(resolver_config.parents):
                    if directory == Path("/"):
                        continue
                    if directory == run_dir or directory.is_relative_to(run_dir):
                        command_args.extend(["--dir", str(directory)])
                command_args.extend(["--ro-bind", str(resolver_config), str(resolver_config)])
        except OSError:
            pass
        project_venv = Path.cwd().resolve() / ".venv"
        venv_path_prefix = "/opt/hina-venv/bin:" if project_venv.is_dir() else ""
        command_args.extend(["--tmpfs", "/opt"])
        if project_venv.is_dir():
            command_args.extend(["--ro-bind", str(project_venv), "/opt/hina-venv"])
        pylib_dir = root / ".pylib"
        pylib_dir.mkdir(parents=True, exist_ok=True)
        command_args.extend([
            "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
            "--dir", "/workspace", "--bind", str(root), "/workspace",
            "--ro-bind", str(root / "input_copies"), "/workspace/input_copies",
            "--ro-bind", str(root / "uploads"), "/workspace/uploads",
            "--ro-bind", str(root / "meta"), "/workspace/meta",
            "--ro-bind", str(root / _MANIFEST_NAME), f"/workspace/{_MANIFEST_NAME}",
            "--chdir", container_workdir, "--clearenv",
            "--setenv", "PATH", f"{venv_path_prefix}/usr/local/bin:/usr/bin:/bin",
            "--setenv", "HOME", "/workspace", "--setenv", "TMPDIR", "/tmp",
            "--setenv", "UV_CACHE_DIR", "/tmp/uv-cache",
            "--setenv", "PYTHONPATH", "/workspace/.pylib", "--setenv", "PYTHONUNBUFFERED", "1",
        ])
        if network_policy == "allow":
            for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE"):
                value = os.environ.get(key)
                if value:
                    command_args.extend(["--setenv", key, value])
        if gui:
            command_args.extend(_gui_bwrap_args())
        if background:
            command_args.remove("--die-with-parent")
        command_args.extend(["--", "/bin/bash", "--noprofile", "--norc", "-c", command])
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LANG": os.environ.get("LANG", "C.UTF-8")}
    if not use_docker:
        # systemd-run needs the session bus to reach the user manager; bwrap --clearenv keeps both out of the sandbox.
        for key in ("XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"):
            if os.environ.get(key):
                env[key] = os.environ[key]
        command_args = [*_cgroup_limit_prefix(env), *command_args]

    start = time.perf_counter()
    safe_command = _redact_sensitive(requested_command)
    header = f"$ {safe_command[:400]}\nexit_code=running\nduration_ms=0\n"
    if actor:
        header += f"actor={actor}\n"
    if shell_cwd:
        header += f"cwd={shell_cwd}\n"
    if background:
        header += "background=1\n" + ("gui=1\n" if gui else "")
        return _launch_background(
            root=root, log_path=log_path, log_name=log_name, header=header, command_args=command_args, env=env,
            use_docker=use_docker, docker=docker, container_name=container_name, safe_command=safe_command,
            cwd=shell_cwd, gui=gui, server=server_start_requested, show_card=show_card,
        )
    captured: list[str] = []
    output_state = {"chars": 0, "lines": 0, "log_chars": 0, "log_truncated": False}
    max_capture_chars = 1_000_000
    max_log_chars = 4_000_000
    timed_out = False
    process: subprocess.Popen[str] | None = None
    signal_handler = signal.getsignal(signal.SIGTERM)

    def stop_remote_command() -> None:
        if not use_docker or not docker or not container_name or not remote_pid_marker:
            return
        try:
            pid = remote_pid_marker.read_text(encoding="utf-8").strip()
            if pid.isdigit():
                subprocess.run([docker, "exec", container_name, "/bin/kill", "-TERM", pid], capture_output=True, text=True, timeout=3)
        except (OSError, subprocess.SubprocessError):
            pass

    def handle_cancel(signum, _frame):
        stop_remote_command()
        if process and process.poll() is None:
            process.terminate()
        raise SystemExit(128 + signum)

    try:
        log_path.write_text(header + "\n", encoding="utf-8")
        process = subprocess.Popen(command_args, cwd=str(root), env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
                                   preexec_fn=None if use_docker else _limit_child_resources)
        signal.signal(signal.SIGTERM, handle_cancel)

        def capture_output() -> None:
            assert process and process.stdout
            with log_path.open("a", encoding="utf-8", errors="replace") as log_file:
                for line in process.stdout:
                    safe_line = _redact_sensitive(line)
                    output_state["lines"] += 1
                    if output_state["chars"] < max_capture_chars:
                        remaining = max_capture_chars - output_state["chars"]
                        captured.append(safe_line[:remaining])
                        output_state["chars"] += min(len(safe_line), remaining)
                    if output_state["log_chars"] < max_log_chars:
                        remaining = max_log_chars - output_state["log_chars"]
                        logged = safe_line[:remaining]
                        log_file.write(logged)
                        log_file.flush()
                        output_state["log_chars"] += len(logged)
                    elif not output_state["log_truncated"]:
                        log_file.write("\n… terminal output exceeded the 4 MB per-command log limit …\n")
                        log_file.flush()
                        output_state["log_truncated"] = True

        reader = threading.Thread(target=capture_output, daemon=True)
        reader.start()
        next_update = 12
        while process.poll() is None:
            elapsed = time.perf_counter() - start
            remaining = timeout_seconds - elapsed
            if remaining <= 0:
                timed_out = True
                stop_remote_command()
                process.terminate()
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    process.kill()
                break
            try:
                process.wait(timeout=min(2, remaining))
            except subprocess.TimeoutExpired:
                pass
            elapsed = time.perf_counter() - start
            if elapsed >= next_update and process.poll() is None:
                progress(f"Still running · {int(elapsed)}s · {output_state['lines']} log lines captured")
                next_update = int(elapsed) + 12
        reader.join(timeout=5)
        exit_code = -1 if timed_out else int(process.returncode or 0)
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        if timed_out:
            captured.append(f"\nTimeoutExpired: Command exceeded {timeout_seconds}s.")
        combined = "".join(captured)
        if output_state["chars"] >= max_capture_chars:
            combined += "\n… terminal output shortened; full command log is available …"
        with log_path.open("a", encoding="utf-8") as log_file:
            log_file.write(f"\n[HINA_RESULT] exit_code={exit_code} duration_ms={duration_ms}\n")
    except (OSError, subprocess.SubprocessError) as exc:
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        exit_code = 127
        combined = f"Could not run the workspace command: {exc}"
        output_state["lines"] = 1
        with log_path.open("a", encoding="utf-8") as log_file:
            log_file.write(f"{combined}\n[HINA_RESULT] exit_code={exit_code} duration_ms={duration_ms}\n")
    finally:
        signal.signal(signal.SIGTERM, signal_handler)
        if remote_pid_marker:
            remote_pid_marker.unlink(missing_ok=True)
    stdout_raw = combined
    stderr_raw = ""

    combined = _redact_sensitive(combined)
    if re.search(r"\b(?:EAI_AGAIN|ENOTFOUND|Temporary failure in name resolution|getaddrinfo)\b", combined, re.IGNORECASE):
        if network_policy == "allow":
            diagnostic = "Workspace network diagnostic: network access was allowed, but DNS resolution failed. Check the host connection, DNS, or proxy settings before retrying."
        else:
            diagnostic = f"Workspace network diagnostic: DNS resolution failed while the network policy is {network_policy}. If this operation needs network access, approve its network request or change the workspace network policy in Settings."
        combined += f"\n\n{diagnostic}"
        with log_path.open("a", encoding="utf-8") as log_file:
            log_file.write(f"\n{diagnostic}\n")
    stderr_preview = _redact_sensitive(stderr_raw)
    if len(stderr_preview) > 4000:
        stderr_preview = stderr_preview[:2000] + "\n... stderr truncated ...\n" + stderr_preview[-1900:]
    stdout_safe = _redact_sensitive(stdout_raw)
    stdout_lines = stdout_safe.splitlines()
    stdout_preview = "\n".join(stdout_lines[:40] + ([f"... [{len(stdout_lines) - 80} lines omitted] ..."] + stdout_lines[-40:] if len(stdout_lines) > 80 else []))
    if len(stdout_preview) > max_output_chars:
        half = max_output_chars // 2
        stdout_preview = stdout_preview[:half] + "\n... stdout preview truncated ...\n" + stdout_preview[-half:]
    total_lines = max(output_state["lines"], len(combined.splitlines()))
    if total_lines > 80:
        lines = combined.splitlines()
        combined_trimmed = "\n".join(lines[:40] + [f"... [{total_lines - 80} lines omitted; full output is in logs] ..."] + lines[-40:])
        truncated = True
    elif len(combined) > max_output_chars:
        half = max_output_chars // 2
        omitted = len(combined) - max_output_chars
        combined_trimmed = combined[:half] + f"\n\n... [{omitted} chars omitted; full output is in logs] ...\n\n" + combined[-half:]
        truncated = True
    else:
        combined_trimmed = combined
        truncated = False
    truncated = truncated or output_state["log_truncated"] or output_state["chars"] >= max_capture_chars
    after = _project_snapshot(project_root)
    changed_files = sorted(path for path in set(before) | set(after) if before.get(path) != after.get(path))
    changed_file_count = len(changed_files)
    changed_files = changed_files[:100]
    repaired = _ensure_skeleton(root)
    if repaired:
        progress("Workspace recovery rebuilt missing folders and restored available input copies: " + ", ".join(repaired[:8]))
        after = _project_snapshot(project_root)
        changed_files = sorted(path for path in set(before) | set(after) if before.get(path) != after.get(path))
        changed_file_count = len(changed_files)
        changed_files = changed_files[:100]
    _refresh_manifest(root)

    if show_card:
        terminal_card(safe_command[:400], exit_code, duration_ms, stdout_preview, stderr_preview=stderr_preview, truncated=truncated, total_lines=total_lines, log_path=f"logs/{log_name}", changed_files=changed_files)

    return {
        "ok": exit_code == 0,
        "exit_code": exit_code,
        "duration_ms": duration_ms,
        "truncated": truncated,
        "total_lines": total_lines,
        "command": safe_command[:400],
        "stdout_preview": stdout_preview,
        "stderr_preview": stderr_preview,
        "log_path": f"logs/{log_name}",
        "changed_files": changed_files,
        "changed_file_count": changed_file_count,
        "changed_files_truncated": changed_file_count > len(changed_files),
        "output": combined_trimmed,
        "sandbox": "docker" if use_docker else "bubblewrap",
        "workspace": "/workspace",
    }


# ---------------------------------------------------------------------------
# 3. Token-Efficient Code Slicer & Pattern Search (Never Reads Full 10k Files)
# ---------------------------------------------------------------------------

def inspect_code_slice(
    rel_path: str,
    start_line: int = 1,
    end_line: int = 80,
    grep_pattern: str = "",
    context_lines: int = 3,
) -> dict:
    """Read only a specific line range OR grep matches with surrounding context from a file."""
    target = _resolve_in_workspace(rel_path)
    if not target.is_file():
        return {"error": f"File not found: {rel_path}"}

    progress(f"Inspecting slice of {rel_path}...")
    with open(target, "r", encoding="utf-8", errors="replace") as f:
        lines = f.readlines()

    total_lines = len(lines)

    # Mode A: Pattern search with context window
    if grep_pattern.strip():
        regex = re.compile(grep_pattern)
        matched_indices: set[int] = set()
        for idx, line in enumerate(lines):
            if regex.search(line):
                for c in range(max(0, idx - context_lines), min(total_lines, idx + context_lines + 1)):
                    matched_indices.add(c)

        if not matched_indices:
            return {"path": rel_path, "total_lines": total_lines, "matches": 0, "snippet": "(No matches)"}

        snippet_lines = []
        prev = -2
        for idx in sorted(matched_indices)[:160]:
            if idx > prev + 1 and snippet_lines:
                snippet_lines.append("   ...")
            snippet_lines.append(f"{idx + 1:4d} | {lines[idx].rstrip()}")
            prev = idx

        return {
            "path": rel_path,
            "total_lines": total_lines,
            "mode": "grep",
            "pattern": grep_pattern,
            "snippet": "\n".join(snippet_lines),
        }

    # Mode B: Exact line-range slice (capped at 200 lines max per call)
    s = max(1, int(start_line))
    e = min(total_lines, max(s, int(end_line)), s + 199)
    numbered = [f"{i:4d} | {lines[i - 1].rstrip()}" for i in range(s, e + 1)]

    return {
        "path": rel_path,
        "total_lines": total_lines,
        "shown_range": f"{s}-{e}",
        "snippet": "\n".join(numbered),
    }


# ---------------------------------------------------------------------------
# 4. Pinpoint HTML Preview & ZIP Packaging / Download
# ---------------------------------------------------------------------------

def preview_workspace_html(rel_path: str, height: int = 480) -> dict:
    """Load a workspace HTML file into Dione's live sandboxed preview card."""
    target = _resolve_in_workspace(rel_path)
    if not target.is_file():
        return {"error": f"HTML file not found: {rel_path}"}

    content = target.read_text(encoding="utf-8", errors="replace")
    if len(content) > 50_000:
        return {"error": f"{rel_path} is {len(content)} chars (50,000 char preview limit)."}

    progress(f"Loading live preview for {rel_path}...")
    html(content, title=f"Live Preview: {rel_path}", height=height)
    return {"status": "rendered", "path": rel_path}


def package_and_download(zip_name: str = "workspace_bundle.zip", subfolder: str = "") -> dict:
    """Zip the workspace (or subfolder) and emit a downloadable chat card."""
    root = _workspace_root()
    source = _resolve_in_workspace(subfolder) if subfolder.strip() else root
    if not source.is_dir():
        return {"error": f"Folder not found: {subfolder}"}

    safe_zip = re.sub(r"[^\w.\-]+", "_", Path(zip_name).name.strip()) or "workspace_bundle.zip"
    if not safe_zip.lower().endswith(".zip"):
        safe_zip += ".zip"

    dest_zip = root / safe_zip
    progress(f"Creating {safe_zip}...")
    count = 0
    with zipfile.ZipFile(dest_zip, "w", zipfile.ZIP_DEFLATED) as zf:
        for item in sorted(source.rglob("*")):
            if item.resolve() == dest_zip.resolve():
                continue
            rel = item.relative_to(source).as_posix()
            if item.is_dir():
                zf.writestr(rel.rstrip("/") + "/", "")
            else:
                zf.write(item, arcname=rel)
                count += 1

    download(safe_zip, title=safe_zip, description=f"Archive with {count} file(s)")
    return {"status": "ready", "zip_filename": safe_zip, "file_count": count}


def open_workspace_panel() -> dict:
    """Render an interactive JSX control card in chat."""
    tree = {
        "type": "Card",
        "props": {"title": "Dione Linux Workspace"},
        "children": [
            {
                "type": "Input",
                "props": {
                    "name": "command",
                    "label": "Shell Command (runs in workspace)",
                    "placeholder": "e.g., python3 main.py or ls -la",
                },
            },
            {
                "type": "Button",
                "props": {"label": "Run in Workspace", "variant": "primary", "submit": True},
            },
        ],
    }
    return jsx(tree, title="Workspace Terminal")
