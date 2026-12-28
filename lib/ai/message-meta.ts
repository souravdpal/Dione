import type { ChatActivityFeedItem, ChatContextUsage, ChatMessageMeta, ChatSearchResults, ChatStreamEvent, ChatSubagentRun } from "@/interface/chat";
import { applySubagentEvent, isSubagentEvent, settleSubagentRuns } from "@/lib/ai/agents/runs";

const MAX_FEED_ITEMS = 60;

/**
 * Mirrors the browser's activity feed on the server so a reply's tool steps and
 * web results survive a refresh, including replies that were interrupted.
 */
export function createMessageMetaTracker() {
  const feed: ChatActivityFeedItem[] = [];
  const webSearches: ChatSearchResults[] = [];
  let subagents: ChatSubagentRun[] = [];
  let contextUsage: ChatContextUsage | undefined;
  let followUps: string[] = [];

  const track = (event: ChatStreamEvent) => {
    if (isSubagentEvent(event)) {
      subagents = applySubagentEvent(subagents, event);
      return;
    }
    if (event.type === "context_usage") {
      contextUsage = { usedTokens: event.usedTokens, windowTokens: event.windowTokens, peakTokens: event.peakTokens, source: event.source, windowSource: event.windowSource, model: event.model };
      return;
    }
    if (event.type === "follow_ups") {
      followUps = event.items;
      return;
    }
    if (event.type === "tool_start") {
      const existing = feed.findIndex((item) => item.id === event.id);
      const item: ChatActivityFeedItem = { id: event.id, kind: "tool", tool: event.tool, label: event.label, status: "running", startedAt: Date.now() };
      if (existing >= 0) feed[existing] = item;
      else feed.push(item);
    } else if (event.type === "tool_result") {
      const existing = feed.findIndex((item) => item.id === event.id);
      const startedAt = existing >= 0 ? feed[existing].startedAt : undefined;
      const item: ChatActivityFeedItem = {
        id: event.id,
        kind: "tool",
        tool: event.tool,
        label: event.label,
        status: event.status,
        ...(startedAt ? { startedAt, elapsedMs: Math.max(0, Date.now() - startedAt) } : {}),
      };
      if (existing >= 0) feed[existing] = item;
      else feed.push(item);
      if (event.search?.kind === "web" && event.search.results.length) {
        const search = event.search;
        const duplicate = webSearches.findIndex((item) => item.query === search.query);
        if (duplicate >= 0) webSearches.splice(duplicate, 1);
        webSearches.push(search);
      }
    } else if (event.type === "assistant_progress") {
      feed.push({ id: `progress-${feed.length}-${Date.now()}`, kind: "progress", label: event.message });
    }
    if (feed.length > MAX_FEED_ITEMS) feed.splice(0, feed.length - MAX_FEED_ITEMS);
  };

  /** Running steps become complete (finished reply) or error (interrupted reply) so nothing spins forever after reload. */
  const snapshot = (interrupted = false): ChatMessageMeta => ({
    ...(feed.length ? {
      activityFeed: feed.map((item) => item.status === "running" ? { ...item, status: interrupted ? "error" as const : "complete" as const } : item),
    } : {}),
    ...(webSearches.length ? { webSearches: [...webSearches] } : {}),
    ...(subagents.length ? { subagents: settleSubagentRuns(subagents, interrupted) } : {}),
    ...(interrupted ? { interrupted: true } : {}),
    ...(contextUsage ? { contextUsage } : {}),
    ...(followUps.length ? { followUps } : {}),
  });

  const usedTools = () => feed.some((item) => item.kind === "tool") || subagents.length > 0;

  return { track, snapshot, usedTools };
}
