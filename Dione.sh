#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$ROOT_DIR/Dione.sh"
RUN_DIR="$ROOT_DIR/.dione-run"
SERVICE_NAME="Dione.service"
SCHEMA="$ROOT_DIR/prisma/schema.prisma"
DB_FILE="$ROOT_DIR/data/app.db"
DEFAULT_DATABASE_URL="file:../data/app.db"
PRISMA="$ROOT_DIR/node_modules/.bin/prisma"
MIN_NODE_MAJOR=22
MIN_NPM_MAJOR=10
MIN_PYTHON="3.8"
SETUP_LOG="$RUN_DIR/setup.log"
export PRISMA_HIDE_UPDATE_MESSAGE=1
cd "$ROOT_DIR"

if (($# == 0)) || [[ "$1" == --* && "$1" != --help ]]; then
  MODE="dev"
else
  MODE="$1"; shift
fi

if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
  C_RESET=$'\033[0m'; C_BOLD=$'\033[1m'; C_CYAN=$'\033[36m'
  C_GREEN=$'\033[32m'; C_YELLOW=$'\033[33m'; C_RED=$'\033[31m'
else
  C_RESET=""; C_BOLD=""; C_CYAN=""; C_GREEN=""; C_YELLOW=""; C_RED=""
fi

ok()   { printf '%s✓%s %s\n' "$C_GREEN" "$C_RESET" "$*"; }
info() { printf '· %s\n' "$*"; }
warn() { printf '%s!%s %s\n' "$C_YELLOW" "$C_RESET" "$*" >&2; }
die()  { printf '%s✗ ERROR:%s %s\n' "$C_RED$C_BOLD" "$C_RESET" "$*" >&2; exit 1; }
step() { printf '\n%s==>%s %s%s%s\n' "$C_CYAN$C_BOLD" "$C_RESET" "$C_BOLD" "$*" "$C_RESET"; }

usage() {
  cat <<'USAGE'
Dione.sh — set up, run and manage Dione

Usage:
  ./Dione.sh [command] [options]

With no command, Dione.sh runs `dev`. Before dev, prod, serve and build it
prepares everything automatically and skips steps that are already done:
  1. checks Node.js (22+), npm (10+) and Python 3
  2. creates data/ and .env (from .env.example), filling in DATABASE_URL and a
     random AUTH_SECRET only when they are missing or empty
  3. installs npm packages when node_modules is missing or package.json,
     package-lock.json or the Node.js version changed
  4. creates .venv and installs requirements.txt for Python skills
  5. generates the Prisma client and applies prisma/migrations to data/app.db
     (seeding a brand-new database if a Prisma seed script is configured)

App commands:
  dev [--host HOST] [--port PORT] [--tunnel]
      Set up, then run the development server. Defaults to http://127.0.0.1:3000.
  prod [--host HOST] [--port PORT] [--tunnel] [--no-build]
      Set up, then run the production server; builds first when no build exists.
  build
      Set up, then create a production build.
  setup
      Only run the setup steps above.
  status
      Show local service status and the last managed tunnel URL, if any.
  logs [--follow]
      Show the latest Dione app log (used by service mode).

System service commands (Linux with systemd):
  service install [--scope user|system] [--user USER] [--port PORT] [--tunnel]
  service uninstall [--scope user|system]
  service start|stop|restart|status|logs [--scope user|system]

Options:
  --scope user     Install for the current login (default; no sudo required).
  --scope system   Install at boot for a Linux account; run install/uninstall with sudo.
  --user USER      Account for a system service (defaults to SUDO_USER/current user).
  --host HOST      Bind address. Use 0.0.0.0 only when LAN access is intended.
  --port PORT      Listening port. Defaults to 3000; dev picks a nearby free port.
  --tunnel         Also start a public Cloudflare Quick Tunnel (requires cloudflared).
  --no-build       For prod, fail if a production build does not already exist.
  -h, --help       Show this help.

Environment:
  DIONE_SKIP_SETUP=1    Skip installing packages and preparing the database.
  DIONE_SKIP_PYTHON=1   Skip the .venv / requirements.txt step.
  NO_COLOR=1            Disable colored output.

Examples:
  ./Dione.sh
  ./Dione.sh dev --port 3010
  ./Dione.sh prod
  ./Dione.sh prod --tunnel
  ./Dione.sh build
  ./Dione.sh setup
  ./Dione.sh service install
  ./Dione.sh service install --scope system --user dione
  ./Dione.sh service status
  ./Dione.sh service logs --scope system

Stop a foreground app with Ctrl+C. The tunnel is off unless --tunnel is given.
USAGE
}

require_systemd() {
  command -v systemctl >/dev/null 2>&1 || die "systemctl is required for service commands."
}

# Prints a sha256 over each argument and, when the argument is a file, its contents.
fingerprint() {
  node -e '
    const fs = require("fs"), hash = require("crypto").createHash("sha256");
    for (const arg of process.argv.slice(1)) {
      hash.update(arg + "\0");
      if (fs.existsSync(arg) && fs.statSync(arg).isFile()) hash.update(fs.readFileSync(arg));
      hash.update("\0");
    }
    console.log(hash.digest("hex"));
  ' -- "$@"
}

stamp_matches() { [[ -f "$1" && "$(<"$1")" == "$2" ]]; }

# Runs a command with its output appended to .dione-run/setup.log and kept in
# QUIET_OUTPUT; prints the tail of the output only when the command fails.
quietly() {
  local status=0
  QUIET_OUTPUT="$("$@" 2>&1)" || status=$?
  printf '\n$ %s\n%s\n' "$*" "$QUIET_OUTPUT" >> "$SETUP_LOG"
  if ((status)); then tail -n 30 <<<"$QUIET_OUTPUT" >&2; fi
  return "$status"
}

check_prerequisites() {
  step "Checking prerequisites"
  local node_version npm_version python_version
  command -v node >/dev/null 2>&1 \
    || die "Node.js $MIN_NODE_MAJOR or newer is required but 'node' was not found. Install it from https://nodejs.org or your package manager (Arch Linux: sudo pacman -S nodejs npm)."
  node_version="$(node -p 'process.versions.node')" || die "'node' is installed but could not run."
  ((${node_version%%.*} >= MIN_NODE_MAJOR)) \
    || die "Node.js $MIN_NODE_MAJOR or newer is required (found $node_version); better-sqlite3 and Next.js need it. Upgrade Node.js and rerun ./Dione.sh."
  command -v npm >/dev/null 2>&1 \
    || die "npm $MIN_NPM_MAJOR or newer is required but 'npm' was not found. It ships with Node.js; on Arch Linux install it with: sudo pacman -S npm."
  npm_version="$(npm --version 2>/dev/null)" || die "'npm' is installed but could not run."
  ((${npm_version%%.*} >= MIN_NPM_MAJOR)) \
    || die "npm $MIN_NPM_MAJOR or newer is required (found $npm_version). Upgrade with: npm install -g npm@latest"
  command -v python3 >/dev/null 2>&1 \
    || die "Python $MIN_PYTHON or newer is required for Dione's launcher and Python skills but 'python3' was not found (Arch Linux: sudo pacman -S python)."
  python3 -c "import sys; sys.exit(sys.version_info < tuple(map(int, '$MIN_PYTHON'.split('.'))))" \
    || die "Python $MIN_PYTHON or newer is required (found $(python3 --version 2>&1))."
  python_version="$(python3 -c 'import platform; print(platform.python_version())')"
  [[ -f "$ROOT_DIR/package.json" ]] || die "Dione.sh must be in the Dione project root (package.json not found)."
  ok "Node.js $node_version, npm $npm_version, Python $python_version"
}

prepare_project_files() {
  step "Preparing data/ and .env"
  [[ -f "$SCHEMA" ]] || die "prisma/schema.prisma is missing. Is this a complete Dione checkout?"
  mkdir -p "$ROOT_DIR/data" "$RUN_DIR"
  local env_file="$ROOT_DIR/.env" changes line
  if [[ ! -f "$env_file" ]]; then
    if [[ -f "$ROOT_DIR/.env.example" ]]; then
      cp "$ROOT_DIR/.env.example" "$env_file"
      info "Created .env from .env.example."
    else
      printf '# Local Dione settings. Never commit this file.\n' > "$env_file"
      info "Created .env."
    fi
    chmod 600 "$env_file"
  fi
  changes="$(python3 - "$env_file" "$DEFAULT_DATABASE_URL" <<'PY'
import pathlib, re, secrets, sys

path = pathlib.Path(sys.argv[1])
default_db = sys.argv[2]
text = path.read_text(encoding="utf-8")

def line(name):
    return re.compile(rf'^(?:export\s+)?{name}=([^\r\n]*)$', re.M)

def value(name):
    match = line(name).search(text)
    return match.group(1).strip().strip('"').strip("'") if match else ""

def put(name, val):
    global text
    if line(name).search(text):
        text = line(name).sub(lambda _: f"{name}={val}", text)
    else:
        text = text.rstrip() + ("\n" if text.strip() else "") + f"{name}={val}\n"
    print(f"set:{name}")

if not value("DATABASE_URL"):
    put("DATABASE_URL", f'"{default_db}"')
elif value("DATABASE_URL") != default_db:
    print(f"custom-db:{value('DATABASE_URL')}")

# lib/auth/jwt.ts signs with JWT_SECRET when set, otherwise AUTH_SECRET.
placeholder = "hina-local-dev-jwt-secret-change-in-env"
def weak(secret):
    return len(secret) < 32 or secret == placeholder

jwt_secret, auth_secret = value("JWT_SECRET"), value("AUTH_SECRET")
if jwt_secret:
    if weak(jwt_secret):
        print("weak-secret:JWT_SECRET")
elif auth_secret and auth_secret != placeholder:
    if weak(auth_secret):
        print("weak-secret:AUTH_SECRET")
else:
    put("AUTH_SECRET", secrets.token_hex(32))

path.write_text(text, encoding="utf-8")
PY
)" || die "Could not update .env."
  while IFS= read -r line; do
    case "$line" in
      set:DATABASE_URL) info "Added DATABASE_URL=\"$DEFAULT_DATABASE_URL\" to .env." ;;
      set:AUTH_SECRET) info "Created a local AUTH_SECRET in .env." ;;
      weak-secret:*) warn "${line#weak-secret:} in .env signs sign-ins but is shorter than 32 characters or the built-in placeholder. Dione.sh leaves it unchanged; replace it with a long random value (for example: openssl rand -hex 32)." ;;
      custom-db:*) warn "DATABASE_URL in .env is '${line#custom-db:}', but prisma/schema.prisma and Dione's chat and vision stores always use data/app.db." ;;
    esac
  done <<<"$changes"
  ok ".env and data/ are ready."
}

deps_fingerprint() {
  fingerprint "$ROOT_DIR/package.json" "$ROOT_DIR/package-lock.json" "node-abi=$(node -p 'process.versions.modules')"
}

install_node_dependencies() {
  step "Installing npm packages"
  local stamp="$ROOT_DIR/node_modules/.dione-deps.sha"
  if [[ -d "$ROOT_DIR/node_modules" ]] && stamp_matches "$stamp" "$(deps_fingerprint)"; then
    ok "npm packages are up to date."
    return
  fi
  if [[ ! -d "$ROOT_DIR/node_modules" ]]; then
    info "node_modules is missing; installing packages."
  else
    info "package.json, package-lock.json or the Node.js version changed; reinstalling packages."
  fi
  if [[ -f "$ROOT_DIR/package-lock.json" ]]; then
    if ! npm ci --no-audit --no-fund; then
      warn "npm ci failed (package-lock.json may be out of sync with package.json); retrying with npm install."
      npm install --no-audit --no-fund || die "npm install failed. Fix the error above, then rerun ./Dione.sh."
    fi
  else
    npm install --no-audit --no-fund || die "npm install failed. Fix the error above, then rerun ./Dione.sh."
  fi
  [[ -x "$PRISMA" ]] || die "Packages installed, but node_modules/.bin/prisma is missing. Delete node_modules and rerun ./Dione.sh."
  deps_fingerprint > "$stamp"
  ok "npm packages installed."
}

setup_python_env() {
  step "Preparing Python packages for skills (.venv)"
  if [[ "${DIONE_SKIP_PYTHON:-}" == 1 ]]; then info "Skipped because DIONE_SKIP_PYTHON=1."; return; fi
  if [[ -n "${PYTHON_EXECUTABLE:-}" ]]; then info "Skipped because PYTHON_EXECUTABLE is set to $PYTHON_EXECUTABLE."; return; fi
  if [[ ! -f "$ROOT_DIR/requirements.txt" ]]; then info "No requirements.txt; nothing to install."; return; fi
  local venv="$ROOT_DIR/.venv" log="$RUN_DIR/pip-install.log" stamp want
  stamp="$venv/.dione-requirements.sha"
  if [[ ! -x "$venv/bin/python" ]]; then
    info "Creating .venv."
    if ! python3 -m venv "$venv"; then
      warn "Could not create .venv (on Debian/Ubuntu install python3-venv). Python skills will use the system python3."
      return
    fi
  fi
  want="$(fingerprint "$ROOT_DIR/requirements.txt" "python=$("$venv/bin/python" -c 'import sys; print(sys.version)')")"
  if stamp_matches "$stamp" "$want"; then ok "Python packages are up to date."; return; fi
  info "Installing requirements.txt into .venv; the first run can take a few minutes (log: .dione-run/pip-install.log)."
  if "$venv/bin/python" -m pip install --disable-pip-version-check --progress-bar off -r "$ROOT_DIR/requirements.txt" >"$log" 2>&1; then
    printf '%s\n' "$want" > "$stamp"
    ok "Python packages installed."
  else
    tail -n 15 "$log" >&2 || true
    warn "Installing requirements.txt failed, so Python skills that need these packages will not work. Dione will still start; see $log and rerun ./Dione.sh to retry."
  fi
}

generate_prisma_client() {
  step "Generating the Prisma client"
  local stamp="$ROOT_DIR/node_modules/.dione-prisma.sha" want
  want="$(fingerprint "$SCHEMA" "$ROOT_DIR/node_modules/@prisma/client/package.json")"
  if [[ -d "$ROOT_DIR/node_modules/.prisma/client" ]] && stamp_matches "$stamp" "$want"; then
    ok "Prisma client is up to date."
    return
  fi
  quietly "$PRISMA" generate --schema "$SCHEMA" || die "prisma generate failed. Check prisma/schema.prisma and the output above."
  printf '%s\n' "$want" > "$stamp"
  ok "Prisma client generated."
}

# Prints missing, empty, managed (has Prisma migration history) or unmanaged.
database_state() {
  python3 - "$DB_FILE" <<'PY'
import os, pathlib, sqlite3, sys

path = pathlib.Path(sys.argv[1])
if not path.exists() or path.stat().st_size == 0:
    print("missing")
    raise SystemExit
con = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
tables = {row[0] for row in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
tables.discard("sqlite_sequence")
print("managed" if "_prisma_migrations" in tables else "unmanaged" if tables else "empty")
PY
}

# Adopts a database created by `prisma db push` into migration history. The same
# file holds tables the app creates at runtime (chats, memories, vision, VoiceSettings),
# so only tables Prisma would drop may differ; `db push` itself would delete them.
baseline_database() {
  warn "data/app.db has no Prisma migration history (it was probably created with 'prisma db push')."
  local diff unexpected backup dir
  diff="$("$PRISMA" migrate diff --from-url "file:$DB_FILE" --to-schema-datamodel "$SCHEMA" --script)" \
    || die "Could not compare data/app.db with prisma/schema.prisma."
  unexpected="$(grep -Ev '^[[:space:]]*($|--|PRAGMA |DROP TABLE |DROP INDEX )' <<<"$diff" || true)"
  [[ -z "$unexpected" ]] || die "data/app.db does not match prisma/schema.prisma, so Dione.sh will not adopt it automatically. Back it up, then move it aside to start fresh (a new database is created on the next run) or update it by hand. Differences:
$unexpected"
  backup="$DB_FILE.pre-baseline-$(date +%Y%m%d-%H%M%S).bak"
  python3 - "$DB_FILE" "$backup" <<'PY' || die "Could not back up data/app.db."
import sqlite3, sys
src, dst = sqlite3.connect(sys.argv[1]), sqlite3.connect(sys.argv[2])
src.backup(dst)
dst.close(); src.close()
PY
  info "Backed up the database to ${backup#"$ROOT_DIR"/}."
  for dir in "$ROOT_DIR"/prisma/migrations/*/; do
    [[ -f "$dir/migration.sql" ]] || continue
    quietly "$PRISMA" migrate resolve --schema "$SCHEMA" --applied "$(basename "$dir")" \
      || die "Could not record migration $(basename "$dir") as applied."
  done
  ok "Recorded the existing migrations as applied."
}

seed_database() {
  local seed
  seed="$(node -p 'require("./package.json").prisma?.seed ?? ""')"
  if [[ -z "$seed" ]]; then
    info "No Prisma seed script is configured; nothing to seed."
    return
  fi
  info "Seeding the new database ($seed)."
  "$PRISMA" db seed || die "Seeding the database failed. Fix the seed script, then delete data/app.db and rerun ./Dione.sh."
}

setup_database() {
  step "Preparing the database (data/app.db)"
  local state created=no
  state="$(database_state)" || die "Could not read data/app.db. Is it a valid SQLite database?"
  case "$state" in
    missing|empty) created=yes; info "Creating a new database from prisma/migrations." ;;
    unmanaged) baseline_database ;;
  esac
  quietly "$PRISMA" migrate deploy --schema "$SCHEMA" \
    || die "Applying Prisma migrations failed. If a migration is marked as failed, see https://pris.ly/d/migrate-resolve and rerun ./Dione.sh."
  local applied
  applied="$(sed -n 's/^Applying migration `\(.*\)`$/\1/p' <<<"$QUIET_OUTPUT")"
  if [[ -n "$applied" ]]; then
    while IFS= read -r name; do info "Applied migration $name."; done <<<"$applied"
  else
    info "No pending migrations."
  fi
  [[ "$created" == no ]] || seed_database
  ok "Database is up to date."
}

run_setup() {
  check_prerequisites
  prepare_project_files
  if [[ "${DIONE_SKIP_SETUP:-}" == 1 ]]; then
    info "DIONE_SKIP_SETUP=1: skipping packages, Python and database setup."
    return
  fi
  install_node_dependencies
  setup_python_env
  generate_prisma_client
  setup_database
  printf '\n'
  ok "${C_BOLD}Setup complete.${C_RESET}"
}

build_app() {
  step "Building Dione for production"
  npm run build || die "Production build failed. See the output above."
  [[ -f "$ROOT_DIR/.next/BUILD_ID" ]] || die "Build finished without creating .next/BUILD_ID."
  ok "Dione production build is ready."
}

choose_port() {
  local requested="$1"
  if [[ -n "$requested" ]]; then
    [[ "$requested" =~ ^[0-9]+$ ]] && (( requested > 0 && requested < 65536 )) || die "Port must be an integer from 1 to 65535."
    printf '%s' "$requested"
    return
  fi
  python3 - "${HINA_PORT:-${PORT:-3000}}" <<'PY'
import socket, sys
start = int(sys.argv[1])
for port in range(start, min(start + 200, 65536)):
    with socket.socket() as sock:
        try: sock.bind(("127.0.0.1", port))
        except OSError: continue
        print(port)
        break
PY
}

start_app() {
  local mode="$1" host="$2" requested_port="$3" tunnel="$4" no_build="$5"
  if [[ "$mode" == "prod" && ! -f "$ROOT_DIR/.next/BUILD_ID" ]]; then
    if [[ "$no_build" == "yes" ]]; then die "No production build found. Run './Dione.sh build' first."; fi
    info "No production build found; building Dione now."
    build_app
  fi
  if [[ "$tunnel" == "yes" ]]; then command -v cloudflared >/dev/null 2>&1 || die "Install cloudflared or omit --tunnel."; fi
  step "Starting Dione"
  mkdir -p "$RUN_DIR"
  local port app_pid="" tunnel_pid="" tunnel_url=""
  port="$(choose_port "$requested_port")"
  [[ -n "$port" ]] || die "No available port found. Choose another with --port."
  export PORT="$port"
  export PYTHON_EXECUTABLE="${PYTHON_EXECUTABLE:-$([[ -x "$ROOT_DIR/.venv/bin/python" ]] && printf '%s' "$ROOT_DIR/.venv/bin/python" || command -v python3)}"
  local app_log="$RUN_DIR/app.log" tunnel_log="$RUN_DIR/tunnel.log" url_file="$RUN_DIR/tunnel.url"
  : > "$app_log"
  : > "$tunnel_log"
  rm -f "$url_file" "$RUN_DIR/tunnel.pid"

  cleanup() {
    local code=$?
    trap - INT TERM EXIT
    [[ -z "$tunnel_pid" ]] || kill -TERM "$tunnel_pid" 2>/dev/null || true
    [[ -z "$app_pid" ]] || kill -TERM -- "-$app_pid" 2>/dev/null || kill -TERM "$app_pid" 2>/dev/null || true
    [[ -z "$tunnel_pid" ]] || wait "$tunnel_pid" 2>/dev/null || true
    [[ -z "$app_pid" ]] || wait "$app_pid" 2>/dev/null || true
    rm -f "$url_file" "$RUN_DIR/tunnel.pid"
    exit "$code"
  }
  trap cleanup INT TERM EXIT

  info "Starting Dione ($mode) at http://$host:$port"
  if [[ "$mode" == "prod" ]]; then
    setsid npm run start -- --hostname "$host" --port "$port" >>"$app_log" 2>&1 < /dev/null &
  else
    setsid npm run dev -- --hostname "$host" --port "$port" >>"$app_log" 2>&1 < /dev/null &
  fi
  app_pid=$!

  local ready=no
  for _ in {1..90}; do
    if ! kill -0 "$app_pid" 2>/dev/null; then tail -n 40 "$app_log" >&2 || true; die "Dione stopped during startup. See $app_log"; fi
    if python3 - "$host" "$port" <<'PY' >/dev/null 2>&1
import sys, urllib.request, urllib.error
try: urllib.request.urlopen(f"http://{sys.argv[1]}:{sys.argv[2]}", timeout=1.5)
except urllib.error.HTTPError: pass
PY
    then ready=yes; break; fi
    sleep 1
  done
  [[ "$ready" == yes ]] || { tail -n 40 "$app_log" >&2 || true; die "Dione did not start within 90 seconds."; }
  ok "Dione is ready at ${C_CYAN}http://$host:$port${C_RESET}"

  if [[ "$tunnel" == yes ]]; then
    cloudflared tunnel --url "http://127.0.0.1:$port" --no-autoupdate >>"$tunnel_log" 2>&1 &
    tunnel_pid=$!
    printf '%s\n' "$tunnel_pid" > "$RUN_DIR/tunnel.pid"
    for _ in {1..60}; do
      tunnel_url="$(grep -Eo 'https://[A-Za-z0-9.-]+\.trycloudflare\.com' "$tunnel_log" | tail -n 1 || true)"
      [[ -z "$tunnel_url" ]] || break
      kill -0 "$tunnel_pid" 2>/dev/null || { tail -n 40 "$tunnel_log" >&2 || true; die "Cloudflare Tunnel exited during startup."; }
      sleep 0.5
    done
    [[ -n "$tunnel_url" ]] || die "Timed out waiting for the tunnel URL. See $tunnel_log"
    printf '%s\n' "$tunnel_url" > "$url_file"
    ok "Public tunnel: ${C_CYAN}${C_BOLD}$tunnel_url${C_RESET}"
  fi

  info "App log: $app_log"
  [[ "$tunnel" != yes ]] || info "Tunnel log: $tunnel_log"
  if [[ "$tunnel" == yes ]]; then info "Press Ctrl+C to stop Dione and the tunnel."; else info "Press Ctrl+C to stop Dione."; fi
  while kill -0 "$app_pid" 2>/dev/null; do
    if [[ -n "$tunnel_pid" ]] && ! kill -0 "$tunnel_pid" 2>/dev/null; then die "Cloudflare Tunnel stopped. See $tunnel_log"; fi
    sleep 2
  done
  tail -n 30 "$app_log" >&2 || true
  die "Dione stopped unexpectedly."
}

parse_run_options() {
  RUN_HOST="127.0.0.1"; RUN_PORT=""; RUN_TUNNEL="no"; RUN_NO_BUILD="no"
  while (($#)); do
    case "$1" in
      --host) (($# >= 2)) || die "--host needs a value."; RUN_HOST="$2"; shift 2 ;;
      --port) (($# >= 2)) || die "--port needs a value."; RUN_PORT="$2"; shift 2 ;;
      --tunnel) RUN_TUNNEL="yes"; shift ;;
      --no-build) RUN_NO_BUILD="yes"; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "Unknown option: $1 (run './Dione.sh help')." ;;
    esac
  done
}

service_scope="user"; service_user=""; service_port="3000"; service_tunnel="no"
parse_service_options() {
  while (($#)); do
    case "$1" in
      --scope) (($# >= 2)) || die "--scope needs user or system."; service_scope="$2"; shift 2 ;;
      --user) (($# >= 2)) || die "--user needs an account name."; service_user="$2"; shift 2 ;;
      --port) (($# >= 2)) || die "--port needs a value."; service_port="$2"; shift 2 ;;
      --tunnel) service_tunnel="yes"; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "Unknown service option: $1 (run './Dione.sh help')." ;;
    esac
  done
  [[ "$service_scope" == user || "$service_scope" == system ]] || die "Service scope must be user or system."
}

service_manager() {
  if [[ "$service_scope" == user ]]; then printf 'systemctl --user'; else printf 'systemctl'; fi
}

install_service() {
  require_systemd
  local unit_dir unit_file account home_dir tunnel_arg path_value user_line node_bin
  if [[ "$service_scope" == system ]]; then
    [[ "$EUID" -eq 0 ]] || die "Install a system service with sudo: sudo ./Dione.sh service install --scope system."
    account="${service_user:-${SUDO_USER:-root}}"
    id "$account" >/dev/null 2>&1 || die "Unknown system service user: $account"
    home_dir="$(getent passwd "$account" | cut -d: -f6)"
    unit_dir="/etc/systemd/system"
    [[ -f "$ROOT_DIR/.next/BUILD_ID" ]] || die "Run './Dione.sh build' as the service account before installing the service."
  else
    account="$(id -un)"; home_dir="$HOME"; unit_dir="$HOME/.config/systemd/user"
    if [[ ! -f "$ROOT_DIR/.next/BUILD_ID" ]]; then
      run_setup
      build_app
    fi
  fi
  mkdir -p "$unit_dir" "$RUN_DIR"
  unit_file="$unit_dir/$SERVICE_NAME"
  tunnel_arg=""
  [[ "$service_tunnel" != yes ]] || tunnel_arg=" --tunnel"
  if [[ "$service_scope" == system ]]; then
    node_bin="$(runuser -u "$account" -- bash -lc 'command -v node' 2>/dev/null || true)"
  else
    node_bin="$(command -v node || true)"
  fi
  path_value="$ROOT_DIR/.venv/bin:/usr/local/bin:/usr/bin:/bin"
  [[ -z "$node_bin" ]] || path_value="$(dirname "$node_bin"):$path_value"
  user_line=""
  if [[ "$service_scope" == system ]]; then user_line="User=$account"$'\n'"Group=$(id -gn "$account")"; fi
  cat > "$unit_file" <<UNIT
[Unit]
Description=Dione AI workspace
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$ROOT_DIR
Environment=PATH=$path_value
Environment=HOME=$home_dir
EnvironmentFile=-$ROOT_DIR/.env
$user_line
ExecStart=$SCRIPT serve --host 127.0.0.1 --port $service_port$tunnel_arg
Restart=on-failure
RestartSec=5
KillMode=control-group

[Install]
WantedBy=default.target
UNIT
  if [[ "$service_scope" == user ]]; then
    systemctl --user daemon-reload
    systemctl --user enable --now "$SERVICE_NAME"
  else
    chown root:root "$unit_file"; chmod 0644 "$unit_file"
    systemctl daemon-reload
    systemctl enable --now "$SERVICE_NAME"
  fi
  ok "Installed and started $SERVICE_NAME ($service_scope scope, user $account)."
}

service_command() {
  local action="${1:-}"; shift || true
  parse_service_options "$@"
  require_systemd
  local manager
  manager="$(service_manager)"
  case "$action" in
    install) install_service ;;
    uninstall)
      if [[ "$service_scope" == user ]]; then systemctl --user disable --now "$SERVICE_NAME" || true; rm -f "$HOME/.config/systemd/user/$SERVICE_NAME"; systemctl --user daemon-reload
      else [[ "$EUID" -eq 0 ]] || die "Uninstall a system service with sudo."; systemctl disable --now "$SERVICE_NAME" || true; rm -f "/etc/systemd/system/$SERVICE_NAME"; systemctl daemon-reload; fi
      ok "Removed $SERVICE_NAME ($service_scope scope)." ;;
    start|stop|restart|status) $manager "$action" "$SERVICE_NAME" ;;
    logs)
      $manager status "$SERVICE_NAME" --no-pager
      printf '\n'
      if [[ "$service_scope" == user ]]; then journalctl --user -u "$SERVICE_NAME" -n 80 --no-pager; else journalctl -u "$SERVICE_NAME" -n 80 --no-pager; fi
      if [[ -f "$RUN_DIR/app.log" ]]; then printf '\nDione app output:\n'; tail -n 100 "$RUN_DIR/app.log"; fi
      ;;
    *) die "Use service install|uninstall|start|stop|restart|status|logs." ;;
  esac
}

case "$MODE" in
  help|-h|--help) usage ;;
  setup)
    (($# == 0)) || die "setup takes no options."
    run_setup
    info "Start Dione with ./Dione.sh (development) or ./Dione.sh prod." ;;
  build)
    (($# == 0)) || die "build takes no options."
    run_setup
    build_app ;;
  dev|prod)
    parse_run_options "$@"
    run_setup
    start_app "$MODE" "$RUN_HOST" "$RUN_PORT" "$RUN_TUNNEL" "$RUN_NO_BUILD" ;;
  serve)
    parse_run_options "$@"
    run_setup
    start_app prod "$RUN_HOST" "$RUN_PORT" "$RUN_TUNNEL" no ;;
  service) service_command "$@" ;;
  status)
    if (($#)); then die "status takes no options; use 'service status --scope user|system' for a service."; fi
    if systemctl --user is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
      systemctl --user status "$SERVICE_NAME" --no-pager
    elif systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
      systemctl status "$SERVICE_NAME" --no-pager
    elif [[ -f "$RUN_DIR/tunnel.url" && -f "$RUN_DIR/tunnel.pid" ]] && kill -0 "$(cat "$RUN_DIR/tunnel.pid")" 2>/dev/null; then
      info "Dione tunnel URL: $(cat "$RUN_DIR/tunnel.url")"
    else
      info "No Dione systemd service or managed tunnel is active."
    fi ;;
  logs)
    [[ -f "$RUN_DIR/app.log" ]] || die "No app log exists yet. Start Dione first."
    if [[ "${1:-}" == --follow ]]; then tail -n 80 -f "$RUN_DIR/app.log"; else tail -n 100 "$RUN_DIR/app.log"; fi ;;
  *) usage >&2; die "Unknown command: $MODE" ;;
esac
