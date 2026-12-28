/** Picks how the editor's Run button starts a project file. Shared by the browser; the terminal route re-checks everything. */

export type RunPlan =
  | { kind: "command"; command: string; cwd: string; background: boolean; gui: boolean; label: string }
  | { kind: "preview"; path: string }
  | { kind: "none"; reason: string };

const quote = (value: string) => /^[\w./@%+=:,-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;

const PYTHON_GUI = /^\s*(?:import|from)\s+(?:tkinter|turtle|pygame|PyQt[56]|PySide[26]|wx|kivy|pyglet|arcade|ursina|panda3d|pyray|raylib|customtkinter|dearpygui|flet|glfw|OpenGL)\b|\bplt\.show\(|\bcv2\.imshow\(|\bpyplot\.show\(/m;
const PYTHON_SERVER = /^\s*(?:import|from)\s+(?:flask|fastapi|uvicorn|aiohttp|django|bottle|tornado|sanic|streamlit|gradio|socketserver|http\.server)\b|\.run\(\s*(?:host|port|debug)|\bserve_forever\(/m;
const NODE_SERVER = /\b(?:createServer|express\(\)|fastify\(|new\s+Hono|Bun\.serve|\.listen\(\s*(?:\d|port|PORT|process\.env))/;
const NODE_GUI = /\brequire\(\s*["']electron["']\)|from\s+["']electron["']/;

export function runPlan(path: string, content: string): RunPlan {
  const slash = path.lastIndexOf("/");
  const cwd = slash >= 0 ? path.slice(0, slash) : "";
  const file = quote(slash >= 0 ? path.slice(slash + 1) : path);
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const plan = (command: string, options: { background?: boolean; gui?: boolean } = {}): RunPlan => ({
    kind: "command", command, cwd, background: Boolean(options.background || options.gui), gui: Boolean(options.gui),
    label: options.gui ? "Opens a window on your desktop" : options.background ? "Runs in the background" : "Runs in the terminal",
  });
  switch (extension) {
    case "py": {
      const gui = PYTHON_GUI.test(content);
      return plan(`python3 ${file}`, { gui, background: !gui && PYTHON_SERVER.test(content) });
    }
    case "js": case "mjs": case "cjs":
      return NODE_GUI.test(content) ? plan(`npx --yes electron ${file}`, { gui: true }) : plan(`node ${file}`, { background: NODE_SERVER.test(content) });
    case "ts": case "mts": case "cts":
      return plan(`npx --yes tsx ${file}`, { background: NODE_SERVER.test(content) });
    case "sh": case "bash":
      return plan(`bash ${file}`);
    case "rb": return plan(`ruby ${file}`);
    case "php": return plan(`php ${file}`);
    case "lua": return plan(`lua ${file}`);
    case "pl": return plan(`perl ${file}`);
    case "go": return plan(`go run ${file}`, { background: /\bhttp\.ListenAndServe\(/.test(content) });
    case "rs": return plan(`rustc -O ${file} -o /tmp/run-main && /tmp/run-main`);
    case "c": return plan(`cc ${file} -o /tmp/run-main -lm && /tmp/run-main`, { gui: /#include\s*[<"](?:SDL2?\/|GL\/|GLFW\/|raylib\.h|gtk\/)/.test(content) });
    case "cpp": case "cc": case "cxx":
      return plan(`c++ ${file} -o /tmp/run-main && /tmp/run-main`, { gui: /#include\s*[<"](?:SDL2?\/|GL\/|GLFW\/|raylib\.h|SFML\/|gtk\/)/.test(content) });
    case "java": return plan(`java ${file}`, { gui: /\bimport\s+(?:javax\.swing|java\.awt|javafx)\b/.test(content) });
    case "html": case "htm": return { kind: "preview", path };
    default: return { kind: "none", reason: `There is no runner for .${extension} files. Run it from the terminal instead.` };
  }
}
