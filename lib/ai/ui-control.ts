import type { ChatUiControl, ChatWorkspaceTab } from "@/interface/chat";

export const GALLERY_CONTROL_LAYOUTS = ["hero", "row", "grid", "carousel", "masonry", "compare"] as const;
export const WORKSPACE_CONTROL_TABS: readonly ChatWorkspaceTab[] = ["files", "changes", "terminal", "preview", "problems", "system"];
const ACTIONS = new Set<ChatUiControl["action"]>(["gallery_layout", "gallery_more", "gallery_fresh", "open_workspace", "close_workspace"]);

export const UI_CONTROL_TOOL = {
  type: "function" as const,
  function: {
    name: "ui_control",
    description: "Change what the user sees in the chat interface. Use it when the user asks to rearrange or refresh the latest image gallery (\"show them as a masonry\", \"compare these side by side\", \"more\", \"fresh ones\") or to open the workspace on a tab (files, changes, terminal, preview, problems, system). It changes the UI only; it does not search or run anything by itself.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...ACTIONS] },
        layout: { type: "string", enum: [...GALLERY_CONTROL_LAYOUTS], description: "Required for gallery_layout." },
        tab: { type: "string", enum: [...WORKSPACE_CONTROL_TABS], description: "Tab to show with open_workspace." },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
};

/** Validates model arguments into a UI event; returns an error string for anything malformed. */
export function parseUiControl(args: Record<string, unknown>): ChatUiControl | string {
  const action = String(args.action ?? "") as ChatUiControl["action"];
  if (!ACTIONS.has(action)) return `Unknown ui_control action. Use one of: ${[...ACTIONS].join(", ")}.`;
  if (action === "gallery_layout") {
    const layout = String(args.layout ?? "");
    if (!(GALLERY_CONTROL_LAYOUTS as readonly string[]).includes(layout)) return `gallery_layout needs layout: ${GALLERY_CONTROL_LAYOUTS.join(", ")}.`;
    return { action, layout: layout as ChatUiControl["layout"] };
  }
  if (action === "open_workspace") {
    const tab = String(args.tab ?? "files");
    if (!WORKSPACE_CONTROL_TABS.includes(tab as ChatWorkspaceTab)) return `open_workspace tab must be one of: ${WORKSPACE_CONTROL_TABS.join(", ")}.`;
    return { action, tab: tab as ChatWorkspaceTab };
  }
  return { action };
}

export const GALLERY_CONTROL_EVENT = "dione:gallery-control";

export interface GalleryControlDetail {
  searchId?: string;
  layout?: ChatUiControl["layout"];
  action: "layout" | "more" | "fresh";
}
