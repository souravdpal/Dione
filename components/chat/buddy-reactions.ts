import type { BuddyNudge } from "@/components/brand/DioneBuddy";
import type { Message } from "./types";

const pick = <T,>(items: T[], seed: number) => items[Math.abs(seed) % items.length];

/** A short, friendly remark from the floating Dione after a chat reply lands, or null to stay quiet. */
export function reactToReply(message: Message, replyCount: number): BuddyNudge | null {
  const text = message.content.trim();
  if (!text || text === "Stopped by you.") return null;
  const id = `reply:${message.id}`;
  const seed = message.id.length + replyCount;

  if (/^(sorry|error|i couldn't|i could not|i can't|i cannot|unfortunately)\b/i.test(text)) {
    return { id, text: pick(["Hmm, that one hit a wall. Want me to figure out what to try instead?", "Oof, that didn't quite land. Let's fix it together?"], seed), ask: "That didn't work out. What should I try instead?" };
  }
  if (/```/.test(text)) {
    return { id, text: pick(["Ooh, code! Want me to walk you through it, line by line?", "Fresh code! I can explain any part that looks confusing."], seed), ask: "Walk me through the code in your last reply step by step." };
  }
  const tools = (message.activityFeed ?? []).filter((entry) => entry.kind === "tool").length;
  if (tools >= 3) {
    return { id, text: `That took ${tools} tools behind the scenes! Want a quick recap of what I did?`, ask: "Recap what you did to answer that, step by step." };
  }
  if ((message.searches ?? []).some((search) => search.results.length > 0)) {
    return { id, text: "I dug up a few sources there. Want me to tell you which ones I trust most?", ask: "Which of those sources are the most reliable, and why?" };
  }
  if (text.length > 1600) {
    return { id, text: pick(["Phew, that was a long one! Want the 3-line version?", "Lots to read there. Shall I squeeze it into a few bullets?"], seed), ask: "Summarize your last reply in 3 short bullet points." };
  }
  if (replyCount % 3 === 0) {
    return { id, text: pick(["We're on a roll! Want an idea for what to ask next?", "This is fun. Need a nudge for where to go from here?", "I can look back over this whole chat and spot anything we missed."], seed), ask: pick(["What's a good next question to ask here?", "Did we miss anything important in this chat?"], seed) };
  }
  return null;
}
