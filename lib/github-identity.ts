import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isHostPcOwner } from "@/lib/pc-bridge";

export const GITHUB_IDENTITY_PATH = path.join(os.homedir(), ".hina_github.json");

export interface GithubIdentity {
  botName: string;
  username: string;
  email: string;
  coAuthor: string;
  token?: string;
}

/**
 * The identity file is machine-wide, so its personal fields (git name, email, co-author)
 * belong to the host owner. When no owner is configured the instance is single-user.
 */
export function canManageHostGithub(userId: number): boolean {
  return !process.env.HINA_PC_OWNER_USER_ID?.trim() || isHostPcOwner(userId);
}

/** Machine-wide bot identity (also read by skills/github). The token never leaves the server. */
export function readGithubIdentity(): GithubIdentity {
  try {
    const parsed = JSON.parse(fs.readFileSync(GITHUB_IDENTITY_PATH, "utf-8")) as Partial<GithubIdentity>;
    return {
      botName: typeof parsed.botName === "string" && parsed.botName.trim() ? parsed.botName.trim() : "Dione",
      username: typeof parsed.username === "string" ? parsed.username.trim() : "",
      email: typeof parsed.email === "string" ? parsed.email.trim() : "",
      coAuthor: typeof parsed.coAuthor === "string" ? parsed.coAuthor.trim() : "",
      ...(typeof parsed.token === "string" && parsed.token.trim() ? { token: parsed.token.trim() } : {}),
    };
  } catch {
    return { botName: "Dione", username: "", email: "", coAuthor: "" };
  }
}
