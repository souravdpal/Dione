import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isInstanceAdmin } from "@/lib/app-admin";

export const GITHUB_IDENTITY_PATH = path.join(os.homedir(), ".hina_github.json");

export interface GithubIdentity {
  botName: string;
  username: string;
  email: string;
  coAuthor: string;
  token?: string;
  appId?: string;
  appPrivateKey?: string;
}

/** The identity file is machine-wide, so its personal fields (git name, email, co-author) belong to the admin. */
export async function canManageHostGithub(userId: number): Promise<boolean> {
  return isInstanceAdmin(userId);
}

const optional = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/** Machine-wide bot identity (also read by skills/github). Tokens and keys never leave the server. */
export function readGithubIdentity(): GithubIdentity {
  try {
    const parsed = JSON.parse(fs.readFileSync(GITHUB_IDENTITY_PATH, "utf-8")) as Partial<GithubIdentity>;
    const token = optional(parsed.token);
    const appId = optional(parsed.appId);
    const appPrivateKey = optional(parsed.appPrivateKey);
    return {
      botName: typeof parsed.botName === "string" && parsed.botName.trim() ? parsed.botName.trim() : "Dione",
      username: typeof parsed.username === "string" ? parsed.username.trim() : "",
      email: typeof parsed.email === "string" ? parsed.email.trim() : "",
      coAuthor: typeof parsed.coAuthor === "string" ? parsed.coAuthor.trim() : "",
      ...(token ? { token } : {}),
      ...(appId ? { appId } : {}),
      ...(appPrivateKey ? { appPrivateKey } : {}),
    };
  } catch {
    return { botName: "Dione", username: "", email: "", coAuthor: "" };
  }
}
