import { useEffect, useState } from "react";
"use client";

import React from "react";
import { Bot, Code2, Radio, Sparkles, Swords } from "lucide-react";
import { DioneAvatar } from "@/components/brand/DioneAvatar";
import { CHAT_MODES, ChatMode } from "./types";

function getModeIcon(mode: ChatMode) {
  switch (mode) {
    case "rp":
      return Sparkles;
    case "coding":
      return Code2;
    case "agentic":
      return Bot;
    case "live":
      return Radio;
    case "chess":
      return Swords;
  }
}

interface EmptyStateProps {
  activeMode: ChatMode;
  onSelectMode: (mode: ChatMode) => void;
}

function timeGreeting(): string {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Hey, good afternoon";
  if (hour >= 17 && hour < 22) return "Good evening";
  return "Still up? I'm here";
}

export function EmptyState({ activeMode, onSelectMode }: EmptyStateProps) {
  const currentMode = CHAT_MODES.find((m) => m.id === activeMode) ?? CHAT_MODES[0];
  const [greeting, setGreeting] = useState("Hey");
  useEffect(() => { setGreeting(timeGreeting()); }, []);

  return (
    <div className="response-stream-enter mx-auto flex max-w-2xl flex-col items-center justify-center py-8 sm:py-14 text-center">
      <div className="relative mb-5 flex h-28 w-28 items-center justify-center">
        <div className="absolute inset-2 rounded-full bg-violet-500/20 blur-2xl" />
        <DioneAvatar state="idle" size={96} />
      </div>
      <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
        {greeting}
      </h1>
      <p className="mt-2 max-w-md text-sm leading-6 text-zinc-500 dark:text-zinc-400">
        What&apos;s on your mind? We can talk, build something, listen to your music, or just hang out — right now we&apos;re in{" "}
        <span className="font-medium text-zinc-800 dark:text-zinc-100">
          {currentMode.label}
        </span>.
      </p>

      <div className="mt-7 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
        {CHAT_MODES.filter((item) => item.id !== "chess").map((item) => {
          const Icon = getModeIcon(item.id);
          const isCurrent = item.id === activeMode;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectMode(item.id)}
              className={`group flex items-start gap-3 rounded-2xl border p-3.5 text-left transition-all shadow-2xs ${
                isCurrent
                  ? "border-indigo-400 dark:border-indigo-500/60 bg-indigo-50/40 dark:bg-indigo-950/20"
                  : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 hover:border-zinc-300 dark:hover:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-900"
              }`}
            >
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${item.accentColor} text-white`}
              >
                <Icon className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    {item.label} Mode
                  </p>
                  <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                    {item.tagline}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 line-clamp-2">
                  {item.description}
                </p>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
