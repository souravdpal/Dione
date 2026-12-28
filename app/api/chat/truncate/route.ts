import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { truncateSessionMessages } from "@/lib/ai/memory";

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { sessionId?: string; keepCount?: number };
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  const keepCount = typeof body.keepCount === "number" && Number.isFinite(body.keepCount) ? Math.max(0, Math.floor(body.keepCount)) : -1;
  if (!sessionId || keepCount < 0) {
    return NextResponse.json({ ok: false, error: "Invalid sessionId or keepCount" }, { status: 400 });
  }
  const deleted = truncateSessionMessages(user.id, sessionId, keepCount);
  return NextResponse.json({ ok: true, deleted });
}
