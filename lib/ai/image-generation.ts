import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { SkillGuiArtifact } from "@/interface/chat";
import { getSettings } from "@/lib/setting/settings";
import { skillOutputDirectory } from "@/lib/files/user-output";
import { fetchProviderEndpoint, normalizeProviderEndpoint } from "./provider-endpoint";

const allowedSizes = new Set(["1024x1024", "1536x1024", "1024x1536"]);

export class ImageGenerationError extends Error {
  constructor(message: string, readonly statusCode = 502) {
    super(message);
    this.name = "ImageGenerationError";
  }
}

export function requestsImageCreation(text: string) {
  return /\b(?:create|generate|make|draw|paint|illustrate|design)\b[\s\S]{0,120}\b(?:images?|pictures?|photos?|illustrations?|artworks?|art|portraits?|wallpapers?|logos?|posters?|covers?|backgrounds?)\b/i.test(text)
    || /\b(?:create|generate|make|draw|paint|illustrate|design)\b[\s\S]{0,120}\b(?:of|showing|with|depicting)\b[\s\S]{0,120}\b(?:image|picture|photo|illustration|artwork|portrait|wallpaper|logo|poster|cover|background)\b/i.test(text);
}

export async function createImageArtifact(userId: number, promptInput: string, requestedSize?: string): Promise<SkillGuiArtifact> {
  const prompt = promptInput.trim().slice(0, 4000);
  if (prompt.length < 3) throw new ImageGenerationError("Describe the image you want to create.", 400);
  const size = requestedSize && allowedSizes.has(requestedSize) ? requestedSize : "1024x1024";
  const settingsResult = await getSettings(userId);
  if (!settingsResult.ok || !settingsResult.settings) throw new ImageGenerationError("Image settings could not be loaded.", 500);
  const { imageApiUrl, imageApiKey, imageModel, apiKey } = settingsResult.settings;
  if (!imageApiUrl?.trim()) throw new ImageGenerationError("Add an image endpoint in Settings.", 400);
  const key = imageApiKey?.trim() || apiKey?.trim() || "";
  if (!key) throw new ImageGenerationError("Add an image API key in Settings, or use your main API key.", 400);

  let endpoint: URL;
  try {
    endpoint = normalizeProviderEndpoint(imageApiUrl);
    if (endpoint.protocol !== "https:" && endpoint.hostname !== "localhost" && endpoint.hostname !== "127.0.0.1") {
      throw new Error("Image endpoint must use HTTPS.");
    }
  } catch (error) {
    throw new ImageGenerationError(error instanceof Error ? error.message : "Enter a valid image endpoint URL.", 400);
  }

  try {
    const response = await fetchProviderEndpoint(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: imageModel?.trim() || "gpt-image-1", prompt, size, n: 1 }),
      signal: AbortSignal.timeout(540_000),
      cache: "no-store",
    });
    const text = await response.text();
    if (!response.ok) throw new ImageGenerationError(`Image provider returned ${response.status}: ${text.slice(0, 500) || response.statusText}`);

    let payload: Record<string, unknown>;
    try { payload = JSON.parse(text) as Record<string, unknown>; }
    catch { throw new ImageGenerationError("Image provider returned invalid JSON."); }
    const first = Array.isArray(payload.data) ? payload.data[0] : Array.isArray(payload.images) ? payload.images[0] : payload;
    if (!first || typeof first !== "object") throw new ImageGenerationError("Image provider did not return an image.");
    const item = first as Record<string, unknown>;
    let imageUrl = typeof item.url === "string" ? item.url : typeof item.image_url === "string" ? item.image_url : "";
    const encoded = typeof item.b64_json === "string" ? item.b64_json : typeof item.base64 === "string" ? item.base64 : "";
    if (encoded) {
      if (encoded.length > 32_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
        throw new ImageGenerationError("Image provider returned invalid or oversized image data.");
      }
      const bytes = Buffer.from(encoded, "base64");
      if (bytes.length > 24_000_000) throw new ImageGenerationError("Generated image is too large to save.", 413);
      const mimeType = typeof item.mime_type === "string" && /^image\/(?:png|jpeg|webp)$/.test(item.mime_type) ? item.mime_type : "image/png";
      const extension = mimeType === "image/jpeg" ? "jpg" : mimeType === "image/webp" ? "webp" : "png";
      const relativePath = `generated/${randomUUID()}.${extension}`;
      const destination = path.join(skillOutputDirectory(userId, "image-creation"), relativePath);
      await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
      await fs.chmod(path.dirname(destination), 0o700).catch(() => undefined);
      await fs.writeFile(destination, bytes, { mode: 0o600, flag: "wx" });
      imageUrl = `/api/skill-output?skill_id=image-creation&path=${encodeURIComponent(relativePath)}&inline=1`;
    }
    if (!imageUrl) throw new ImageGenerationError("Image provider returned neither an image URL nor base64 image data.");
    if (imageUrl.startsWith("//")) throw new ImageGenerationError("Image provider returned an invalid image URL.");
    if (!imageUrl.startsWith("/")) {
      try {
        const remote = new URL(imageUrl);
        if (remote.protocol !== "https:") throw new Error();
        imageUrl = remote.href;
      } catch {
        throw new ImageGenerationError("Image provider returned an invalid image URL.");
      }
    }
    return { kind: "image", url: imageUrl, label: prompt.slice(0, 100), description: prompt };
  } catch (error) {
    if (error instanceof ImageGenerationError) throw error;
    throw new ImageGenerationError(error instanceof Error && error.name === "TimeoutError"
      ? "Image generation timed out. Try again with a smaller or simpler request."
      : error instanceof Error ? error.message : "Image generation failed.");
  }
}
