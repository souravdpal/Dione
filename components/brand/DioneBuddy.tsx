"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowDownToLine, ArrowRight, ArrowUp, ChevronDown, EyeOff, Sparkles, X } from "lucide-react";
import { DioneAvatar, type AvatarState } from "@/components/brand/DioneAvatar";
import type { HelpContext, HelpMessage } from "@/interface/assistant";
import { guideTopic, localAnswer } from "@/lib/help/guide";

/** `ask` puts a question to Dione; `cta` only opens her panel. */
export type BuddyNudge = { id: string; text: string; ask?: string; cta?: string };

type ChatEntry = HelpMessage & { offline?: boolean; pending?: boolean };

const HIDDEN_KEY = "dione-buddy-hidden";
const HIDDEN_EVENT = "dione-buddy-hidden-change";

function subscribeHidden(onChange: () => void) {
  window.addEventListener(HIDDEN_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(HIDDEN_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

function readHidden() {
  try {
    return localStorage.getItem(HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeHidden(value: boolean) {
  try {
    if (value) localStorage.setItem(HIDDEN_KEY, "1");
    else localStorage.removeItem(HIDDEN_KEY);
  } catch {}
  window.dispatchEvent(new Event(HIDDEN_EVENT));
}
const seenKey = (id: string) => `dione-buddy-seen:${id}`;

function seen(id: string) {
  try {
    return sessionStorage.getItem(seenKey(id)) === "1";
  } catch {
    return false;
  }
}

function markSeen(id: string) {
  try {
    sessionStorage.setItem(seenKey(id), "1");
  } catch {}
}

const OFFLINE_NOTE: Record<string, string> = {
  "no-model": "(I'm using my built-in notes because no model is set up yet. Add one in **API & Models** and I can answer anything.)",
  unauthorized: "(I'm using my built-in notes until you sign in.)",
};

function inline(text: string, keyBase: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={`${keyBase}-${i}`} className="font-semibold text-white">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={`${keyBase}-${i}`} className="rounded bg-white/10 px-1 py-px font-mono text-[11px] text-violet-100">{part.slice(1, -1)}</code>;
    return <span key={`${keyBase}-${i}`}>{part}</span>;
  });
}

function RichText({ text, actions, onAction }: { text: string; actions: HelpContext["actions"]; onAction?: (id: string) => void }) {
  const links: Array<{ id: string; label: string }> = [];
  const body = text.replace(/\[\[open:([\w-]+)\]\]/g, (_, id: string) => {
    const action = actions?.find((a) => a.id === id);
    if (action && !links.some((l) => l.id === id)) links.push(action);
    return "";
  }).replace(/[ \t]+\n/g, "\n").trim();
  const lines = body.split("\n");
  return (
    <div className="space-y-1.5">
      {lines.map((line, i) => {
        const item = line.match(/^\s*(?:(\d+)[.)]|[-*•])\s+(.*)$/);
        if (item) {
          return (
            <div key={i} className="flex gap-2">
              <span className="mt-px shrink-0 text-violet-300">{item[1] ? `${item[1]}.` : "•"}</span>
              <span>{inline(item[2], `l${i}`)}</span>
            </div>
          );
        }
        return line.trim() ? <p key={i}>{inline(line, `p${i}`)}</p> : <div key={i} className="h-1" />;
      })}
      {links.length > 0 && onAction && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {links.map((link) => (
            <button key={link.id} type="button" onClick={() => onAction(link.id)} className="inline-flex items-center gap-1 rounded-lg border border-violet-400/30 bg-violet-500/15 px-2.5 py-1 text-[11px] font-medium text-violet-100 transition hover:bg-violet-500/25">
              Open {link.label} <ArrowRight className="h-3 w-3" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Dione as a floating friend: she drifts in the corner, follows the pointer with her eyes, says hello
 * about whatever the user is looking at, and answers questions about it.
 */
const DOCKS = {
  corner: { wrap: "bottom-4 right-4 sm:bottom-5 sm:right-5", tab: "bottom-24", orb: 76 },
  chat: { wrap: "bottom-[5.75rem] right-3 sm:bottom-20 sm:right-6", tab: "bottom-28", orb: 72 },
  // Slide the buddy into the chat pane when the workspace takes the right side.
  "chat-workspace": { wrap: "bottom-[5.75rem] right-3 sm:bottom-20 sm:right-[380px]", tab: "bottom-28", orb: 72 },
} as const;

export function DioneBuddy({
  context,
  nudge,
  onAction,
  localOnly = false,
  mood,
  moodLabel,
  starters: starterOverride,
  greeting,
  placeholder = "Ask Dione about this screen…",
  dock = "corner",
  movable = false,
  panelTop,
  badge,
  away,
  companion = false,
  onActivate,
}: {
  context: HelpContext;
  nudge?: BuddyNudge | null;
  onAction?: (id: string) => void;
  /** Answer only from the built-in guide, e.g. before sign-in when the model route is unavailable. */
  localOnly?: boolean;
  /** What Dione is doing elsewhere on the page (e.g. writing a chat reply); drives the orb while the panel is closed. */
  mood?: AvatarState;
  /** A few words shown beside the orb while `mood` is active. */
  moodLabel?: string;
  starters?: string[];
  greeting?: string;
  placeholder?: string;
  dock?: keyof typeof DOCKS;
  /** Let the user drag the orb out of the way; a tap still opens the panel. */
  movable?: boolean;
  /** Live content shown above the conversation in the open panel; `close` hides the panel. */
  panelTop?: (close: () => void) => ReactNode;
  /** A count on the orb: things running ("work") or things that need a look ("alert"). */
  badge?: { count: number; tone: "work" | "alert" } | null;
  /** While set, Dione flies into the element with this id and a pill offers to jump there. */
  away?: { targetId: string; label: string } | null;
  /** Chat presence: no ask panel. A click runs `onActivate` (open actions) instead. */
  companion?: boolean;
  onActivate?: () => void;
}) {
  const place = DOCKS[dock];
  const hiddenSnapshot = useSyncExternalStore(subscribeHidden, readHidden, () => null);
  const mounted = hiddenSnapshot !== null;
  const hidden = hiddenSnapshot === true;
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [input, setInput] = useState("");
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState<"idle" | "thinking" | "streaming">("idle");
  const [happy, setHappy] = useState(false);
  const [bubble, setBubble] = useState<{ text: string; ask?: string; cta?: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const dragRef = useRef<{ pointerId: number; x: number; y: number; startX: number; startY: number; moved: boolean } | null>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const orbRef = useRef<HTMLDivElement | null>(null);
  const flightRef = useRef<{ targetId: string | null; animation: Animation | null }>({ targetId: null, animation: null });
  const contextRef = useRef(context);
  useEffect(() => {
    contextRef.current = context;
  }, [context]);

  const { page, topic } = useMemo(() => guideTopic(context), [context]);
  const starters = useMemo(() => starterOverride ?? [...(topic?.starters ?? []), "I'm confused. What should I do first?"].slice(0, 4), [starterOverride, topic]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const showBubble = useCallback((id: string, text: string, ask?: string, ms = 9000, cta?: string) => {
    if (seen(id)) return;
    markSeen(id);
    setBubble({ text, ask, cta });
    window.setTimeout(() => setBubble((current) => (current?.text === text ? null : current)), ms);
  }, []);

  const hasNudge = Boolean(nudge);
  useEffect(() => {
    if (companion || !mounted || hidden || open || !topic || hasNudge) return;
    const timer = window.setTimeout(() => showBubble(`${context.page}:${topic.id}`, topic.hint, topic.starters[0]), 2200);
    return () => window.clearTimeout(timer);
  }, [companion, mounted, hidden, open, topic, hasNudge, context.page, showBubble]);

  useEffect(() => {
    if (!nudge || !mounted || hidden || open) return;
    const timer = window.setTimeout(() => showBubble(`nudge:${nudge.id}`, nudge.text, nudge.ask, 14000, nudge.cta), 400);
    return () => window.clearTimeout(timer);
  }, [nudge, mounted, hidden, open, showBubble]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [entries]);

  const celebrate = useCallback(() => {
    setHappy(true);
    window.setTimeout(() => setHappy(false), 2200);
  }, []);

  const typeOut = useCallback(async (text: string, signal: AbortSignal) => {
    setBusy("streaming");
    const step = Math.max(2, Math.ceil(text.length / 90));
    for (let i = step; i < text.length + step; i += step) {
      if (signal.aborted) return;
      const slice = text.slice(0, i);
      setEntries((prev) => prev.map((e, idx) => (idx === prev.length - 1 ? { ...e, content: slice } : e)));
      await new Promise((r) => setTimeout(r, 14));
    }
  }, []);

  const ask = useCallback(async (raw: string) => {
    const question = raw.trim();
    if (!question || busy !== "idle") return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const history = entries.filter((e) => !e.pending && e.content).map(({ role, content }) => ({ role, content }));
    setEntries((prev) => [...prev, { role: "user", content: question }, { role: "assistant", content: "", pending: true }]);
    setInput("");
    setBubble(null);
    setBusy("thinking");
    const finish = (patch: Partial<ChatEntry>) => setEntries((prev) => prev.map((e, idx) => (idx === prev.length - 1 ? { ...e, ...patch, pending: false } : e)));
    const offline = async (reason: string) => {
      const note = OFFLINE_NOTE[reason] ?? "(I couldn't reach my model just now, so here's what my built-in notes say.)";
      const text = `${localAnswer(question, contextRef.current)}\n\n${note}`;
      await typeOut(text, controller.signal);
      finish({ content: text, offline: true });
    };
    if (localOnly) {
      await new Promise((r) => setTimeout(r, 420));
      if (!controller.signal.aborted) {
        await offline("unauthorized");
        celebrate();
      }
      if (abortRef.current === controller) setBusy("idle");
      return;
    }
    try {
      const response = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, context: contextRef.current, history }),
        signal: controller.signal,
      });
      if (response.status === 401) await offline("unauthorized");
      else if (!response.ok || !response.body) {
        const data = (await response.json().catch(() => ({}))) as { reason?: string };
        await offline(data.reason ?? "unreachable");
      } else {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let text = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
          if (text) setBusy("streaming");
          setEntries((prev) => prev.map((e, idx) => (idx === prev.length - 1 ? { ...e, content: text } : e)));
        }
        if (text.trim()) finish({ content: text });
        else await offline("empty");
      }
      if (!controller.signal.aborted) celebrate();
    } catch {
      if (!controller.signal.aborted) await offline("unreachable");
    } finally {
      if (abortRef.current === controller) setBusy("idle");
    }
  }, [busy, entries, typeOut, celebrate, localOnly]);

  const openPanel = useCallback((question?: string) => {
    if (companion) {
      setBubble(null);
      onActivate?.();
      return;
    }
    setOpen(true);
    setBubble(null);
    if (question) void ask(question);
    else if (!panelTop) window.setTimeout(() => inputRef.current?.focus(), 60);
  }, [ask, companion, onActivate, panelTop]);

  const awayTarget = away?.targetId ?? null;
  // Fly the orb into the target (and back) with WAAPI so the trip stays on the compositor.
  useEffect(() => {
    const orb = orbRef.current;
    const flight = flightRef.current;
    const previous = flight.targetId;
    flight.targetId = awayTarget;
    if (!orb || previous === awayTarget) return;
    flight.animation?.cancel();
    flight.animation = null;
    const targetId = awayTarget ?? previous;
    const target = targetId ? document.getElementById(targetId) : null;
    const home = orb.getBoundingClientRect();
    const there = target?.getBoundingClientRect();
    const visible = there && there.width > 0 && there.bottom > 0 && there.top < window.innerHeight;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!visible || reduce) {
      flight.animation = orb.animate([{ opacity: awayTarget ? 1 : 0 }, { opacity: awayTarget ? 0 : 1 }], { duration: reduce ? 1 : 260, fill: awayTarget ? "forwards" : "none" });
      return;
    }
    const dx = there.left + there.width / 2 - (home.left + home.width / 2);
    const dy = there.top + there.height / 2 - (home.top + home.height / 2);
    const scale = Math.max(0.3, Math.min(1, there.width / home.width));
    const frames: Keyframe[] = [
      { transform: "none", opacity: 1 },
      { transform: `translate(${dx * 0.55}px, ${dy * 0.45 - 70}px) scale(${(1 + scale) / 2}) rotate(-12deg)`, opacity: 1, offset: 0.55 },
      { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 0 },
    ];
    flight.animation = orb.animate(awayTarget ? frames : [...frames].reverse(), { duration: 720, easing: "cubic-bezier(.45,0,.2,1)", fill: awayTarget ? "forwards" : "none" });
  }, [awayTarget]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement | null)?.tagName ?? "") || (event.target as HTMLElement | null)?.isContentEditable;
      if (event.key === "Escape" && open) setOpen(false);
      else if (event.key === "?" && !typing && !hidden) {
        event.preventDefault();
        if (open) setOpen(false);
        else openPanel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, hidden, openPanel]);

  const hide = () => {
    setOpen(false);
    setBubble(null);
    writeHidden(true);
  };
  const unhide = () => {
    writeHidden(false);
    openPanel();
  };

  const avatarState: AvatarState = busy === "thinking" ? "thinking" : busy === "streaming" ? "streaming" : happy ? "happy" : focused || input ? "listening" : "idle";
  const status = busy === "thinking" ? "Working out a helpful answer" : busy === "streaming" ? "Writing back to you" : happy ? "Ready when you are" : focused ? "Listening to you" : `Here with you · ${topic?.title ?? page?.title ?? "Dione"}`;

  const working = Boolean(mood && mood !== "idle" && mood !== "happy");
  const shownBubble: { text: string; ask?: string; cta?: string } | null = away ? null : working && moodLabel ? { text: moodLabel } : bubble;

  if (!mounted) return null;

  if (hidden) {
    return (
      <button
        type="button"
        onClick={unhide}
        aria-label="Bring Dione back"
        className={`fixed ${place.tab} right-0 z-40 flex items-center gap-1.5 rounded-l-2xl border border-r-0 border-violet-400/30 bg-[#0d0d16]/90 py-1.5 pl-1.5 pr-2 text-[11px] text-violet-100 shadow-xl backdrop-blur-xl transition hover:pr-3`}
      >
        <DioneAvatar size={24} alive={false} /> Dione
      </button>
    );
  }

  return (
    <div
      data-active={working ? "true" : undefined}
      style={movable && (offset.x || offset.y) ? { transform: `translate(${offset.x}px, ${offset.y}px)` } : undefined}
      className={`dione-buddy-dock pointer-events-none fixed ${place.wrap} z-40 flex flex-col items-end gap-2.5`}
    >
      {open && !companion && (
        <section
          role="dialog"
          aria-label="Ask Dione"
          className="dione-buddy-panel pointer-events-auto flex h-[min(560px,72dvh)] w-[min(380px,calc(100vw-24px))] flex-col overflow-hidden rounded-3xl border border-violet-300/20 bg-[#0c0b14]/95 shadow-[0_30px_80px_-20px_rgba(124,58,237,.55)] backdrop-blur-2xl"
        >
          <header className="relative flex items-center gap-3 border-b border-white/10 bg-gradient-to-r from-violet-600/20 via-fuchsia-500/10 to-cyan-400/10 px-4 py-3">
            <DioneAvatar state={avatarState} size={44} alive />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white">Dione</p>
              <p aria-live="polite" className="truncate text-[11px] text-violet-200/80">{status}</p>
            </div>
            <button type="button" onClick={hide} title="Hide Dione (bring her back from the tab on the right)" aria-label="Hide Dione" className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white">
              <EyeOff className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white">
              <ChevronDown className="h-4 w-4" />
            </button>
          </header>

          <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4 text-[12.5px] leading-relaxed text-zinc-200">
            {panelTop?.(() => setOpen(false))}
            <div className="dione-buddy-msg rounded-2xl rounded-tl-md border border-white/10 bg-white/[.04] px-3.5 py-2.5">
              {greeting ? (
                <p>{greeting}</p>
              ) : (
                <>
                  <p>
                    Hi! I&apos;m right here with you{topic ? <> on <strong className="text-white">{topic.title}</strong></> : null}. {topic?.what ?? page?.intro ?? "Ask me anything about this screen."}
                  </p>
                  <p className="mt-1.5 text-zinc-400">Ask me what anything means, or tell me what you want to do.</p>
                </>
              )}
            </div>
            {!entries.length && (
              <div className="flex flex-wrap gap-1.5">
                {starters.map((s) => (
                  <button key={s} type="button" onClick={() => void ask(s)} className="dione-buddy-msg rounded-xl border border-violet-400/25 bg-violet-500/10 px-2.5 py-1.5 text-left text-[11.5px] text-violet-100 transition hover:-translate-y-px hover:bg-violet-500/20">
                    {s}
                  </button>
                ))}
              </div>
            )}
            {entries.map((entry, i) =>
              entry.role === "user" ? (
                <div key={i} className="dione-buddy-msg ml-8 rounded-2xl rounded-tr-md bg-gradient-to-br from-violet-600 to-fuchsia-600 px-3.5 py-2 text-white shadow-lg shadow-violet-900/30">
                  {entry.content}
                </div>
              ) : (
                <div key={i} className="dione-buddy-msg mr-4 flex gap-2">
                  <span className="mt-0.5 shrink-0"><DioneAvatar size={22} state={entry.pending ? (entry.content ? "streaming" : "thinking") : "idle"} alive={false} /></span>
                  <div className={`min-w-0 flex-1 rounded-2xl rounded-tl-md border px-3.5 py-2.5 ${entry.offline ? "border-amber-300/15 bg-amber-500/[.05]" : "border-white/10 bg-white/[.04]"}`}>
                    {entry.content ? (
                      <div className={entry.pending ? "dione-buddy-caret" : undefined}>
                        <RichText text={entry.content} actions={context.actions} onAction={onAction} />
                      </div>
                    ) : (
                      <span className="inline-flex items-center gap-1 py-1" aria-label="Dione is thinking">
                        {[0, 1, 2].map((d) => <span key={d} className="h-1.5 w-1.5 animate-bounce rounded-full bg-violet-300" style={{ animationDelay: `${d * 0.15}s` }} />)}
                      </span>
                    )}
                  </div>
                </div>
              ),
            )}
            {entries.length > 0 && busy === "idle" && (
              <div className="flex flex-wrap gap-1.5 pl-7">
                {starters.filter((s) => !entries.some((e) => e.content === s)).slice(0, 2).map((s) => (
                  <button key={s} type="button" onClick={() => void ask(s)} className="rounded-xl border border-white/10 bg-white/[.03] px-2.5 py-1 text-[11px] text-zinc-300 transition hover:bg-white/10 hover:text-white">
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          <form
            className="border-t border-white/10 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void ask(input);
            }}
          >
            <div className={`flex items-end gap-2 rounded-2xl border bg-black/30 p-1.5 pl-3 transition ${focused ? "border-cyan-300/40 shadow-[0_0_0_3px_rgba(103,232,249,.08)]" : "border-white/10"}`}>
              <textarea
                ref={inputRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void ask(input);
                  }
                }}
                placeholder={placeholder}
                aria-label="Ask Dione"
                className="max-h-24 min-h-[28px] flex-1 resize-none bg-transparent py-1 text-[12.5px] text-white placeholder:text-zinc-500 outline-none"
              />
              <button type="submit" disabled={!input.trim() || busy !== "idle"} aria-label="Send" className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white shadow-lg shadow-violet-900/40 transition hover:brightness-110 disabled:opacity-35">
                <ArrowUp className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1.5 px-1 text-[10px] text-zinc-600">Press <kbd className="rounded border border-white/10 px-1">?</kbd> anywhere to call me, Esc to close.</p>
          </form>
        </section>
      )}

      {!open && away && (
        <div className="dione-buddy-bubble dione-buddy-away-pill pointer-events-auto mr-1 inline-flex items-center overflow-hidden rounded-full border border-violet-300/25 bg-[#100e1c]/92 text-[11px] font-medium text-violet-100 shadow-[0_8px_28px_-10px_rgba(124,58,237,.65)] backdrop-blur-xl">
          <button
            type="button"
            onClick={() => document.getElementById(away.targetId)?.scrollIntoView({ behavior: "smooth", block: "center" })}
            className="inline-flex items-center gap-1.5 py-1.5 pl-3 pr-2 transition hover:bg-white/10"
          >
            <ArrowDownToLine className="h-3.5 w-3.5 text-violet-300" /> {away.label}
          </button>
          <button type="button" onClick={() => openPanel()} aria-label="Open Dione" title="Open Dione" className="border-l border-white/10 py-1 pl-1.5 pr-2 transition hover:bg-white/10">
            <DioneAvatar size={18} alive={false} animated={false} />
          </button>
        </div>
      )}

      {!open && shownBubble && (
        <div aria-live={working ? "polite" : undefined} className={`dione-buddy-bubble pointer-events-auto relative mr-2 max-w-[min(300px,calc(100vw-100px))] rounded-[20px] rounded-br-md border border-violet-300/25 bg-gradient-to-br from-[#21183b]/[.98] to-[#101522]/[.98] px-4 py-3 text-[12.5px] leading-relaxed text-zinc-100 shadow-[0_12px_40px_-12px_rgba(124,58,237,.6)] backdrop-blur-xl ${working ? "dione-buddy-speaking" : ""}`}>
          {working ? <span aria-hidden="true" className="mr-2 inline-flex translate-y-0.5 gap-1">{[0, 1, 2].map((d) => <i key={d} className="dione-buddy-think-dot" style={{ animationDelay: `${d * 160}ms` }} />)}</span> : <button type="button" onClick={() => setBubble(null)} aria-label="Dismiss" className="absolute right-1.5 top-1.5 rounded p-0.5 text-zinc-500 hover:text-white"><X className="h-3 w-3" /></button>}
          <span className="pr-3">{shownBubble.text}</span>
          {(shownBubble.ask || shownBubble.cta) && (
            <button type="button" onClick={() => openPanel(shownBubble.ask)} className="mt-2 flex items-center gap-1 rounded-lg bg-violet-500/20 px-2 py-1 text-[11px] font-medium text-violet-100 transition hover:bg-violet-500/30">
              <Sparkles className="h-3 w-3" /> {shownBubble.ask ?? shownBubble.cta}
            </button>
          )}
          <span aria-hidden="true" className="absolute -bottom-1.5 right-5 h-3 w-3 rotate-45 border-b border-r border-violet-300/25 bg-[#13111f]" />
        </div>
      )}

      <div
        ref={orbRef}
        title={companion ? "Dione's actions (drag to move her)" : movable ? "Ask Dione (drag to move her)" : "Ask Dione for help"}
        onPointerDown={movable ? (event) => {
          dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, startX: offset.x, startY: offset.y, moved: false };
        } : undefined}
        onPointerMove={movable ? (event) => {
          const drag = dragRef.current;
          if (!drag || drag.pointerId !== event.pointerId) return;
          if (!drag.moved) {
            if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
            drag.moved = true;
            // Capturing redirects the eventual click to this wrapper, so a drag never opens the panel.
            event.currentTarget.setPointerCapture(event.pointerId);
          }
          const rect = event.currentTarget.getBoundingClientRect();
          const x = drag.startX + event.clientX - drag.x;
          const y = drag.startY + event.clientY - drag.y;
          setOffset({
            x: Math.max(-rect.left + offset.x, Math.min(window.innerWidth - rect.right + offset.x, x)),
            y: Math.max(-rect.top + offset.y, Math.min(window.innerHeight - rect.bottom + offset.y, y)),
          });
        } : undefined}
        onPointerUp={movable ? () => { dragRef.current = null; } : undefined}
        onPointerCancel={movable ? () => { dragRef.current = null; } : undefined}
        style={{ width: place.orb + 4, height: place.orb + 4, touchAction: movable ? "none" : undefined }}
        className={`dione-buddy-enter group relative grid place-items-center rounded-full ${away ? "pointer-events-none" : "pointer-events-auto"} ${movable ? "cursor-grab active:cursor-grabbing" : ""}`}
      >
        <span aria-hidden="true" className="dione-buddy-glow absolute inset-1 rounded-full bg-[radial-gradient(circle,rgba(168,140,255,.42),rgba(56,189,248,.12)_55%,transparent_70%)] blur-md" />
        {shownBubble && !open && !working && <span aria-hidden="true" className="dione-buddy-ping absolute inset-2 rounded-full border-2 border-violet-300/60" />}
        <span className="dione-buddy-orb relative z-10 transition-transform duration-300 group-hover:scale-105 group-active:scale-95">
          <DioneAvatar state={open ? avatarState : mood && mood !== "idle" ? mood : shownBubble ? "listening" : happy ? "happy" : "idle"} size={place.orb} alive />
        </span>
        <button type="button" onClick={() => (open ? setOpen(false) : openPanel())} aria-label={companion ? "Open Dione's actions" : open ? "Close Dione" : "Ask Dione for help"} aria-expanded={companion ? undefined : open} className="absolute inset-0 z-20 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-violet-400" />
        {badge && badge.count > 0 && !open && !away && (
          <span aria-label={badge.tone === "alert" ? `${badge.count} things to look at` : `${badge.count} running`} className={`pointer-events-none absolute right-0.5 top-0.5 z-30 grid h-5 min-w-5 place-items-center rounded-full px-1 text-[10px] font-bold tabular-nums shadow-lg ring-2 ring-[#0c0b14] ${badge.tone === "alert" ? "bg-amber-400 text-amber-950" : "bg-violet-400 text-violet-950"}`}>
            {badge.count}
          </span>
        )}
      </div>
    </div>
  );
}
