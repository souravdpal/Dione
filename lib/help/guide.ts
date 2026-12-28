import type { HelpContext } from "@/interface/assistant";

/** One thing Dione can explain: what it is, what to do, and the usual confusions. Safe to ship to the browser. */
export interface GuideTopic {
  id: string;
  title: string;
  what: string;
  steps: string[];
  confusions: Array<{ q: string; a: string; keywords: string[] }>;
  /** Questions offered as chips when the user opens the helper here. */
  starters: string[];
  /** A friendly line the helper can say unprompted. */
  hint: string;
}

export interface GuidePage {
  id: string;
  title: string;
  intro: string;
  topics: GuideTopic[];
}

const SETTINGS: GuidePage = {
  id: "settings",
  title: "Settings",
  intro: "Settings holds everything Dione uses. Each card on the right is a section; the list on the left jumps to it, and the search box (press /) filters by any field name. Most sections save with the Save button at the top or Ctrl+S. GitHub Identity and This Computer & Admin have their own Save buttons.",
  topics: [
    {
      id: "ai",
      title: "API & Models",
      what: "The main connection Dione thinks with: an OpenAI-compatible completion URL, its API key, and the model name. Temperature, max tokens and the system prompt tune every non-RP reply.",
      steps: [
        "Pick a preset (OpenAI, OpenRouter, Groq, Ollama) or paste your provider's chat completions URL.",
        "Paste the API key from that provider.",
        "Type the exact model name the provider uses, then press Save (Ctrl+S).",
      ],
      confusions: [
        { q: "Which URL do I use?", a: "Use the provider's chat completions endpoint, for example https://api.openai.com/v1/chat/completions or https://openrouter.ai/api/v1/chat/completions. The preset buttons fill it in for you. For a local Ollama it is http://localhost:11434/v1/chat/completions and the key can be any text.", keywords: ["url", "endpoint", "base", "completion"] },
        { q: "Where do I get an API key?", a: "From your model provider's dashboard: OpenAI (platform.openai.com → API keys), OpenRouter (openrouter.ai → Keys) or Groq (console.groq.com → API Keys). Paste it into API key and save. It stays on this server under your account.", keywords: ["key", "api key", "token", "where", "get"] },
        { q: "What model name should I type?", a: "Exactly the id your provider lists, such as gpt-4o-mini on OpenAI, openai/gpt-4o-mini on OpenRouter, or llama3.2 on Ollama. A wrong name usually shows up as a 404 or 'model not found' error in chat.", keywords: ["model", "name", "which model"] },
        { q: "What do temperature and max tokens do?", a: "Temperature controls creativity: around 0.2 is focused, 0.7 is balanced, above 1 gets playful. Max tokens caps how long one reply can be; 2048 suits most chats, raise it for long code.", keywords: ["temperature", "max tokens", "tokens", "creative"] },
        { q: "What is the fallback model?", a: "A second model on the same endpoint that Dione switches to when the main one stays rate limited or unavailable after retries. Leave it blank if you don't need it.", keywords: ["fallback", "rate limit", "backup"] },
      ],
      starters: ["Which URL and model should I use?", "Where do I get an API key?", "What do temperature and max tokens do?"],
      hint: "This is my brain connection. With a key and a model here, I can do everything else.",
    },
    {
      id: "router",
      title: "Decision Router",
      what: "An optional small, fast model that decides which tools a turn needs before the main model answers. Blank fields mean Dione reuses the main model.",
      steps: ["Leave it blank to start.", "Later, add a cheap fast model (for example gpt-4o-mini or a Groq Llama) to make tool choice faster and cheaper."],
      confusions: [
        { q: "Do I need the router?", a: "No. Without it Dione plans with the main model. Add one only if you want faster, cheaper planning; if it fails Dione falls back automatically.", keywords: ["need", "required", "optional", "router"] },
      ],
      starters: ["Do I need a decision router?", "What model is good for routing?"],
      hint: "Optional speed boost. Blank is perfectly fine.",
    },
    {
      id: "rp",
      title: "RP & Persona",
      what: "Roleplay chats use their own endpoint, key and model, so you can use a different provider for characters. The persona text describes Dione's own identity, style and boundaries in normal chats.",
      steps: ["Fill the RP URL, key and model only if you use roleplay characters.", "Write the persona in your own words: who Dione is, how she talks, what she avoids."],
      confusions: [
        { q: "Why is RP separate from the main model?", a: "Many people use a different, more creative model for roleplay. RP chats never use the main key, so you can keep them apart.", keywords: ["separate", "different", "why", "rp"] },
        { q: "What should I put in the persona?", a: "A few paragraphs: Dione's personality, tone, interests, how she addresses you, and anything she should never do. Up to 30,000 characters, saved with your account.", keywords: ["persona", "personality", "identity", "write"] },
      ],
      starters: ["What should I write in the persona?", "Do I need RP settings?"],
      hint: "Want me to sound a certain way? Tell me here in the persona.",
    },
    {
      id: "fonts",
      title: "Typography",
      what: "Chat font, size and spacing for this browser. Changes apply instantly and are stored in the browser, not on the server.",
      steps: ["Pick a font and size you like; the preview updates live."],
      confusions: [{ q: "Why didn't my font follow me to another device?", a: "Typography is saved in this browser only, so each device keeps its own choice.", keywords: ["device", "other", "sync", "font"] }],
      starters: ["Why don't fonts sync between devices?"],
      hint: "Make reading comfortable. This one saves instantly.",
    },
    {
      id: "github",
      title: "GitHub Identity",
      what: "How Dione appears on GitHub: the bot name, git username and email on commits, an optional Co-authored-by trailer, and the credentials she pushes with (an account token, or a GitHub App ID and private key). Only the admin can edit it because it is shared by this whole machine.",
      steps: [
        "Create a fine-grained personal access token on github.com → Settings → Developer settings with Contents and Pull requests write access to your repos.",
        "Paste it in Account token, fill the git username and email, then press Save identity.",
        "Optional: add your noreply address as co-author so commits credit you.",
      ],
      confusions: [
        { q: "Token or GitHub App?", a: "A token is simplest and commits look like they came from that account. A GitHub App needs an App ID plus its private key (.pem contents) and must be installed on the repos; its commits are labelled [bot]. Forks always need a token.", keywords: ["app", "token", "which", "difference", "pem"] },
        { q: "Why can't I edit this?", a: "Only the admin account (the first one created on this Dione) can change the machine-wide GitHub identity.", keywords: ["edit", "disabled", "can't", "cannot", "grey"] },
        { q: "Is my push safe?", a: "Dione only pushes to dione/* branches and shows an approval card before every push, fork or pull request. Force-pushes to main or master are blocked.", keywords: ["safe", "push", "main", "approve"] },
      ],
      starters: ["How do I connect GitHub?", "Token or GitHub App?", "What is the co-author trailer?"],
      hint: "Connect GitHub here and I can open pull requests for you, always with your approval.",
    },
    {
      id: "computer",
      title: "This Computer & Admin",
      what: "Install-wide settings that used to live in .env: whether the admin may use this PC (host tools, read-only folders, GUI windows), the Stockfish path for chess, keyed image-search providers, CLIP re-ranking, and which free image sources are used. Only the admin edits them; saved keys are never shown again.",
      steps: [
        "Turn on 'Let my account use this computer' if you want me to look at your files or open program windows on your desktop.",
        "Leave Stockfish blank if a path is shown as found; otherwise install stockfish or enter its full path.",
        "Image search keys are optional. The built-in sources work without any key.",
        "Press Save app settings.",
      ],
      confusions: [
        { q: "Is turning on computer access safe?", a: "It only applies to the admin account. I still ask before running host commands unless permission mode is 'allow', folders you add are read-only, and other accounts never get access. Turn it off any time.", keywords: ["safe", "computer", "pc", "access", "host", "danger"] },
        { q: "Do I need the image search keys?", a: "No. DuckDuckGo, Bing (no key), Wikimedia, Openverse and Alpha Coders work for free. Keys for Bing, Google, Unsplash or Pexels just add more sources.", keywords: ["image", "keys", "bing", "google", "unsplash", "pexels", "need"] },
        { q: "Where did .env go?", a: "Dione doesn't use .env any more. The sign-in secret is created automatically in data/config.json, and everything else is set here or in the other sections.", keywords: ["env", ".env", "environment", "secret", "auth"] },
        { q: "What is CLIP?", a: "An optional image-scoring service that re-ranks image results by how well they match your request. Skip it unless you run one.", keywords: ["clip", "rank", "scoring"] },
      ],
      starters: ["Is turning on computer access safe?", "Do I need image search keys?", "Where did the .env file go?"],
      hint: "This is the admin corner: computer access, chess engine and image sources for the whole install.",
    },
    {
      id: "player",
      title: "Local Player & Downloads",
      what: "An absolute folder where streamed or downloaded videos are cached while the in-chat player is open. Blank turns local playback off.",
      steps: ["Create a folder such as /home/you/Videos/DioneCache.", "Paste its full path and save."],
      confusions: [{ q: "Why won't videos play?", a: "Set an absolute cache folder here that the app can write to, and make sure yt-dlp is installed. Each video's cache is removed when its player closes.", keywords: ["video", "play", "youtube", "won't", "not playing"] }],
      starters: ["Why won't videos play?", "Which folder should I use?"],
      hint: "Give me a cache folder and I can play videos right inside chat.",
    },
    {
      id: "host",
      title: "Read-Only Host Paths",
      what: "Up to 10 folders on this PC that Dione may read (never change) when you approve a request. They appear in her sandbox as /host/path-1, /host/path-2 and so on.",
      steps: ["Turn on computer access in This Computer & Admin first.", "Add one absolute folder per line and save."],
      confusions: [{ q: "Why are my paths cleared after saving?", a: "Only the admin with 'Let my account use this computer' turned on can keep host paths. Turn that on in This Computer & Admin, then add the folders again.", keywords: ["cleared", "empty", "disappear", "removed", "paths"] }],
      starters: ["Why do my folders disappear after saving?", "Can Dione change these files?"],
      hint: "Folders here are look-but-don't-touch for me.",
    },
    {
      id: "vision",
      title: "Vision & Search",
      what: "The web search provider (built-in, or your own endpoint), how many results to use, and the endpoint, key and model for creating images.",
      steps: ["Keep Built-in search unless you run your own search API.", "For image creation, add an image API key (OpenAI by default) and save."],
      confusions: [
        { q: "Why can't Dione create images?", a: "Image creation needs its own key in Image API key; the endpoint defaults to OpenAI's images API with gpt-image-1.", keywords: ["create", "generate", "image", "draw"] },
        { q: "Why do I see the same images again?", a: "Dione avoids repeating images in a conversation. 'Clear image search history' resets that memory if you want a fresh start.", keywords: ["same", "repeat", "history"] },
      ],
      starters: ["How do I let Dione create images?", "Built-in or custom search?"],
      hint: "Search and image creation live here.",
    },
    {
      id: "voice",
      title: "Voice / TTS",
      what: "How Dione speaks (an OpenAI-compatible speech API, a local Kokoro server, or your device's free voice) and how she hears you (a transcription endpoint such as Whisper).",
      steps: ["For free speech pick 'Device voice'.", "For better voices use an OpenAI-compatible API or local Kokoro and fill its endpoint and key.", "Turn on 'Read Dione's new replies aloud' if you want to listen."],
      confusions: [
        { q: "Why is there no sound?", a: "Check the speech engine: Device voice needs nothing; API engines need the endpoint, model and key. Your browser may also block audio until you click the page once.", keywords: ["sound", "audio", "silent", "no voice", "speak"] },
        { q: "What is Kokoro?", a: "A free local text-to-speech server. Run it on your machine, pick 'Local Kokoro ONNX', and Dione fills the local endpoint for you.", keywords: ["kokoro", "local"] },
      ],
      starters: ["What's the easiest free voice?", "Why is there no sound?"],
      hint: "Want to hear me talk? Set my voice here.",
    },
    {
      id: "sandbox",
      title: "Sandbox & Agent",
      what: "Safety limits for agent work: whether the code sandbox can use the network, whether host actions ask first, how many tool rounds one turn may take, and whether Dione verifies code before calling it done.",
      steps: ["Keep 'Ask before host actions' unless you fully trust the setup.", "Leave max tool rounds at 16 for most work; raise it for long coding tasks."],
      confusions: [
        { q: "What does network policy do?", a: "Allow lets code in the sandbox reach the internet (installing packages), Ask makes Dione request approval first, and Off blocks network for sandboxed code.", keywords: ["network", "internet", "policy"] },
        { q: "What are tool rounds?", a: "Each round is one batch of actions (searching, editing, running). More rounds let Dione finish bigger tasks in one go but use more tokens.", keywords: ["rounds", "tool", "limit"] },
      ],
      starters: ["Which network policy should I pick?", "What are tool rounds?"],
      hint: "These are my safety rails. Ask me if one is unclear.",
    },
  ],
};

const SKILLS: GuidePage = {
  id: "skills",
  title: "Skill Playground",
  intro: "The Skill Playground lets you run Dione's Python skills directly, see their inputs and outputs, and try functions without a chat.",
  topics: [{
    id: "skills",
    title: "Skills",
    what: "Each card is a skill (a Python module) with functions. Pick a function, fill its arguments, and run it to see exactly what Dione would get back.",
    steps: ["Choose a skill on the left.", "Pick a function and fill its fields.", "Run it and read the output and any cards it makes."],
    confusions: [{ q: "Why did a skill fail?", a: "Most failures are a missing Python package (install requirements.txt into .venv) or a missing setting such as a key or folder. The error text names which one.", keywords: ["fail", "error", "broken"] }],
    starters: ["What can I do here?", "Why did this skill fail?"],
    hint: "Try any of my skills by hand here.",
  }],
};

const RP: GuidePage = {
  id: "rp",
  title: "Roleplay",
  intro: "The roleplay page holds your characters. Create one with a name, picture and persona, then start a chat with them. RP uses its own model settings.",
  topics: [{
    id: "rp",
    title: "Characters",
    what: "Each card is a character. Create, edit or start a roleplay chat. RP model settings (top right) are separate from the main connection.",
    steps: ["Set the RP model first (RP settings).", "Create a character with a clear persona and background.", "Press Start to chat as that character."],
    confusions: [{ q: "Why does RP say no key?", a: "RP chats use their own key. Open RP settings and fill the RP API URL, key and model.", keywords: ["key", "error", "not working"] }],
    starters: ["How do I make a good character?", "Why does RP need its own key?"],
    hint: "Want to build a character together? Ask me how.",
  }],
};

const LOGIN: GuidePage = {
  id: "login",
  title: "Sign in",
  intro: "Sign in, or create an account if this is your first time. The first account on a new Dione becomes its admin.",
  topics: [{
    id: "login",
    title: "Signing in",
    what: "Accounts live only on this Dione server. The first account you create is the admin, who can turn on computer access and install-wide settings.",
    steps: ["Choose Create account the first time.", "Use any email and a password you'll remember.", "After signing in, open Settings and add your model API key."],
    confusions: [{ q: "I forgot my password", a: "Accounts are local to this server and there is no email reset. Create a new account, or ask whoever runs this Dione to help.", keywords: ["forgot", "password", "reset"] }],
    starters: ["Is this my first time?", "What happens after I sign in?"],
    hint: "Hi! New here? Create an account and I'll show you around.",
  }],
};

const CHAT: GuidePage = {
  id: "chat",
  title: "Chat",
  intro: "This is where you talk with Dione. Pick a mode at the top, type below, and Dione can search, run code, use skills and show results right in the conversation.",
  topics: [{
    id: "chat",
    title: "Chatting with Dione",
    what: "Modes change how Dione answers: Coding for code and math, Agentic for multi-step tasks with tools, Live for current information, RP for characters and stories, Chess for a live board. Under each reply you can copy it, read it aloud, or regenerate it; your own messages can be edited and re-sent.",
    steps: ["Choose a mode at the top of the chat.", "Type your message and press Enter (Shift+Enter for a new line).", "Use the paperclip to attach files, and the suggestions under a reply to keep going."],
    confusions: [
      { q: "How do I change a reply?", a: "Hover the reply and press **Regenerate** for a new answer, or edit your own message with the pencil to re-send it. Editing can also branch into a new conversation so the original stays.", keywords: ["regenerate", "redo", "again", "edit", "change", "branch"] },
      { q: "Which mode should I use?", a: "**Coding** for code, **Agentic** when Dione should plan and use tools step by step, **Live** for news and current facts, **RP** for characters and stories, **Chess** to play.", keywords: ["mode", "which", "coding", "agentic", "live"] },
      { q: "Where are the files and code Dione made?", a: "In Coding mode, open the **Workspace** (the panel button in the header). It has the file explorer, editor, terminal and a **Run** button.", keywords: ["file", "files", "code", "workspace", "run", "terminal"] },
      { q: "Why is Dione not answering?", a: "Usually the model connection: open **Settings → API & Models** and check the key, URL and model. If a reply stops halfway, press **Regenerate**.", keywords: ["not answering", "stuck", "error", "nothing", "slow", "fail"] },
      { q: "What is cross-mode context?", a: "When it's on, Dione can remember what you talked about in other modes. Turn it off to keep each mode separate.", keywords: ["context", "cross", "memory", "remember"] },
    ],
    starters: ["Summarize this chat for me", "Explain your last reply more simply", "What should I ask next?", "Did you miss anything important?"],
    hint: "I'm right here! Ask me about anything in this chat.",
  }],
};

export const GUIDE: Record<string, GuidePage> = { settings: SETTINGS, skills: SKILLS, rp: RP, login: LOGIN, chat: CHAT };

export function guideTopic(context: Pick<HelpContext, "page" | "topic">): { page?: GuidePage; topic?: GuideTopic } {
  const page = GUIDE[context.page];
  return { page, topic: page?.topics.find((t) => t.id === context.topic) ?? (page?.topics.length === 1 ? page.topics[0] : undefined) };
}

/** Compact reference for the model prompt: the current topic in full, other topics in one line each. */
export function guideForPrompt(context: HelpContext): string {
  const { page, topic } = guideTopic(context);
  if (!page) return "";
  const lines = [`# ${page.title}`, page.intro];
  if (topic) {
    lines.push(`\n## Current: ${topic.title} (id ${topic.id})`, topic.what, "Steps:", ...topic.steps.map((s, i) => `${i + 1}. ${s}`), "Common questions:", ...topic.confusions.map((c) => `- ${c.q} ${c.a}`));
  }
  const others = page.topics.filter((t) => t !== topic);
  if (others.length) lines.push("\n## Other sections", ...others.map((t) => `- ${t.title} (id ${t.id}): ${t.what}`));
  return lines.join("\n");
}

const words = (text: string) => text.toLowerCase().match(/[a-z0-9.]+/g) ?? [];

/** Best answer from the built-in guide, for when no model is configured or reachable. */
export function localAnswer(question: string, context: HelpContext): string {
  const { page, topic } = guideTopic(context);
  if (!page) return "I can't reach my model right now. Open Settings → API & Models and add a key so I can answer anything.";
  const q = question.toLowerCase();
  const qWords = new Set(words(q));
  let best: { score: number; text: string } = { score: 0, text: "" };
  for (const t of [topic, ...page.topics.filter((x) => x !== topic)]) {
    if (!t) continue;
    const local = t === topic ? 1 : 0;
    for (const c of t.confusions) {
      const score = c.keywords.reduce((sum, k) => sum + (q.includes(k) ? (k.includes(" ") ? 3 : 2) : 0), 0) + words(c.q).filter((w) => w.length > 3 && qWords.has(w)).length + local;
      if (score > best.score) best = { score, text: c.a };
    }
    const titleHit = t.title.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && qWords.has(w)).length;
    if (titleHit * 2 + local > best.score) best = { score: titleHit * 2 + local, text: `${t.title}: ${t.what}\n\n${t.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}` };
  }
  if (best.score >= 2) return best.text;
  if (topic) return `${topic.title}: ${topic.what}\n\nWhat to do:\n${topic.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`;
  return page.intro;
}
