import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { truncateSessionFromMessage, truncateSessionMessages } from "@/lib/ai/memory";

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { sessionId?: string; keepCount?: number; fromMessageId?: number };
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  if (!sessionId) return NextResponse.json({ ok: false, error: "Invalid sessionId" }, { status: 400 });

  if (typeof body.fromMessageId === "number" && Number.isSafeInteger(body.fromMessageId) && body.fromMessageId > 0) {
    const deleted = truncateSessionFromMessage(user.id, sessionId, body.fromMessageId);
    if (deleted < 0) return NextResponse.json({ ok: false, error: "Message not found in this conversation" }, { status: 404 });
    return NextResponse.json({ ok: true, deleted });
  }

  const keepCount = typeof body.keepCount === "number" && Number.isFinite(body.keepCount) ? Math.max(0, Math.floor(body.keepCount)) : -1;
  if (keepCount < 0) {
    return NextResponse.json({ ok: false, error: "Invalid keepCount or fromMessageId" }, { status: 400 });
  }
  const deleted = truncateSessionMessages(user.id, sessionId, keepCount);
  return NextResponse.json({ ok: true, deleted });
}
