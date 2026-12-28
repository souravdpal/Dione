import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { branchConversation } from "@/lib/ai/memory";
import { loadChatMessages } from "@/lib/ai/chat-history";
import { copyVisionSearchesToBranch } from "@/lib/ai/vision/store";

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { sessionId?: string; beforeMessageId?: number; title?: string };
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  const beforeMessageId = typeof body.beforeMessageId === "number" && Number.isSafeInteger(body.beforeMessageId) ? body.beforeMessageId : 0;
  if (!sessionId || beforeMessageId <= 0) {
    return NextResponse.json({ ok: false, error: "Invalid sessionId or beforeMessageId" }, { status: 400 });
  }
  const title = (typeof body.title === "string" ? body.title.trim() : "").slice(0, 120) || "Branched chat";
  const branch = branchConversation(user.id, sessionId, beforeMessageId, `session-${randomUUID()}`, title);
  if (!branch) return NextResponse.json({ ok: false, error: "Message not found in this conversation" }, { status: 404 });
  try {
    copyVisionSearchesToBranch(user.id, sessionId, branch.sessionId, branch.idMap);
  } catch { /* The branch is usable without its image galleries. */ }
  return NextResponse.json({
    ok: true,
    sessionId: branch.sessionId,
    title,
    mode: branch.mode,
    ...(branch.rpCharacterId ? { rpCharacterId: branch.rpCharacterId } : {}),
    messages: loadChatMessages(user.id, branch.sessionId),
  });
}
