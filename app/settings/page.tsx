"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  AlertTriangle, ArrowLeft, AudioLines, Check, Eye, EyeOff, FolderLock, GitBranch, Image as ImageIcon,
  KeyRound, Loader2, Monitor, PlayCircle, Route, Save, Search, ShieldCheck, Sparkles, Type, X, type LucideIcon,
} from "lucide-react";
import { DioneBuddy, type BuddyNudge } from "@/components/brand/DioneBuddy";
import { HinaLogo } from "@/components/brand/HinaLogo";
import type { HelpContext } from "@/interface/assistant";
import { AppSettingsPanel } from "@/components/chat/AppSettingsPanel";
import { FontSettingsPanel } from "@/components/chat/FontSettingsPanel";
import { GithubSettingsPanel } from "@/components/chat/GithubSettingsPanel";
import { getSettings, saveSetting } from "@/components/chat/settingsApi";
import { speakText } from "@/components/chat/speech";
import { DEFAULT_CHAT_SETTINGS, normalizeChatSettings, type ChatSettings } from "@/components/chat/types";
import { applyFontSettings, loadFontSettings } from "@/lib/font-settings";

type SectionId = "ai" | "router" | "rp" | "fonts" | "github" | "computer" | "player" | "host" | "vision" | "voice" | "sandbox";

type SectionDef = {
  id: SectionId;
  label: string;
  description: string;
  icon: LucideIcon;
  /** Field labels plus synonyms; the search box matches against all of them. */
  keywords: string[];
};

const SECTIONS: SectionDef[] = [
  { id: "ai", label: "API & Models", icon: KeyRound, description: "Primary completion endpoint, key, model, and sampling.", keywords: ["api key", "completion url", "endpoint", "model", "fallback model", "temperature", "max tokens", "openai", "openrouter", "groq", "ollama", "system prompt", "rate limit"] },
  { id: "router", label: "Decision Router", icon: Route, description: "Optional small model that plans which tools a turn needs.", keywords: ["decision", "router", "routing", "planner", "classifier", "decision model", "decision key"] },
  { id: "rp", label: "RP & Persona", icon: Sparkles, description: "Roleplay endpoint and Dione's persona.", keywords: ["rp", "roleplay", "persona", "character", "rp model", "rp key", "identity", "voice of dione"] },
  { id: "fonts", label: "Typography", icon: Type, description: "Chat font, size, and spacing.", keywords: ["font", "typography", "size", "line height", "spacing", "google font", "upload font"] },
  { id: "github", label: "GitHub Identity", icon: GitBranch, description: "Agent name, git identity, token, and co-author trailer.", keywords: ["github", "git", "bot", "co-author", "coauthor", "commit", "pull request", "pr", "username", "email", "token"] },
  { id: "computer", label: "This Computer & Admin", icon: Monitor, description: "Install-wide settings: PC access, Stockfish, and image search keys.", keywords: ["admin", "computer", "host pc", "pc access", "owner", "desktop", "gui", "window", "stockfish", "chess", "bing", "google", "cse", "unsplash", "pexels", "clip", "image search", "keys", "env", "environment", "secret", "sign in"] },
  { id: "player", label: "Local Player & Downloads", icon: PlayCircle, description: "Where streamed and downloaded videos are cached.", keywords: ["player", "video", "downloads", "cache", "storage path", "music", "yt-dlp"] },
  { id: "host", label: "Read-Only Host Paths", icon: FolderLock, description: "Folders on this PC Dione may read but never change.", keywords: ["host", "pc", "folders", "paths", "read-only", "readonly", "downloads", "pictures", "documents", "mount"] },
  { id: "vision", label: "Vision & Search", icon: ImageIcon, description: "Web/image search provider and image creation.", keywords: ["vision", "image", "search", "ddgs", "duckduckgo", "custom search", "max results", "image api", "image model", "gallery", "history", "wikimedia"] },
  { id: "voice", label: "Voice / TTS", icon: AudioLines, description: "Speech synthesis, transcription, and voice cache.", keywords: ["voice", "speech", "tts", "kokoro", "freellm", "browser voice", "whisper", "transcription", "auto speak", "voice storage", "quality"] },
  { id: "sandbox", label: "Sandbox & Agent", icon: ShieldCheck, description: "Network policy, permissions, and tool limits.", keywords: ["sandbox", "network", "policy", "permission", "approval", "tool rounds", "verify", "auto verify", "docker", "agent"] },
];

const PRESETS = [
  { label: "OpenAI", url: "https://api.openai.com/v1/chat/completions", model: "gpt-4o-mini" },
  { label: "OpenRouter", url: "https://openrouter.ai/api/v1/chat/completions", model: "openai/gpt-4o-mini" },
  { label: "Groq", url: "https://api.groq.com/openai/v1/chat/completions", model: "llama-3.3-70b-versatile" },
  { label: "Ollama", url: "http://localhost:11434/v1/chat/completions", model: "llama3.2" },
];

const KOKORO_PROFILES = [
  { id: "high", title: "High", note: "High-end device" },
  { id: "medium", title: "Medium", note: "Balanced" },
  { id: "low", title: "Low", note: "Lower usage" },
] as const;

const PERSONA_LIMIT = 30_000;

const inputCls =
  "w-full rounded-xl border border-white/10 bg-[#0b0b12] px-3 py-2 text-xs text-white placeholder:text-zinc-500 outline-none transition focus:border-violet-400/60 [&:-webkit-autofill]:shadow-[0_0_0_1000px_#0b0b12_inset] [&:-webkit-autofill]:[-webkit-text-fill-color:#ffffff]";
const labelCls = "mb-1 block text-[11px] font-medium text-zinc-400";
const hintCls = "mt-1 text-[10.5px] leading-relaxed text-zinc-500";
const cardCls = "scroll-mt-24 rounded-2xl border border-white/10 bg-white/[0.03] p-5 space-y-4";

type SaveState = { tone: "idle" | "saving" | "saved" | "error"; message: string };

function Field({ label, hint, htmlFor, className = "", children }: { label: string; hint?: ReactNode; htmlFor?: string; className?: string; children: ReactNode }) {
  return (
    <div className={className}>
      <label className={labelCls} htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <p className={hintCls}>{hint}</p>}
    </div>
  );
}

function SecretInput({ id, value, onChange, placeholder }: { id: string; value: string; onChange: (value: string) => void; placeholder?: string }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <input
        id={id}
        type={visible ? "text" : "password"}
        autoComplete="new-password"
        spellCheck={false}
        className={`${inputCls} pr-9 font-mono`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? "Hide value" : "Show value"}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
      >
        {visible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (value: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="relative flex cursor-pointer items-start gap-3 rounded-xl border border-white/10 bg-black/20 px-3 py-2.5">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="peer sr-only" />
      <span aria-hidden="true" className="relative mt-0.5 h-4 w-7 shrink-0 rounded-full bg-white/15 transition peer-checked:bg-violet-500 peer-focus-visible:ring-2 peer-focus-visible:ring-violet-400 after:absolute after:left-0.5 after:top-0.5 after:h-3 after:w-3 after:rounded-full after:bg-white after:transition peer-checked:after:translate-x-3" />
      <span>
        <span className="block text-xs text-zinc-100">{label}</span>
        {hint && <span className="block text-[10.5px] text-zinc-500">{hint}</span>}
      </span>
    </label>
  );
}

function SectionHeader({ section, badge }: { section: SectionDef; badge?: ReactNode }) {
  const Icon = section.icon;
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="flex items-start gap-2.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/5 text-zinc-200"><Icon className="h-4 w-4" /></span>
        <div>
          <h2 className="text-sm font-semibold text-white">{section.label}</h2>
          <p className="text-[11px] text-zinc-400">{section.description}</p>
        </div>
      </div>
      {badge}
    </div>
  );
}

function StatusPill({ ok, okText, missingText }: { ok: boolean; okText: string; missingText: string }) {
  return (
    <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${ok ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200" : "border-amber-400/35 bg-amber-500/15 text-amber-200"}`}>
      {ok ? okText : missingText}
    </span>
  );
}

function sectionMatches(section: SectionDef, tokens: string[]) {
  if (!tokens.length) return true;
  const haystack = `${section.label} ${section.description} ${section.keywords.join(" ")}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url ? "invalid URL" : "not set";
  }
}

/** What the helper may know about the form: states and choices, never secret values. */
function settingsFacts(settings: ChatSettings): string[] {
  const set = (value: string) => (value.trim() ? "set" : "missing");
  return [
    `Main API key: ${set(settings.apiKey)}; endpoint host: ${hostOf(settings.completionUrl)}; model: ${settings.model || "not set"}; fallback model: ${settings.fallbackModel || "none"}`,
    `Temperature ${settings.temperature}, max tokens ${settings.maxTokens}, system prompt ${settings.systemPrompt.trim() ? "written" : "empty"}`,
    `Decision router: ${settings.decisionApiUrl && settings.decisionModel ? `dedicated (${settings.decisionModel})` : "uses main model"}`,
    `RP: key ${set(settings.rpApiKey)}, model ${settings.rpModel || "not set"}; persona ${settings.personaPrompt.length} characters`,
    `Video cache folder: ${settings.playerStoragePath ? "set" : "not set (playback off)"}; read-only host folders: ${settings.hostReadonlyPaths.length}`,
    `Search: ${settings.searchProvider === "custom" ? "custom endpoint" : "built-in"}, ${settings.searchMaxResults} results; image creation key ${set(settings.imageApiKey)}, model ${settings.imageModel}`,
    `Speech: ${settings.speechProvider}${settings.speechProvider === "browser" ? "" : `, key ${set(settings.speechApiKey)}`}; transcription key ${set(settings.transcriptionApiKey)}; read replies aloud ${settings.autoSpeak ? "on" : "off"}`,
    `Sandbox network ${settings.sandboxNetworkPolicy}; permission prompts ${settings.permissionMode}; max tool rounds ${settings.maxToolRounds}; verify code ${settings.autoVerifyCode ? "on" : "off"}`,
  ];
}

function settingsWithPaths(settings: ChatSettings, pathsText: string): ChatSettings {
  return { ...settings, hostReadonlyPaths: pathsText.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 10) };
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<ChatSettings>(DEFAULT_CHAT_SETTINGS);
  const [pathsText, setPathsText] = useState("");
  const [savedSnapshot, setSavedSnapshot] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
  const [activeSection, setActiveSection] = useState<SectionId>("ai");
  const [saveState, setSaveState] = useState<SaveState>({ tone: "idle", message: "" });
  const [voiceTestBusy, setVoiceTestBusy] = useState(false);
  const [voiceTestMessage, setVoiceTestMessage] = useState("");
  const [toast, setToast] = useState("");
  const [clearingVision, setClearingVision] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const jumpTimes = useRef<number[]>([]);
  const [eventNudge, setEventNudge] = useState<BuddyNudge | null>(null);

  const draft = useMemo(() => settingsWithPaths(settings, pathsText), [settings, pathsText]);
  const dirty = loaded && JSON.stringify(draft) !== savedSnapshot;

  const flashToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast((current) => (current === message ? "" : current)), 2400);
  }, []);

  useEffect(() => {
    applyFontSettings(loadFontSettings());
    getSettings()
      .then((res) => {
        if (!res.ok) throw new Error(res.error || "Could not load settings.");
        const next = normalizeChatSettings(res.settings ?? res);
        const paths = (next.hostReadonlyPaths ?? []).join("\n");
        setSettings(next);
        setPathsText(paths);
        setSavedSnapshot(JSON.stringify(settingsWithPaths(next, paths)));
        setLoaded(true);
      })
      .catch((error: unknown) => setLoadError(error instanceof Error ? error.message : "Could not load settings."));
  }, []);

  useEffect(() => {
    const hash = window.location.hash.replace("#", "") as SectionId;
    if (SECTIONS.some((s) => s.id === hash)) {
      window.setTimeout(() => {
        setActiveSection(hash);
        document.getElementById(`section-${hash}`)?.scrollIntoView({ block: "start" });
      }, 50);
    }
  }, [loaded]);

  const update = useCallback(<K extends keyof ChatSettings>(key: K, val: ChatSettings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: val }));
    setSaveState((prev) => (prev.tone === "saved" || prev.tone === "error" ? { tone: "idle", message: "" } : prev));
  }, []);

  const handleSave = useCallback(async () => {
    if (!loaded) return;
    setSaveState({ tone: "saving", message: "Saving…" });
    const res = await saveSetting(draft);
    if (!res.ok) {
      setSaveState({ tone: "error", message: res.error || "Save failed" });
      return;
    }
    const persisted = normalizeChatSettings(res.settings ?? draft);
    const paths = (persisted.hostReadonlyPaths ?? []).join("\n");
    setSettings(persisted);
    setPathsText(paths);
    setSavedSnapshot(JSON.stringify(settingsWithPaths(persisted, paths)));
    setSaveState({ tone: "saved", message: "All changes saved" });
    flashToast("Settings saved");
  }, [draft, flashToast, loaded]);

  const testVoice = useCallback(async () => {
    if (dirty) {
      setVoiceTestMessage("Save your voice settings first, then test them.");
      return;
    }
    setVoiceTestBusy(true);
    setVoiceTestMessage("");
    try {
      const result = await speakText("This is a quick voice check for Dione.", settings);
      setVoiceTestMessage(result.source === "device-fallback"
        ? `Voice playback worked with your device voice. TTS API error: ${result.warning ?? "check the saved endpoint or key"}`
        : "Voice playback worked.");
    } catch (error) {
      setVoiceTestMessage(error instanceof Error ? error.message : "Voice playback failed.");
    } finally {
      setVoiceTestBusy(false);
    }
  }, [dirty, settings]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (dirty) void handleSave();
      } else if (event.key === "/" && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [dirty, handleSave]);

  const tokens = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const visibleSections = useMemo(() => SECTIONS.filter((section) => sectionMatches(section, tokens)), [tokens]);
  const show = (id: SectionId) => visibleSections.some((section) => section.id === id);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setActiveSection(top.target.id.replace("section-", "") as SectionId);
      },
      { rootMargin: "-80px 0px -60% 0px" },
    );
    for (const section of visibleSections) {
      const el = document.getElementById(`section-${section.id}`);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [visibleSections, loaded]);

  const jumpTo = (id: SectionId) => {
    const now = Date.now();
    jumpTimes.current = [...jumpTimes.current.filter((t) => now - t < 15_000), now];
    if (jumpTimes.current.length >= 4) {
      jumpTimes.current = [];
      setEventNudge({ id: "hopping", text: "Looking for something? Tell me what you want to do and I'll take you straight there.", ask: "I'm looking for a setting. Where is it?" });
    }
    setActiveSection(id);
    window.history.replaceState(null, "", `/settings#${id}`);
    document.getElementById(`section-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const clearVisionHistory = async () => {
    setClearingVision(true);
    try {
      const res = await fetch("/api/vision/history", { method: "DELETE" });
      flashToast(res.ok ? "Image search history cleared" : "Could not clear image history");
    } catch {
      flashToast("Could not clear image history");
    } finally {
      setClearingVision(false);
    }
  };

  const section = (id: SectionId) => SECTIONS.find((s) => s.id === id)!;

  useEffect(() => {
    if (!dirty) return;
    const timer = window.setTimeout(() => setEventNudge({ id: "unsaved", text: "You have unsaved changes. Press Save (or Ctrl+S) so they stick. Want me to check them first?", ask: "Is my setup OK before I save?" }), 45_000);
    return () => window.clearTimeout(timer);
  }, [dirty]);

  const helpContext = useMemo<HelpContext>(() => {
    const current = SECTIONS.find((s) => s.id === activeSection);
    return {
      page: "settings",
      topic: activeSection,
      facts: [
        `Viewing section: ${current?.label ?? activeSection}`,
        ...(loaded ? settingsFacts(draft) : ["Settings are still loading"]),
        dirty ? "There are unsaved changes" : "Everything is saved",
        ...(saveState.tone === "error" ? [`Last save failed: ${saveState.message}`] : []),
        ...(loadError ? [`Settings failed to load: ${loadError}`] : []),
        ...(query.trim() ? [`Settings search box: "${query.trim()}" (${visibleSections.length} sections match)`] : []),
      ],
      actions: SECTIONS.map((s) => ({ id: s.id, label: s.label })),
    };
  }, [activeSection, loaded, draft, dirty, saveState, loadError, query, visibleSections.length]);

  const nudge = useMemo<BuddyNudge | null>(() => {
    if (loadError) return { id: "load-error", text: "I couldn't load your settings. Usually signing in again fixes it.", ask: "Why can't my settings load?" };
    if (saveState.tone === "error") return { id: `save-error:${saveState.message}`, text: `Saving didn't work: ${saveState.message}`, ask: "Why did saving fail and how do I fix it?" };
    if (eventNudge) return eventNudge;
    if (tokens.length && !visibleSections.length) return { id: `search:${tokens.join(" ")}`, text: `I couldn't find "${query.trim()}". Tell me what you're trying to do and I'll point you to it.`, ask: `Where do I set ${query.trim()}?` };
    if (loaded && !settings.apiKey.trim()) return { id: "no-key", text: "First things first: I need an API key and a model to think. Want me to walk you through it?", ask: "How do I connect my first model?" };
    return null;
  }, [loadError, saveState, eventNudge, tokens, visibleSections.length, query, loaded, settings.apiKey]);

  return (
    <div className="min-h-screen bg-[#07070c] pb-28 text-zinc-100">
      <header className="sticky top-0 z-20 border-b border-white/10 bg-[#07070c]/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-3.5">
          <div className="flex items-center gap-3">
            <Link href="/" className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-zinc-300 transition hover:bg-white/10 hover:text-white">
              <ArrowLeft className="h-3.5 w-3.5" /> Back to chat
            </Link>
            <div className="flex items-center gap-2.5 pl-1">
              <HinaLogo size={40} className="h-10 w-10" />
              <div>
                <h1 className="text-base font-semibold leading-tight text-white">Settings</h1>
                <p className="text-[11px] text-zinc-400">Everything Dione uses, in one place</p>
              </div>
            </div>
          </div>

          <div className="flex w-full items-center gap-2.5 sm:w-auto">
            <span aria-live="polite" className={`hidden items-center gap-1.5 text-[11px] md:inline-flex ${saveState.tone === "error" ? "text-rose-300" : dirty ? "text-amber-200" : "text-zinc-500"}`}>
              {saveState.tone === "saving" ? <Loader2 className="h-3 w-3 animate-spin" /> : saveState.tone === "error" ? <AlertTriangle className="h-3 w-3" /> : dirty ? null : <Check className="h-3 w-3" />}
              {saveState.tone === "error" || saveState.tone === "saving" ? saveState.message : dirty ? "Unsaved changes" : loaded ? "All changes saved" : "Loading…"}
            </span>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!dirty || saveState.tone === "saving"}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-black transition hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {saveState.tone === "saving" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save
            </button>
          </div>
        </div>
      </header>

      {loadError && (
        <div className="mx-auto mt-4 max-w-6xl px-5">
          <p className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-100">
            {loadError} Sign in again, then reload this page. Editing is disabled so nothing is overwritten with defaults.
          </p>
        </div>
      )}

      <main className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-5 py-6 md:grid-cols-[230px_1fr]">
        <aside className="md:sticky md:top-20 md:self-start">
          <div className="relative mb-3">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setQuery("");
                if (e.key === "Enter" && visibleSections[0]) jumpTo(visibleSections[0].id);
              }}
              placeholder="Search settings  /"
              aria-label="Search settings"
              className="w-full rounded-xl border border-white/10 bg-black/40 py-2 pl-9 pr-8 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-violet-400/60"
            />
            {query && (
              <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <nav aria-label="Settings sections" className="flex gap-1 overflow-x-auto pb-2 md:flex-col md:overflow-visible md:pb-0">
            {visibleSections.map((s) => {
              const Icon = s.icon;
              const active = activeSection === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => jumpTo(s.id)}
                  aria-current={active ? "true" : undefined}
                  className={`flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium transition ${
                    active ? "bg-white/10 text-white ring-1 ring-white/15" : "text-zinc-400 hover:bg-white/5 hover:text-zinc-100"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" /> {s.label}
                </button>
              );
            })}
            {!visibleSections.length && <p className="px-3 py-2 text-[11px] text-zinc-500">No matches</p>}
          </nav>
        </aside>

        <fieldset disabled={!loaded} className="min-w-0 space-y-5 disabled:opacity-60">
          {show("ai") && (
            <section id="section-ai" className={cardCls}>
              <SectionHeader section={section("ai")} badge={<StatusPill ok={Boolean(settings.apiKey)} okText="Key configured" missingText="Key missing" />} />
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="API key" htmlFor="set-api-key" className="sm:col-span-2" hint="Stored in your account on this server; never cached in the browser.">
                  <SecretInput id="set-api-key" value={settings.apiKey} onChange={(v) => update("apiKey", v)} placeholder="sk-..." />
                </Field>
                <Field label="Completion URL" htmlFor="set-completion-url" className="sm:col-span-2">
                  <input id="set-completion-url" className={inputCls} value={settings.completionUrl} onChange={(e) => update("completionUrl", e.target.value)} placeholder="https://api.openai.com/v1/chat/completions" />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {PRESETS.map((p) => (
                      <button key={p.label} type="button" onClick={() => { update("completionUrl", p.url); update("model", p.model); }} className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[10px] font-medium text-zinc-300 hover:bg-white/10 hover:text-white">
                        {p.label}
                      </button>
                    ))}
                  </div>
                </Field>
                <Field label="Model" htmlFor="set-model">
                  <input id="set-model" className={inputCls} value={settings.model} onChange={(e) => update("model", e.target.value)} placeholder="gpt-4o-mini" />
                </Field>
                <Field label="Fallback model (optional)" htmlFor="set-fallback-model" hint="Used on the same endpoint when the primary model stays rate limited or unavailable after retries.">
                  <input id="set-fallback-model" className={inputCls} value={settings.fallbackModel} onChange={(e) => update("fallbackModel", e.target.value)} placeholder="e.g. gpt-4o-mini" />
                </Field>
                <Field label={`Temperature · ${settings.temperature.toFixed(1)}`} htmlFor="set-temperature">
                  <input id="set-temperature" type="range" min={0} max={2} step={0.1} value={settings.temperature} onChange={(e) => update("temperature", Number(e.target.value))} className="w-full accent-white" />
                </Field>
                <Field label="Max tokens" htmlFor="set-max-tokens">
                  <input id="set-max-tokens" type="number" step={256} min={64} className={inputCls} value={settings.maxTokens} onChange={(e) => update("maxTokens", Math.max(64, Number(e.target.value) || 2048))} />
                </Field>
                <Field label="System prompt" htmlFor="set-system-prompt" className="sm:col-span-2">
                  <textarea id="set-system-prompt" rows={3} className={inputCls} value={settings.systemPrompt} onChange={(e) => update("systemPrompt", e.target.value)} placeholder="Extra instructions sent with every non-RP completion…" />
                </Field>
              </div>
            </section>
          )}

          {show("router") && (
            <section id="section-router" className={cardCls}>
              <SectionHeader section={section("router")} badge={<StatusPill ok={Boolean(settings.decisionApiUrl && settings.decisionModel)} okText="Dedicated router" missingText="Uses main model" />} />
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Router endpoint" htmlFor="set-decision-url">
                  <input id="set-decision-url" className={inputCls} value={settings.decisionApiUrl} onChange={(e) => update("decisionApiUrl", e.target.value)} placeholder="Leave blank to reuse main" />
                </Field>
                <Field label="Router API key" htmlFor="set-decision-key">
                  <SecretInput id="set-decision-key" value={settings.decisionApiKey} onChange={(v) => update("decisionApiKey", v)} placeholder="Optional" />
                </Field>
                <Field label="Router model" htmlFor="set-decision-model">
                  <input id="set-decision-model" className={inputCls} value={settings.decisionModel} onChange={(e) => update("decisionModel", e.target.value)} placeholder="e.g. gpt-4o-mini" />
                </Field>
              </div>
              <p className={hintCls}>A fast, cheap model works best here. If it fails, Dione falls back to automatic tool selection.</p>
            </section>
          )}

          {show("rp") && (
            <section id="section-rp" className={cardCls}>
              <SectionHeader section={section("rp")} />
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="RP completion URL" htmlFor="set-rp-url" className="sm:col-span-2">
                  <input id="set-rp-url" className={inputCls} value={settings.rpCompletionUrl} onChange={(e) => update("rpCompletionUrl", e.target.value)} />
                </Field>
                <Field label="RP API key" htmlFor="set-rp-key">
                  <SecretInput id="set-rp-key" value={settings.rpApiKey} onChange={(v) => update("rpApiKey", v)} placeholder="Required for RP chats" />
                </Field>
                <Field label="RP model" htmlFor="set-rp-model">
                  <input id="set-rp-model" className={inputCls} value={settings.rpModel} onChange={(e) => update("rpModel", e.target.value)} />
                </Field>
              </div>
              <Field
                label="Dione persona"
                htmlFor="set-persona"
                hint={<span className="flex justify-between gap-2"><span>Saved with your account, not in the repository.</span><span className={`tabular-nums ${settings.personaPrompt.length > PERSONA_LIMIT * 0.95 ? "text-amber-300" : ""}`}>{settings.personaPrompt.length.toLocaleString()} / {PERSONA_LIMIT.toLocaleString()}</span></span>}
              >
                <textarea id="set-persona" rows={8} maxLength={PERSONA_LIMIT} className={`${inputCls} leading-relaxed`} value={settings.personaPrompt} onChange={(e) => update("personaPrompt", e.target.value)} placeholder="Describe Dione's identity, values, style, and boundaries…" />
              </Field>
            </section>
          )}

          {show("fonts") && (
            <section id="section-fonts" className={cardCls}>
              <FontSettingsPanel onChange={flashToast} />
            </section>
          )}

          {show("github") && (
            <section id="section-github" className={cardCls}>
              <GithubSettingsPanel />
            </section>
          )}

          {show("computer") && (
            <section id="section-computer" className={cardCls}>
              <AppSettingsPanel onSaved={flashToast} />
            </section>
          )}

          {show("player") && (
            <section id="section-player" className={cardCls}>
              <SectionHeader section={section("player")} badge={<StatusPill ok={Boolean(settings.playerStoragePath)} okText="Playback enabled" missingText="Playback disabled" />} />
              <Field label="Absolute cache folder" htmlFor="set-player-path" hint="Use a writable folder outside the app's data directory. Each video's cache is removed when its player closes. Leave blank to disable local playback.">
                <input id="set-player-path" className={`${inputCls} font-mono`} spellCheck={false} value={settings.playerStoragePath} onChange={(e) => update("playerStoragePath", e.target.value)} placeholder="/home/you/Videos/DioneCache" />
              </Field>
            </section>
          )}

          {show("host") && (
            <section id="section-host" className={cardCls}>
              <SectionHeader section={section("host")} />
              <Field
                label="Folders (one absolute path per line, up to 10)"
                htmlFor="set-host-paths"
                hint={<>When a task needs a folder, approve Dione&apos;s read request; it appears in her sandbox as <code className="text-zinc-300">/host/path-1</code>, <code className="text-zinc-300">/host/path-2</code>, and so on. She can read but never modify them. To edit a file she copies it into the chat workspace first. Only the admin account can use host paths, after turning on “Let my account use this computer” under This Computer &amp; Admin.</>}
              >
                <textarea id="set-host-paths" rows={4} spellCheck={false} className={`${inputCls} font-mono`} value={pathsText} onChange={(e) => setPathsText(e.target.value)} placeholder={"/home/you/Documents/project\n/home/you/Downloads"} />
              </Field>
            </section>
          )}

          {show("vision") && (
            <section id="section-vision" className={cardCls}>
              <SectionHeader section={section("vision")} />
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Search provider" htmlFor="set-search-provider">
                  <select id="set-search-provider" className={inputCls} value={settings.searchProvider} onChange={(e) => update("searchProvider", e.target.value as ChatSettings["searchProvider"])}>
                    <option value="ddgs">Built-in (DDG, Wikipedia, Wikimedia)</option>
                    <option value="custom">Custom search endpoint</option>
                  </select>
                </Field>
                <Field label="Max results" htmlFor="set-search-max">
                  <select id="set-search-max" className={inputCls} value={settings.searchMaxResults} onChange={(e) => update("searchMaxResults", Number(e.target.value))}>
                    {[3, 5, 6, 8, 10].map((count) => <option key={count} value={count}>{count}</option>)}
                  </select>
                </Field>
                {settings.searchProvider === "custom" && (
                  <>
                    <Field label="Search endpoint" htmlFor="set-search-url">
                      <input id="set-search-url" className={inputCls} value={settings.searchApiUrl} onChange={(e) => update("searchApiUrl", e.target.value)} placeholder="https://…/v1/search" />
                    </Field>
                    <Field label="Search API key" htmlFor="set-search-key" hint="Defaults to your main API key when blank.">
                      <SecretInput id="set-search-key" value={settings.searchApiKey} onChange={(v) => update("searchApiKey", v)} />
                    </Field>
                  </>
                )}
                <Field label="Image creation endpoint" htmlFor="set-image-url" className="sm:col-span-2" hint="For FreeLLMAPI on this computer, use http://localhost:3001/v1/images/generations. Extra slashes in the path are cleaned up automatically.">
                  <input id="set-image-url" className={inputCls} value={settings.imageApiUrl} onChange={(e) => update("imageApiUrl", e.target.value)} placeholder="https://api.openai.com/v1/images/generations" />
                </Field>
                <Field label="Image API key" htmlFor="set-image-key" hint="Uses this key when set; otherwise it tries your main API key.">
                  <SecretInput id="set-image-key" value={settings.imageApiKey} onChange={(v) => update("imageApiKey", v)} placeholder="Image provider key (optional if main key supports images)" />
                </Field>
                <Field label="Image model" htmlFor="set-image-model">
                  <input id="set-image-model" className={inputCls} value={settings.imageModel} onChange={(e) => update("imageModel", e.target.value)} placeholder="gpt-image-1" />
                </Field>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/20 px-3 py-2.5">
                <span className="text-[11px] text-zinc-400">Dione never repeats images already shown in a conversation. Clearing history resets that memory.</span>
                <button type="button" onClick={() => void clearVisionHistory()} disabled={clearingVision} className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-50">
                  {clearingVision ? "Clearing…" : "Clear image search history"}
                </button>
              </div>
            </section>
          )}

          {show("voice") && (
            <section id="section-voice" className={cardCls}>
              <SectionHeader section={section("voice")} />
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Speech engine" htmlFor="set-speech-provider">
                  <select
                    id="set-speech-provider"
                    className={inputCls}
                    value={settings.speechProvider}
                    onChange={(e) => {
                      const provider = e.target.value as ChatSettings["speechProvider"];
                      update("speechProvider", provider);
                      if (provider === "kokoro" && settings.speechApiUrl === DEFAULT_CHAT_SETTINGS.speechApiUrl) {
                        update("speechApiUrl", "http://127.0.0.1:8880/v1/audio/speech");
                        update("speechModel", "kokoro");
                        update("speechVoice", "af_heart");
                      }
                    }}
                  >
                    <option value="freellm">FreeLLM / OpenAI-compatible API</option>
                    <option value="kokoro">Local Kokoro ONNX</option>
                    <option value="browser">Device voice (free)</option>
                  </select>
                </Field>
                <Field label="Voice" htmlFor="set-speech-voice">
                  <input id="set-speech-voice" className={inputCls} value={settings.speechVoice} onChange={(e) => update("speechVoice", e.target.value)} placeholder={settings.speechProvider === "kokoro" ? "af_heart" : "nova"} />
                </Field>
                {settings.speechProvider !== "browser" && (
                  <>
                    <Field label="Speech endpoint" htmlFor="set-speech-url" hint={settings.speechProvider === "kokoro" ? "Use the Kokoro server's OpenAI-compatible speech URL." : "For FreeLLMAPI on this computer, use http://localhost:3001/v1/audio/speech. Dione also retries local HTTP if this URL is set to https by mistake."}>
                      <input id="set-speech-url" className={inputCls} value={settings.speechApiUrl} onChange={(e) => update("speechApiUrl", e.target.value)} placeholder="https://…/v1/audio/speech" />
                    </Field>
                    <Field label="Speech model" htmlFor="set-speech-model">
                      <input id="set-speech-model" className={inputCls} value={settings.speechModel} onChange={(e) => update("speechModel", e.target.value)} placeholder="tts-1" />
                    </Field>
                    <Field label="Speech API key" htmlFor="set-speech-key" className="sm:col-span-2" hint={settings.speechProvider === "kokoro" ? "Optional for local Kokoro. FreeLLM uses this key, or your main chat API key when left blank." : "FreeLLM uses this key, or your main chat API key when left blank. The key stays on the server."}>
                      <SecretInput id="set-speech-key" value={settings.speechApiKey} onChange={(v) => update("speechApiKey", v)} />
                    </Field>
                  </>
                )}
              </div>
              {settings.speechProvider === "kokoro" && (
                <div className="space-y-2">
                  <span className={labelCls}>Kokoro quality profile</span>
                  <div className="grid grid-cols-3 gap-2">
                    {KOKORO_PROFILES.map((profile) => (
                      <button key={profile.id} type="button" onClick={() => update("speechQuality", profile.id)} className={`rounded-xl border px-3 py-2 text-left transition ${settings.speechQuality === profile.id ? "border-white/40 bg-white/10" : "border-white/10 bg-black/20 hover:bg-white/5"}`}>
                        <span className="block text-xs font-semibold text-white">{profile.title}</span>
                        <span className="text-[10px] text-zinc-500">{profile.note}</span>
                      </button>
                    ))}
                  </div>
                  <p className={hintCls}>Profiles adjust speech rate; the local ONNX server controls model quality and CPU/GPU use.</p>
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Transcription endpoint" htmlFor="set-stt-url">
                  <input id="set-stt-url" className={inputCls} value={settings.transcriptionApiUrl} onChange={(e) => update("transcriptionApiUrl", e.target.value)} />
                </Field>
                <Field label="Transcription model" htmlFor="set-stt-model">
                  <input id="set-stt-model" className={inputCls} value={settings.transcriptionModel} onChange={(e) => update("transcriptionModel", e.target.value)} placeholder="whisper-1" />
                </Field>
                <Field label="Transcription API key" htmlFor="set-stt-key" hint="Can reuse your speech provider key.">
                  <SecretInput id="set-stt-key" value={settings.transcriptionApiKey} onChange={(v) => update("transcriptionApiKey", v)} />
                </Field>
                <Field label="Voice cache folder" htmlFor="set-voice-store" hint="Generated audio is reused from here, relative to data/.">
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 rounded-lg border border-white/10 bg-white/5 px-2.5 py-2 text-xs text-zinc-400">data/</span>
                    <input id="set-voice-store" className={`${inputCls} font-mono`} value={settings.voiceStorePath} onChange={(e) => update("voiceStorePath", e.target.value)} placeholder="voices" />
                  </div>
                </Field>
              </div>
              <Toggle checked={settings.autoSpeak} onChange={(v) => update("autoSpeak", v)} label="Read Dione's new replies aloud" />
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-black/20 px-3 py-2.5">
                <button type="button" onClick={() => void testVoice()} disabled={!loaded || voiceTestBusy} className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-white hover:bg-white/10 disabled:opacity-50">
                  {voiceTestBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <AudioLines className="h-3.5 w-3.5" />}
                  {voiceTestBusy ? "Testing voice…" : "Test voice"}
                </button>
                <p role="status" className={`min-w-0 flex-1 text-[11px] ${voiceTestMessage.includes("worked") ? "text-emerald-300" : voiceTestMessage ? "text-amber-200" : "text-zinc-500"}`}>
                  {voiceTestMessage || (dirty ? "Save changes before testing the updated voice settings." : "Plays a short sample using the saved provider, voice, model, and key.")}
                </p>
              </div>
            </section>
          )}

          {show("sandbox") && (
            <section id="section-sandbox" className={cardCls}>
              <SectionHeader section={section("sandbox")} />
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Sandbox network policy" htmlFor="set-network">
                  <select id="set-network" className={inputCls} value={settings.sandboxNetworkPolicy} onChange={(e) => update("sandboxNetworkPolicy", e.target.value as ChatSettings["sandboxNetworkPolicy"])}>
                    <option value="allow">Allow</option>
                    <option value="ask">Ask for approval</option>
                    <option value="off">Off</option>
                  </select>
                </Field>
                <Field label="Permission prompts" htmlFor="set-permission">
                  <select id="set-permission" className={inputCls} value={settings.permissionMode} onChange={(e) => update("permissionMode", e.target.value as ChatSettings["permissionMode"])}>
                    <option value="ask">Ask before host actions</option>
                    <option value="allow">Allow configured actions</option>
                  </select>
                </Field>
                <Field label="Max tool rounds (8–24)" htmlFor="set-rounds">
                  <input id="set-rounds" type="number" min={8} max={24} className={inputCls} value={settings.maxToolRounds} onChange={(e) => update("maxToolRounds", Number(e.target.value))} />
                </Field>
              </div>
              <Toggle checked={settings.autoVerifyCode} onChange={(v) => update("autoVerifyCode", v)} label="Verify generated code before reporting success" hint="Runs a type check or focused test in the workspace after code changes." />
              <p className={hintCls}>GitHub pushes, forks, and pull requests always show an approval card first, and force-pushes to main or master are blocked.</p>
            </section>
          )}

          {tokens.length > 0 && !visibleSections.length && (
            <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center text-xs text-zinc-400">
              No settings matched <span className="text-white">&ldquo;{query}&rdquo;</span>.
            </div>
          )}
        </fieldset>
      </main>

      {dirty && (
        <div role="status" className="fixed bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-2xl border border-white/15 bg-[#0d0d16]/95 px-4 py-2.5 shadow-2xl backdrop-blur-xl">
          <span className="text-xs text-zinc-200">{saveState.tone === "error" ? saveState.message : "You have unsaved changes"}</span>
          <kbd className="hidden rounded border border-white/15 px-1.5 text-[10px] text-zinc-400 sm:inline">Ctrl S</kbd>
          <button type="button" onClick={() => void handleSave()} disabled={saveState.tone === "saving"} className="rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-black hover:bg-zinc-200 disabled:opacity-50">
            {saveState.tone === "saving" ? "Saving…" : "Save changes"}
          </button>
        </div>
      )}

      <DioneBuddy context={helpContext} nudge={nudge} onAction={(id) => jumpTo(id as SectionId)} />

      {toast && !dirty && (
        <div role="status" className="fixed bottom-4 left-1/2 z-30 inline-flex -translate-x-1/2 items-center gap-2 rounded-2xl border border-emerald-400/30 bg-[#0d0d16]/95 px-4 py-2.5 text-xs text-emerald-100 shadow-2xl backdrop-blur-xl">
          <Check className="h-3.5 w-3.5" /> {toast}
        </div>
      )}
    </div>
  );
}
