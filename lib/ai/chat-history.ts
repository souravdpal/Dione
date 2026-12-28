import type { Message } from "@/interface/chat";
import { getConversationMessages, getPlayerHistoryMap } from "@/lib/ai/memory";
import { getVisionFeedbackProfile, getVisionSearchesForMessage, visionResultsForChat } from "@/lib/ai/vision/store";

export interface ChatHistoryContext {
  playerHistory: ReturnType<typeof getPlayerHistoryMap>;
  savedImageIds: Set<string>;
}

export function chatHistoryContext(userId: number): ChatHistoryContext {
  return { playerHistory: getPlayerHistoryMap(userId), savedImageIds: getVisionFeedbackProfile(userId).savedIds };
}

/** Rebuilds the browser's message list for one conversation: text, files, tool steps, web results, and image galleries. */
export function loadChatMessages(userId: number, conversationId: string, context = chatHistoryContext(userId)): Message[] {
  return getConversationMessages(userId, conversationId).map((message) => {
    const imageSearches = getVisionSearchesForMessage(userId, conversationId, message.id).map((searchSession) =>
      visionResultsForChat(searchSession, context.savedImageIds)
    );
    const skillArtifacts = message.artifacts?.map((artifact) => {
      if (artifact.kind !== "player" || !artifact.sourceUrl) return artifact;
      const saved = context.playerHistory.get(artifact.sourceUrl);
      if (!saved) return artifact;
      return {
        ...artifact,
        ...(saved.title && saved.title !== "Video" ? { label: saved.title } : {}),
        ...(saved.quality ? { quality: saved.quality } : {}),
        ...(saved.resumeTime > 0 ? { resumeTime: saved.resumeTime } : {}),
        ...(saved.duration > 0 ? { duration: saved.duration } : {}),
      };
    });
    const searches = [...(message.meta?.webSearches ?? []), ...imageSearches];
    return {
      id: `${message.role}-${message.id}`,
      dbId: message.id,
      role: message.role,
      content: message.content,
      timestamp: new Date(`${message.created_at}Z`).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      ...(searches.length ? { searches } : {}),
      ...(skillArtifacts?.length ? { skillArtifacts } : {}),
      ...(message.meta?.activityFeed?.length ? { activityFeed: message.meta.activityFeed } : {}),
      ...(message.meta?.subagents?.length ? { subagents: message.meta.subagents } : {}),
      ...(message.meta?.interrupted ? { interrupted: true } : {}),
      ...(message.meta?.followUps?.length ? { followUps: message.meta.followUps } : {}),
      ...(message.meta?.contextUsage ? { contextUsage: message.meta.contextUsage } : {}),
    };
  });
}
