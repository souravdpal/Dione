"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRightLeft, FolderDown, Loader2, Mic, Phone, PhoneOff, Settings2, Volume2 } from "lucide-react";
import type { ChatSettings } from "@/interface";
import { DioneAvatar, type AvatarState } from "@/components/brand/DioneAvatar";
import { DEFAULT_CHAT_SETTINGS, normalizeChatSettings } from "./types";
import { applyFontSettings, loadFontSettings } from "@/lib/font-settings";
import { speakText } from "./speech";
import { ai } from "./ai";
import { DownloadsLibraryModal } from "./DownloadsLibraryModal";

type ResultEvent = { results: ArrayLike<ArrayLike<{ transcript: string }>>; resultIndex: number };
type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: ResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type RecognitionConstructor = new () => Recognition;
type WindowWithSpeech = Window & { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };

type VoicePhase = "idle" | "listening" | "transcribing" | "thinking" | "tool" | "speaking";
type VoiceTurn = { id: string; role: "user" | "assistant"; text: string };

const THINKING_WORDS = ["Thinking…", "Crystallizing…", "Considering…", "Connecting ideas…", "Formulating…"];
const TOOL_WORDS = ["Working on it…", "Debugging…", "Searching…", "Cross-checking…", "Verifying…"];

function phaseToAvatarState(phase: VoicePhase): AvatarState {
  if (phase === "tool") return "tool";
  if (phase === "thinking" || phase === "transcribing") return "thinking";
  if (phase === "speaking" || phase === "listening") return "streaming";
  return "idle";
}

export function VoiceCall() {
  const [settings, setSettings] = useState<ChatSettings>(DEFAULT_CHAT_SETTINGS);
  const [active, setActive] = useState(false);
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [status, setStatus] = useState("Hey, I'm here whenever you want to talk");
  const [error, setError] = useState("");
  const [turns, setTurns] = useState<VoiceTurn[]>([]);
  const [activity, setActivity] = useState("");
  const [approvalNeeded, setApprovalNeeded] = useState("");
  const [recordingFallback, setRecordingFallback] = useState(false);
  const [allowCrossModeContext, setAllowCrossModeContext] = useState(true);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [wordIndex, setWordIndex] = useState(0);

  const recognitionRef = useRef<Recognition | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const activeRef = useRef(false);
  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const conversationId = useRef("");
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const busy = phase === "transcribing" || phase === "thinking" || phase === "tool" || phase === "speaking";
  const avatarState = phaseToAvatarState(phase);
  const hasConversation = turns.length > 0;

  const rotatingWord = useMemo(() => {
    const pool = phase === "tool" ? TOOL_WORDS : THINKING_WORDS;
    return pool[wordIndex % pool.length];
  }, [phase, wordIndex]);

  useEffect(() => {
    if (phase !== "thinking" && phase !== "tool") return;
    setWordIndex(0);
    const timer = window.setInterval(() => setWordIndex((i) => i + 1), 2400);
    return () => window.clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns, phase]);

  useEffect(() => {
    applyFontSettings(loadFontSettings());
    conversationId.current = `voice-${Date.now()}`;
    fetch("/api/settings", { cache: "no-store" })
      .then((r) => r.json())
      .then((data) => {
        if (data?.ok) setSettings(normalizeChatSettings(data.settings ?? data));
      })
      .catch(() => {});
    return () => {
      activeRef.current = false;
      abortRef.current?.abort();
      recognitionRef.current?.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      window.speechSynthesis?.cancel();
    };
  }, []);

  const stopSpeaking = () => {
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // ignore
    }
  };

  const sendTurn = async (spoken: string) => {
    const query = spoken.trim();
    if (!query || busyRef.current) return;
    setTurns((prev) => [...prev, { id: `u-${Date.now()}`, role: "user", text: query }]);
    setPhase("thinking");
    busyRef.current = true;
    setStatus("Thinking…");
    setActivity("");
    setApprovalNeeded("");
    setError("");
    stopSpeaking();

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const answer = await ai(
        query,
        "agentic",
        { id: conversationId.current, title: "Voice call" },
        allowCrossModeContext,
        (event) => {
          if (event.type === "status") {
            setStatus(event.message);
            if (!/\bfinished\b/i.test(event.message)) setActivity(event.message);
          } else if (event.type === "tool_start") {
            setPhase("tool");
            setActivity(event.label);
          } else if (event.type === "tool_result") {
            setActivity(event.label);
            setPhase("thinking");
          } else if (event.type === "assistant_progress") {
            setActivity(event.message);
          } else if (event.type === "permission_request") {
            setApprovalNeeded(event.title);
            setActivity("Approval needed in the chat workspace.");
          } else if (event.type === "task_state" && event.detail) {
            setActivity(event.detail);
          }
        },
        "This is a voice interaction, but handle it as a full agentic task: use the relevant tools and multi-step workflows (including player.search_downloads/play_download, music-videos, and image search when helpful), preserve task progress, and complete authorized actions. Keep spoken replies concise and conversational. If an interactive artifact or approval is needed, create it through the normal tools and tell the user they can review it in the chat workspace.",
        false,
        [],
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setTurns((prev) => [...prev, { id: `a-${Date.now()}`, role: "assistant", text: answer }]);
      setActivity("");
      setPhase("speaking");
      setStatus("Speaking…");
      await speakText(answer, settings);
      if (activeRef.current) {
        setPhase("listening");
        setStatus("Listening…");
      } else {
        setPhase("idle");
        setStatus("Ready when you are");
      }
    } catch (cause) {
      if (controller.signal.aborted) {
        setPhase(activeRef.current ? "listening" : "idle");
        setStatus(activeRef.current ? "Listening…" : "Call ended");
        setActivity("");
        return;
      }
      setError(cause instanceof Error ? cause.message : "Voice call failed.");
      setPhase(activeRef.current ? "listening" : "idle");
      setStatus("Something went wrong");
      setActivity("");
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      busyRef.current = false;
      if (activeRef.current && recognitionRef.current) {
        try {
          recognitionRef.current.start();
        } catch {
          /* already listening */
        }
      }
    }
  };

  const startFallbackRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      throw new Error("Live speech recognition is unavailable, and this browser cannot record audio.");
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    streamRef.current = stream;
    const recorder = new MediaRecorder(stream);
    recorderRef.current = recorder;
    chunksRef.current = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunksRef.current.push(event.data);
    };
    recorder.onstop = async () => {
      stream.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      setRecordingFallback(false);
      setPhase("transcribing");
      setStatus("Transcribing…");
      try {
        const form = new FormData();
        form.append("file", new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" }), "voice.webm");
        const response = await fetch("/api/audio/transcriptions", { method: "POST", body: form });
        const data = (await response.json()) as { text?: string; error?: string };
        if (!response.ok || !data.text) throw new Error(data.error || "Could not transcribe recording.");
        await sendTurn(data.text);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Transcription failed.");
        setPhase(activeRef.current ? "listening" : "idle");
        setStatus("Ready when you are");
      }
    };
    recorder.start();
    setRecordingFallback(true);
    setPhase("listening");
    setStatus("Recording — tap again to send");
  };

  const startCall = async () => {
    if (active) {
      activeRef.current = false;
      abortRef.current?.abort();
      stopSpeaking();
      setActive(false);
      setPhase("idle");
      recognitionRef.current?.stop();
      recognitionRef.current = null;
      if (recorderRef.current?.state === "recording") recorderRef.current.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      setRecordingFallback(false);
      setActivity("");
      setStatus("Call ended");
      return;
    }
    setError("");
    const speechWindow = window as WindowWithSpeech;
    const RecognitionAPI = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    try {
      activeRef.current = true;
      setActive(true);
      if (!RecognitionAPI) {
        await startFallbackRecording();
        return;
      }
      const recognition = new RecognitionAPI();
      recognition.continuous = true;
      recognition.interimResults = false;
      recognition.lang = "en-US";
      recognition.onresult = (event) => {
        const latest = event.results[event.results.length - 1]?.[0]?.transcript;
        if (latest?.trim()) {
          recognition.stop();
          void sendTurn(latest);
        }
      };
      recognition.onerror = (event) => {
        if (event.error !== "no-speech" && event.error !== "aborted") {
          setError(`Microphone recognition: ${event.error}`);
        }
      };
      recognition.onend = () => {
        if (activeRef.current && !busyRef.current && !recordingFallback) {
          try {
            recognition.start();
          } catch {
            /* restarted by a pending turn */
          }
        }
      };
      recognitionRef.current = recognition;
      recognition.start();
      setPhase("listening");
      setStatus("Listening…");
    } catch (cause) {
      activeRef.current = false;
      setActive(false);
      setPhase("idle");
      setError(cause instanceof Error ? cause.message : "Could not start the microphone.");
      setStatus("Ready when you are");
    }
  };

  const handleMic = async () => {
    if (phase === "speaking") {
      stopSpeaking();
      setPhase(active ? "listening" : "idle");
      setStatus(active ? "Listening…" : "Ready when you are");
      if (active && recognitionRef.current) {
        try {
          recognitionRef.current.start();
        } catch {
          // ignore
        }
      }
      return;
    }
    if (recordingFallback && recorderRef.current?.state === "recording") {
      recorderRef.current.stop();
      return;
    }
    if (active && recognitionRef.current) {
      recognitionRef.current.stop();
      return;
    }
    if (active && !recognitionRef.current) {
      setError("");
      try {
        await startFallbackRecording();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not start recording.");
      }
      return;
    }
    await startCall();
  };

  const displayStatus = phase === "thinking" || phase === "tool" ? rotatingWord : status;
  const showActivityPill = Boolean(activity) && (phase === "thinking" || phase === "tool" || phase === "transcribing");

  return (
    <main className="hina-canvas flex h-dvh w-full flex-col overflow-hidden text-zinc-900 dark:text-zinc-100">
      {/* Pinned top header */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-black/[0.06] px-4 backdrop-blur-md dark:border-white/[0.06] sm:px-8">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm text-zinc-600 transition hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to chat
        </Link>
        <div className="flex items-center gap-2">
          <DioneAvatar state={avatarState} size={22} />
          <span className="text-sm font-semibold">With Dione</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setDownloadsOpen(true)}
            title="Downloads Library"
            aria-label="Open downloads library"
            className="rounded-lg p-2 text-zinc-500 transition hover:bg-black/[0.05] hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/[0.08] dark:hover:text-white"
          >
            <FolderDown className="h-4 w-4" />
          </button>
          <Link
            href="/?settings=voice"
            title="Voice settings"
            className="rounded-lg p-2 text-zinc-500 transition hover:bg-black/[0.05] hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/[0.08] dark:hover:text-white"
          >
            <Settings2 className="h-4 w-4" />
          </Link>
        </div>
      </header>

      {/* Always-visible animated Dione Avatar stage */}
      <section
        className={`flex shrink-0 flex-col items-center justify-center px-5 text-center transition-all duration-300 ${
          hasConversation ? "gap-2.5 pt-5 pb-2" : "flex-1 gap-4 py-8"
        }`}
      >
        <div className={`relative flex items-center justify-center transition-all duration-300 ${hasConversation ? "h-28 w-28" : "h-44 w-44"}`}>
          <div
            className={`absolute inset-1 rounded-full blur-2xl transition-all duration-500 ${
              phase === "tool"
                ? "bg-emerald-500/25 scale-110"
                : phase === "thinking" || phase === "transcribing"
                  ? "bg-amber-400/25 scale-105"
                  : phase === "speaking" || phase === "listening"
                    ? "bg-violet-500/35 scale-110"
                    : "bg-violet-500/12"
            }`}
          />
          <DioneAvatar state={avatarState} size={hasConversation ? 104 : 156} />
        </div>

        <div>
          {!hasConversation && <h1 className="text-2xl font-semibold tracking-tight">Hey, talk to me</h1>}
          <div className={`${hasConversation ? "mt-0" : "mt-1.5"} flex h-6 items-center justify-center gap-2 text-sm`}>
            {phase === "thinking" || phase === "tool" ? (
              <>
                <span key={displayStatus} className="thinking-word-enter thinking-shimmer font-medium">
                  {displayStatus}
                </span>
                <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                  <span className="thinking-wave-dot h-1 w-1 rounded-full bg-violet-400" style={{ animationDelay: "0ms" }} />
                  <span className="thinking-wave-dot h-1 w-1 rounded-full bg-indigo-400" style={{ animationDelay: "160ms" }} />
                  <span className="thinking-wave-dot h-1 w-1 rounded-full bg-violet-300" style={{ animationDelay: "320ms" }} />
                </span>
              </>
            ) : (
              <p className={phase === "speaking" || phase === "listening" ? "font-medium text-violet-600 dark:text-violet-300" : "text-zinc-500 dark:text-zinc-400"}>
                {displayStatus}
              </p>
            )}
          </div>
        </div>

        {showActivityPill && (
          <p aria-live="polite" className="agent-note max-w-md truncate rounded-full border border-violet-500/20 bg-violet-500/10 px-3 py-1 text-[11px] text-violet-700 dark:text-violet-200">
            {activity}
          </p>
        )}

        {approvalNeeded && (
          <div role="status" className="max-w-lg rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/25 dark:text-amber-200">
            {approvalNeeded}{" "}
            <Link href={`/?conversation=${encodeURIComponent(conversationId.current)}`} className="ml-1 font-semibold underline underline-offset-2">
              Open chat to review
            </Link>
          </div>
        )}

        {error && (
          <div role="alert" className="max-w-lg rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/25 dark:text-rose-300">
            {error}
          </div>
        )}
      </section>

      {/* Scrollable, top-fading conversation history */}
      {hasConversation && (
        <section
          aria-label="Voice conversation transcript"
          className="chat-scroll mx-auto min-h-0 w-full max-w-2xl flex-1 overflow-y-auto px-4 pt-10 pb-4 sm:px-6"
          style={{
            WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, black 18%, black 100%)",
            maskImage: "linear-gradient(to bottom, transparent 0%, black 18%, black 100%)",
          }}
        >
          <div className="flex min-h-full flex-col justify-end gap-3">
            {turns.map((turn, idx) => {
              const isOlder = idx < turns.length - 4;
              return (
                <div
                  key={turn.id}
                  className={`response-stream-enter rounded-2xl border p-3.5 backdrop-blur-md transition-opacity duration-500 ${
                    turn.role === "user"
                      ? "ml-auto max-w-[85%] border-white/10 bg-white/[0.06] text-right"
                      : "mr-auto max-w-[92%] border-violet-400/20 bg-violet-500/[0.08] text-left"
                  } ${isOlder ? "opacity-55 hover:opacity-100" : "opacity-100"}`}
                >
                  <div className={`mb-1 text-[10px] font-semibold uppercase tracking-wider ${turn.role === "user" ? "text-zinc-400" : "text-violet-300"}`}>
                    {turn.role === "user" ? "You" : "Dione"}
                  </div>
                  <p className="whitespace-pre-wrap text-sm leading-6 text-zinc-800 dark:text-zinc-100">{turn.text}</p>
                </div>
              );
            })}
            <div ref={feedEndRef} />
          </div>
        </section>
      )}

      {/* Pinned bottom call dock */}
      <footer className="flex shrink-0 flex-col items-center gap-2.5 border-t border-black/[0.06] px-4 py-4 backdrop-blur-md dark:border-white/[0.06]">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void handleMic()}
            disabled={(phase === "thinking" || phase === "tool" || phase === "transcribing") && !recordingFallback}
            title={
              phase === "speaking"
                ? "Interrupt Dione"
                : recordingFallback
                  ? "Stop and transcribe"
                  : active
                    ? "Stop listening"
                    : "Start voice call"
            }
            className="flex h-13 w-13 items-center justify-center rounded-full bg-violet-600 text-white shadow-lg shadow-violet-600/30 transition hover:scale-105 hover:bg-violet-500 disabled:opacity-50"
          >
            {busy && phase !== "speaking" && !recordingFallback ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : recordingFallback || active ? (
              <Mic className="h-5 w-5" />
            ) : (
              <Phone className="h-5 w-5" />
            )}
          </button>

          {active && (
            <button
              type="button"
              onClick={() => void startCall()}
              title="End call"
              className="flex h-11 w-11 items-center justify-center rounded-full bg-rose-600 text-white shadow-md transition hover:scale-105 hover:bg-rose-500"
            >
              <PhoneOff className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setAllowCrossModeContext((v) => !v)}
            aria-pressed={allowCrossModeContext}
            title={
              allowCrossModeContext
                ? "Cross-mode memory is ON (click to restrict to agentic only)"
                : "Cross-mode memory is OFF (agentic only — click to allow)"
            }
            className={`flex h-11 w-11 items-center justify-center rounded-full border transition ${
              allowCrossModeContext
                ? "border-violet-400/40 bg-violet-500/20 text-violet-600 dark:text-violet-200"
                : "border-zinc-200 bg-white/5 text-zinc-400 hover:text-zinc-200 dark:border-zinc-700"
            }`}
          >
            <ArrowRightLeft className="h-4 w-4" />
          </button>

          {settings.speechProvider === "browser" && (
            <span className="flex h-11 w-11 items-center justify-center rounded-full border border-zinc-200 text-zinc-500 dark:border-zinc-700">
              <Volume2 className="h-4 w-4" />
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-zinc-400">
          <span>
            Voice: {settings.speechProvider === "kokoro" ? `Local Kokoro · ${settings.speechQuality}` : settings.speechProvider === "browser" ? "Device voice" : "API voice"} · {settings.speechVoice}
          </span>
          {hasConversation && (
            <Link
              href={`/?conversation=${encodeURIComponent(conversationId.current)}`}
              className="font-medium text-violet-500 underline underline-offset-2 hover:text-violet-400 dark:text-violet-300"
            >
              Open in chat
            </Link>
          )}
        </div>
      </footer>

      <DownloadsLibraryModal
        open={downloadsOpen}
        onClose={() => setDownloadsOpen(false)}
        onReopen={() => setDownloadsOpen(true)}
      />
    </main>
  );
}
