export interface ChatSettings {
  apiKey: string;
  completionUrl: string;
  model: string;
  decisionApiUrl: string;
  decisionApiKey: string;
  decisionModel: string;
  /** Secondary model on the primary endpoint, used after the primary keeps failing with rate limits or outages. */
  fallbackModel: string;
  sandboxNetworkPolicy: "off" | "ask" | "allow";
  hostReadonlyPaths: string[];
  maxToolRounds: number;
  autoVerifyCode: boolean;
  permissionMode: "ask" | "allow";
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
  personaPrompt: string;
  rpApiKey: string;
  rpCompletionUrl: string;
  rpModel: string;
  speechProvider: "freellm" | "kokoro" | "browser";
  speechApiUrl: string;
  speechApiKey: string;
  speechModel: string;
  speechVoice: string;
  speechQuality: "high" | "medium" | "low";
  voiceStorePath: string;
  transcriptionApiUrl: string;
  transcriptionApiKey: string;
  transcriptionModel: string;
  autoSpeak: boolean;
  searchProvider: "ddgs" | "custom";
  searchApiUrl: string;
  searchApiKey: string;
  imageApiUrl: string;
  imageApiKey: string;
  imageModel: string;
  searchMaxResults: number;
  playerStoragePath: string;
}

export interface SaveSettingResult {
  ok: boolean;
  error?: string;
  settings?: Partial<ChatSettings>;
}

export interface GetSettingsResult extends Partial<ChatSettings> {
  ok: boolean;
  settings?: Partial<ChatSettings>;
  error?: string;
}

/** Keyless image providers the admin can switch off. */
export const BUILTIN_IMAGE_PROVIDERS = ["ddgs", "bing-direct", "wikimedia", "openverse", "alphacoders"] as const;
export type BuiltinImageProvider = (typeof BUILTIN_IMAGE_PROVIDERS)[number];

export const APP_SECRET_KEYS = ["bingKey", "googleKey", "unsplashKey", "pexelsKey", "clipKey"] as const;
export type AppSecretKey = (typeof APP_SECRET_KEYS)[number];

/** Instance-wide settings as the admin sees them. Secret values never leave the server. */
export interface AppSettingsView {
  ok: boolean;
  error?: string;
  isAdmin: boolean;
  adminEmail?: string;
  hostPcAccess: boolean;
  stockfishPath: string;
  stockfishDetected: string;
  bingEndpoint: string;
  googleCx: string;
  clipEndpoint: string;
  disabledProviders: BuiltinImageProvider[];
  secrets: Record<AppSecretKey, boolean>;
}

/** Secret fields: a string replaces the value, null removes it, omitted keeps it. */
export type AppSettingsUpdate = Partial<{
  hostPcAccess: boolean;
  stockfishPath: string;
  bingEndpoint: string;
  googleCx: string;
  clipEndpoint: string;
  disabledProviders: BuiltinImageProvider[];
}> & Partial<Record<AppSecretKey, string | null>>;
