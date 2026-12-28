# Dione

Dione is a self-hosted AI chat workspace. Run it on your own machine or server, connect an OpenAI-compatible chat model, and use the same workspace for coding, role-play, live research, multi-step tasks, chess, files, search, voice, and media.

Dione does not include a model or provider account. You configure model endpoints and keys in **Settings**. The app stores accounts, settings, conversations, memories, vision history, and user files on the Dione host.

## What Dione can do

### Chat modes and memory

- **Coding** for coding, debugging, file work, and technical explanations.
- **Agentic** for multi-step requests, plans, tool use, and progress updates.
- **Live** for current information and source-backed answers using web search.
- **RP** for role-play and story writing with saved characters and character-scoped continuity.
- **Chess** for games on an interactive board. Stockfish is optional and provides engine moves when installed.

Conversations belong to the signed-in account. Memories are scoped by mode and, for role-play, by character. Cross-mode context can be requested for an individual message.

### Tools, files, and interactive results

- Chat can call built-in tools and Python skills for web search, image search, file operations, charts, media, and other tasks. Skills are discovered from `skills/`; the Skill Lab at `/skills` runs a skill function without making a model call.
- Attach files to chats. Dione stores uploads per user and can use the `manage-files` skill to inspect, edit, and export working copies. The skill may use Docker or Bubblewrap isolation depending on the host setup.
- In Coding mode the workspace panel opens as a mini-IDE you share with Dione: a file explorer with quick open, a CodeMirror editor where you accept or reject each of Dione's edits, a sandboxed terminal you both use (with approval for destructive commands and an "Ask Dione to fix" button on failures), a live preview, and a Problems tab with TypeScript and Python diagnostics. The editor's **Run** button (F5 or Ctrl/⌘+Enter) saves and runs the open file in the terminal. Servers, games, and watchers keep running in the background with live logs and a Stop button, so neither you nor Dione waits on them. Desktop programs such as tkinter or pygame games open their window on your own screen; this works only for the admin account after it turns on **Settings → This Computer & Admin → Let my account use this computer**, and the program's libraries must be installed (for example the system Tk package for tkinter).
- Skills can send progress and render image, video, player, link, download, terminal, diff, chart, HTML preview, safe interactive form, and chess artifacts in chat.
- Export chat as Markdown. The workspace also includes search, a responsive sidebar, light/dark themes, and configurable typography.

### Vision, voice, and media

- Search images across configured providers and browse results in the Vision gallery. Save or reject results to tune future ranking. Image generation uses a separately configured provider.
- Use text-to-speech and audio transcription through configured compatible endpoints, or select browser speech output where available.
- Play supported video sources in chat. YouTube resolution uses `yt-dlp`; set an absolute local cache directory in Settings. YouTube Music and learning skills can search tracks, videos, or transcripts.

### Optional local PC bridge

Host PC access is off by default. The first account created on a Dione install is its admin; the admin turns host access on for their own account in **Settings → This Computer & Admin**, with no restart. Only that account can configure folders in **Settings → Read-only host paths** or use the host-command tools to browse files and preview supported images, audio, video, PDFs, and text. Other registered accounts cannot grant themselves host access.

Host command approval is a user confirmation step, not an operating-system sandbox. Approved commands run on the Dione host with the app process's operating-system access. Only enable this feature on a machine and account you trust.

## Requirements

- Node.js 22 or newer and npm 10 or newer (the production Docker image uses Node 22).
- Python 3.8 or newer with the `venv` module, for the launcher and Python skills.
- Optional: `cloudflared` only if you want to expose Dione through a public Cloudflare Quick Tunnel.
- Optional: Stockfish for chess engine play; `yt-dlp`'s supported JavaScript runtime (such as Deno) for some YouTube playback flows; Docker or Bubblewrap for stronger isolation of file-workspace tasks.

## Install and run locally

From the repository root, run:

```bash
./Dione.sh
```

That single command sets everything up, builds the optimized app, and starts it. The first run takes a few minutes; later runs skip finished steps and start in seconds, rebuilding only when Dione's code changed. It:

1. checks for Node.js, npm and Python 3, and explains what to install if one is missing or too old;
2. creates `data/` (there is no `.env` to fill in: everything is configured in the app);
3. installs npm packages when `node_modules` is missing or `package.json`, `package-lock.json` or the Node.js version changed;
4. creates `.venv` and installs `requirements.txt` for Python skills (a failure here is reported but does not stop the app);
5. generates the Prisma client and applies `prisma/migrations` to `data/app.db`.

Open the URL it prints (usually <http://127.0.0.1:3000>), create an account, then set the chat provider endpoint, model, and API key in **Settings**. The first account becomes the install's admin. Press Ctrl+C to stop.

Dione needs no environment variables. On first start it creates `data/config.json` (readable only by the app's user) with a random sign-in secret; install-wide options live in **Settings → This Computer & Admin** and are saved there. An existing `.env` is imported once into that file the first time it is created, after which `.env` can be deleted.

The database is managed with Prisma migrations, not `prisma db push`: `data/app.db` also holds chat, memory and vision tables that Prisma does not model, and `db push` would drop them. If `data/app.db` was created with `db push`, `Dione.sh` backs it up to `data/app.db.pre-baseline-*.bak` and records the existing migrations, or stops and shows the differences when the database does not match `prisma/schema.prisma`.

Manual setup, if you prefer not to use the launcher:

```bash
npm ci
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
mkdir -p data
npx prisma generate --schema prisma/schema.prisma
npx prisma migrate deploy --schema prisma/schema.prisma
npm run dev
```

With manual setup, the Python environment must be active when running the app if you want Python skills to use the packages installed above.

To run a production build directly:

```bash
npm run build
npm run start
```

### Dione launcher and optional tunnel

`Dione.sh` runs `prod` when given no command, and runs the setup steps above before `dev`, `prod`, `build` and the service's `serve`. `./Dione.sh setup` runs only the setup. `prod` is the fast, optimized app; it builds first when there is no build or when files under `app/`, `components/`, `lib/`, `interface/`, `public/`, `proxy.ts`, `next.config.ts`, `tsconfig.json`, `package-lock.json` or `prisma/schema.prisma` are newer than the last build (`--no-build` skips that). Use `./Dione.sh dev` only while editing Dione's code: the development server reloads changes instantly but is much slower. Both choose a free port starting at `HINA_PORT`, then `PORT`, then `3000`. Setup output from Prisma is kept in `.dione-run/setup.log`, and pip output in `.dione-run/pip-install.log`.

```bash
./Dione.sh --help
./Dione.sh                  # same as ./Dione.sh prod
./Dione.sh dev --port 3010  # hot-reloading development server
./Dione.sh setup
./Dione.sh build
```

Set `DIONE_SKIP_PYTHON=1` to skip the `.venv` step, or `DIONE_SKIP_SETUP=1` to skip package installation and database setup.

Add `--tunnel` to `dev` or `prod` only when you want a public Cloudflare Quick Tunnel. `cloudflared` is required for that option. A Quick Tunnel URL is public; Dione sign-in still applies, so share the URL only with people you intend to reach.

### Run Dione as a system service

On Linux with systemd, install a user service (starts when your user systemd manager runs). It sets up and builds Dione first if no production build exists:

```bash
./Dione.sh service install
./Dione.sh service status
./Dione.sh service logs
```

For a system-wide service, build as the account that will run Dione, then install with sudo. The service binds to localhost by default:

```bash
./Dione.sh build
sudo ./Dione.sh service install --scope system --user "$USER" --port 3000
sudo ./Dione.sh service status --scope system
sudo ./Dione.sh service logs --scope system
```

Use `service start`, `stop`, or `restart` to control it, and `service uninstall` to remove it. Add `--tunnel` to `service install` only if the service should also start a public Cloudflare Quick Tunnel. User services may need systemd lingering enabled to run before login.

## Configure optional features

Open **Settings** after signing in to configure the chat model and optional providers. Chat, decision routing, RP, web search, image search/generation, speech, and transcription settings are separate. Provider credentials are stored server-side per account.

Not sure what a setting does? Click the floating Dione orb in the bottom-right corner (or press `?`) and ask. She explains the section you are looking at, notices when you seem stuck, and can jump you to the right place. In chats she floats beside the conversation (drag her out of the way if she covers something). Open her to see what is running right now: the reply, its tools, worker agents, and background programs, each with Stop or Jump. She also flags problems in the last reply (failed steps, workers that didn't finish, issues a worker raised, low-confidence results) with one-tap fixes, and offers next steps that go straight into the chat. When the model splits a task between worker agents, she flies into the reply and you watch the workers run in parallel lanes and hand their results back to her. She answers with your own chat model, or from built-in notes when no model is set up yet or you are not signed in.

- **Authentication:** Nothing to set. Dione generates a 64-character signing secret in `data/config.json` on first start; keep `data/` private and persistent.
- **This Computer & Admin:** The admin account sets install-wide options here: host PC access for their own account, the Stockfish path, keyed image-search providers (Bing, Google Custom Search, Unsplash, Pexels), an optional CLIP re-ranking endpoint, and which keyless image sources are used.
- **GitHub:** The admin saves the bot's account token, or GitHub App ID and private key, under **Settings → GitHub Identity**.
- **Chess:** Install Stockfish and put it on `PATH`, or enter its path in **Settings → This Computer & Admin**.
- **Video:** Set an absolute local cache directory in the Local video player settings. Install `yt-dlp` from `requirements.txt` and a JavaScript runtime supported by the installed `yt-dlp` release.
- **Host files:** Add only folders you intend Dione to browse. The app process must be able to read those folders.
- **Python skills:** Install `requirements.txt` into the Python environment used by the server. Skill modules execute on the server, so review code before adding it.

## Docker

The Dockerfile builds a production image and the entrypoint applies pending Prisma migrations to the app data volume before launch. Keep `/app/data` on a persistent volume:

```bash
docker build -t dione:local .
docker run --name dione -p 3000:3000 \
  -v dione-data:/app/data \
  dione:local
```

The container runs as an unprivileged user. It does not mount the host home directory or host folders by default; host file browsing therefore needs deliberate mounts and matching settings. Docker networking and mounted folders are controlled by whoever runs the container.

## Common commands

```bash
npm run dev       # development server
npm run build     # production build
npm run start     # serve the production build
npm run lint      # ESLint
npx tsc --noEmit  # TypeScript check
```

## Project documentation

- [project.md](project.md) is the maintainer guide for architecture, persistence, request flows, debugging, and change patterns.
- [AGENTS.md](AGENTS.md) contains repository instructions for coding agents.
- [skills/README.md](skills/README.md) explains skill discovery, Python functions, and chat artifacts.

## License

Dione is licensed under the MIT License. See [LICENSE](LICENSE).
