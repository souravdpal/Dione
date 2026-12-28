"use client";

import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import { basicSetup } from "codemirror";
import { ChangeSet, Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { oneDark } from "@codemirror/theme-one-dark";
import { getChunks, getOriginalDoc, originalDocChangeEffect, unifiedMergeView, updateOriginalDoc } from "@codemirror/merge";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";

export type CodeEditorHandle = {
  goToLine: (line: number, column?: number) => void;
  acceptAll: () => void;
  rejectAll: () => void;
};

function languageFor(path: string): Extension {
  const extension = path.toLowerCase().split(".").pop() ?? "";
  if (["js", "mjs", "cjs", "jsx"].includes(extension)) return javascript({ jsx: extension === "jsx" });
  if (["ts", "mts", "cts", "tsx"].includes(extension)) return javascript({ typescript: true, jsx: extension === "tsx" });
  if (extension === "py") return python();
  if (["html", "htm", "svg", "xml", "vue"].includes(extension)) return html();
  if (["css", "scss", "less"].includes(extension)) return css();
  if (["json", "jsonc", "webmanifest"].includes(extension)) return json();
  if (["md", "mdx", "markdown"].includes(extension)) return markdown();
  return [];
}

const editorTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "12.5px", backgroundColor: "#0b0d10" },
  ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", lineHeight: "1.55" },
  ".cm-gutters": { backgroundColor: "#0b0d10", borderRight: "1px solid rgba(255,255,255,0.06)" },
  ".cm-changedLine": { backgroundColor: "rgba(16,185,129,0.10) !important" },
  ".cm-deletedChunk": { backgroundColor: "rgba(244,63,94,0.10)" },
  ".cm-chunkButtons button": { fontSize: "11px", borderRadius: "6px", padding: "1px 8px", cursor: "pointer", border: "1px solid rgba(255,255,255,0.12)" },
  ".cm-chunkButtons button[name=accept]": { backgroundColor: "#065f46", color: "#d1fae5" },
  ".cm-chunkButtons button[name=reject]": { backgroundColor: "#7f1d1d", color: "#fee2e2" },
});

const mergeExtension = (base: string | null) => base === null ? [] : unifiedMergeView({ original: base, mergeControls: true, gutter: true, syntaxHighlightDeletions: true });

/**
 * CodeMirror 6 editor. With a review `base`, it shows Dione's edits as inline
 * hunks with Accept/Reject buttons; `onReview` reports each decision so the
 * parent can persist the new baseline and file text.
 */
export default function CodeEditor({ path, initialContent, initialBase, initialLine, onChange, onSave, onReview, onChunks, handleRef }: {
  path: string;
  initialContent: string;
  initialBase: string | null;
  initialLine?: number;
  onChange: (content: string) => void;
  onSave: () => void;
  onReview: (base: string, content: string) => void;
  onChunks: (count: number) => void;
  handleRef?: Ref<CodeEditorHandle>;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const mergeRef = useRef(new Compartment());
  const callbacks = useRef({ onChange, onSave, onReview, onChunks });
  useEffect(() => { callbacks.current = { onChange, onSave, onReview, onChunks }; });

  useEffect(() => {
    if (!containerRef.current) return;
    const merge = mergeRef.current;
    let lastChunks = -1;
    const reportChunks = (state: EditorState, view?: EditorView) => {
      const count = getChunks(state)?.chunks.length ?? 0;
      if (count === lastChunks) return;
      lastChunks = count;
      callbacks.current.onChunks(count);
      if (count === 0 && view && getChunks(state)) queueMicrotask(() => view.dispatch({ effects: merge.reconfigure([]) }));
    };
    const view = new EditorView({
      parent: containerRef.current,
      state: EditorState.create({
        doc: initialContent,
        extensions: [
          basicSetup,
          oneDark,
          editorTheme,
          languageFor(path),
          keymap.of([{ key: "Mod-s", preventDefault: true, run: () => { callbacks.current.onSave(); return true; } }]),
          merge.of(mergeExtension(initialBase !== null && initialBase !== initialContent ? initialBase : null)),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) callbacks.current.onChange(update.state.doc.toString());
            const reviewed = update.transactions.some((tr) => tr.isUserEvent("accept") || tr.isUserEvent("revert") || tr.effects.some((effect) => effect.is(updateOriginalDoc)));
            if (reviewed && getChunks(update.state)) callbacks.current.onReview(getOriginalDoc(update.state).toString(), update.state.doc.toString());
            reportChunks(update.state, update.view);
          }),
        ],
      }),
    });
    viewRef.current = view;
    reportChunks(view.state);
    if (initialLine) {
      const line = view.state.doc.line(Math.max(1, Math.min(initialLine, view.state.doc.lines)));
      view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    }
    return () => { view.destroy(); viewRef.current = null; };
  }, [path, initialContent, initialBase, initialLine]);

  useImperativeHandle(handleRef, () => ({
    goToLine: (lineNumber, column = 1) => {
      const view = viewRef.current;
      if (!view) return;
      const line = view.state.doc.line(Math.max(1, Math.min(lineNumber, view.state.doc.lines)));
      const anchor = Math.min(line.to, line.from + Math.max(0, column - 1));
      view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
      view.focus();
    },
    acceptAll: () => {
      const view = viewRef.current;
      if (!view || !getChunks(view.state)) return;
      const original = getOriginalDoc(view.state);
      const changes = ChangeSet.of([{ from: 0, to: original.length, insert: view.state.doc }], original.length);
      view.dispatch({ effects: originalDocChangeEffect(view.state, changes), userEvent: "accept" });
    },
    rejectAll: () => {
      const view = viewRef.current;
      if (!view || !getChunks(view.state)) return;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: getOriginalDoc(view.state) }, userEvent: "revert" });
    },
  }), []);

  return <div ref={containerRef} className="h-full min-h-0 overflow-hidden" />;
}
