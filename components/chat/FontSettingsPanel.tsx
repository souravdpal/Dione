"use client";
import { useRef, useState } from "react";
import { RotateCcw, Upload, X } from "lucide-react";
import {
  applyFontSettings, DEFAULT_FONT_SETTINGS, FONT_PRESETS,
  type CustomFont, type FontSettings, loadFontSettings,
  makeGoogleFont, saveFontSettings,
} from "@/lib/font-settings";

const chipCls = "rounded-xl border px-2.5 py-1.5 text-xs transition";
const chipIdle = "border-white/10 bg-white/[0.03] text-zinc-300 hover:border-white/20 hover:bg-white/[0.06] hover:text-white";
const chipActive = "border-white/40 bg-white/10 text-white";

export function FontSettingsPanel({ onChange }: { onChange?: (message: string) => void }) {
  const [s, setS] = useState<FontSettings>(() => loadFontSettings());
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const commit = (next: FontSettings, message = "Typography saved") => {
    setS(next); saveFontSettings(next); applyFontSettings(next);
    onChange?.(message);
  };

  const addGoogle = () => {
    const clean = name.trim();
    if (!clean) return;
    const cf = makeGoogleFont(clean);
    const list = s.customFonts.some((f) => f.id === cf.id) ? s.customFonts : [...s.customFonts, cf];
    commit({ ...s, family: cf.family, customFonts: list }, `${clean} added`);
    setName("");
  };

  const onFile = (file: File) => {
    setErr("");
    if (file.size > 2.5 * 1024 * 1024) { setErr("Keep files under 2.5 MB."); return; }
    const id = `u-${Date.now()}`;
    const label = file.name.replace(/\.(ttf|woff2?|otf)$/i, "").replace(/[-_]+/g, " ");
    const r = new FileReader();
    r.onload = () => {
      const cf: CustomFont = { id, label, family: `'HinaCustom_${id}'`, source: "upload", url: String(r.result || "") };
      commit({ ...s, family: cf.family, customFonts: [...s.customFonts, cf] }, `${label} uploaded`);
    };
    r.readAsDataURL(file);
  };

  const rm = (id: string) => {
    const t = s.customFonts.find((f) => f.id === id);
    const customFonts = s.customFonts.filter((f) => f.id !== id);
    commit({ ...s, customFonts, family: t && s.family === t.family ? DEFAULT_FONT_SETTINGS.family : s.family }, "Font removed");
  };

  return (
    <div className="space-y-4 text-sm text-zinc-100">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-white">Typography</h2>
          <p className="text-[11px] text-zinc-400">Chat font, size, and line spacing. Saved on this device and applied instantly.</p>
        </div>
        <button type="button" onClick={() => commit(DEFAULT_FONT_SETTINGS, "Typography reset")} className={`${chipCls} ${chipIdle} inline-flex items-center gap-1`}>
          <RotateCcw className="h-3 w-3" /> Reset
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block space-y-1.5">
          <div className="flex justify-between text-[11px] font-medium text-zinc-400"><span>Font size</span><span className="tabular-nums text-white">{s.size}px</span></div>
          <input type="range" min={13} max={22} step={0.5} value={s.size} onChange={(e) => commit({ ...s, size: Number(e.target.value) })} className="w-full accent-white" />
        </label>
        <label className="block space-y-1.5">
          <div className="flex justify-between text-[11px] font-medium text-zinc-400"><span>Line spacing</span><span className="tabular-nums text-white">{s.lineHeight.toFixed(2)}</span></div>
          <input type="range" min={1.35} max={1.9} step={0.05} value={s.lineHeight} onChange={(e) => commit({ ...s, lineHeight: Number(e.target.value) })} className="w-full accent-white" />
        </label>
      </div>

      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {FONT_PRESETS.map((p) => (
          <button key={p.label} type="button" onClick={() => commit({ ...s, family: p.family })}
            className={`${chipCls} flex items-center justify-between text-left ${s.family === p.family ? chipActive : chipIdle}`}>
            <span className="truncate">{p.label}</span>
            <span className="ml-1 text-[10px] text-zinc-500">{p.kind}</span>
          </button>
        ))}
      </div>

      {s.customFonts.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {s.customFonts.map((cf) => (
            <div key={cf.id} className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${s.family === cf.family ? chipActive : chipIdle}`}>
              <button type="button" onClick={() => commit({ ...s, family: cf.family })}>{cf.label}</button>
              <button type="button" onClick={() => rm(cf.id)} className="text-zinc-500 hover:text-white" aria-label={`Remove ${cf.label}`}>
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex gap-1.5">
        <input type="text" value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addGoogle(); } }}
          placeholder="Add Google Font (e.g. Playfair Display)"
          className="min-w-0 flex-1 rounded-xl border border-white/10 bg-[#0b0b12] px-3 py-2 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-violet-400/60" />
        <button type="button" onClick={addGoogle} className="shrink-0 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-black hover:bg-zinc-200">Add</button>
      </div>

      <div className="flex items-center gap-2">
        <input ref={fileRef} type="file" accept=".woff2,.woff,.ttf,.otf" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
        <button type="button" onClick={() => fileRef.current?.click()} className={`${chipCls} ${chipIdle} inline-flex items-center gap-1.5`}>
          <Upload className="h-3 w-3" /> Upload .woff2 / .ttf / .otf
        </button>
        {err && <span className="text-[11px] text-rose-300">{err}</span>}
      </div>

      <div className="rounded-xl border border-white/10 bg-black/30 p-3 text-zinc-200" style={{ fontFamily: s.family, fontSize: `${s.size}px`, lineHeight: s.lineHeight }}>
        The moonlight drifted softly — preview at {s.size}px.
      </div>
    </div>
  );
}
