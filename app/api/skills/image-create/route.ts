import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { createImageArtifact, ImageGenerationError } from "@/lib/ai/image-generation";

export const maxDuration = 600;

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in to create an image." }, { status: 401 });
  const origin = request.headers.get("origin");
  if (origin) {
    try { if (new URL(origin).origin !== new URL(request.url).origin) return NextResponse.json({ error: "This request came from another site." }, { status: 403 }); }
    catch { return NextResponse.json({ error: "Invalid request origin." }, { status: 403 }); }
  }

  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Add an image description." }, { status: 400 });
  const input = body as Record<string, unknown>;
  const prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, 4000) : "";
  const size = typeof input.size === "string" ? input.size : "1024x1024";
  if (prompt.length < 3) return NextResponse.json({ error: "Describe the image you want to create." }, { status: 400 });
  try {
    const artifact = await createImageArtifact(user.id, prompt, size);
    return NextResponse.json({ ok: true, artifact }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof ImageGenerationError ? error.statusCode : 502;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Image generation failed." }, { status });
  }
}
