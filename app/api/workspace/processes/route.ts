import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { listWorkspaceProcesses, stopWorkspaceProcess, workspaceRoot } from "@/lib/workspace/server";

const LOG_NAME = /^cmd_\d{10,25}\.log$/;
const noStore = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const sessionId = new URL(request.url).searchParams.get("conversationId") ?? "";
  if (!(await workspaceRoot(user.id, sessionId))) return NextResponse.json({ processes: [] }, { headers: noStore });
  return NextResponse.json({ processes: await listWorkspaceProcesses(user.id, sessionId) }, { headers: noStore });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const body = await request.json().catch(() => null) as { conversationId?: unknown; logName?: unknown } | null;
  if (typeof body?.conversationId !== "string" || typeof body.logName !== "string" || !LOG_NAME.test(body.logName)) {
    return NextResponse.json({ error: "Invalid stop request." }, { status: 400 });
  }
  if (!(await workspaceRoot(user.id, body.conversationId))) return NextResponse.json({ error: "Workspace not found." }, { status: 404 });
  const stopped = await stopWorkspaceProcess(user.id, body.conversationId, body.logName);
  return NextResponse.json(stopped, { status: stopped.ok ? 200 : 404, headers: noStore });
}
