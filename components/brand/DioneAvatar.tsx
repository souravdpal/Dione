"use client";

import { useId, type CSSProperties } from "react";

const motion = {
  idle:      { orbit: "3.6s",  float: "4.2s", halo: "4.2s", star: "4.4s", moon: "5.2s" },
  thinking:  { orbit: "2.2s",  float: "2.2s", halo: "1.9s", star: "2.6s", moon: "2.8s" },
  tool:      { orbit: "1.8s",  float: "2.0s", halo: "1.5s", star: "2.0s", moon: "2.2s" },
  streaming: { orbit: "1.15s", float: "1.4s", halo: "1.2s", star: "1.5s", moon: "1.65s" },
} as const;

export type AvatarState = keyof typeof motion;

export function DioneAvatar({
  state = "idle",
  size = 44,
  animated = true,
}: {
  state?: AvatarState;
  size?: number;
  animated?: boolean;
}) {
  const uid = useId().replace(/:/g, "");
  const coreId = `dione-core-${uid}`;
  const haloId = `dione-halo-${uid}`;
  const arcId = `dione-arc-${uid}`;
  const m = motion[state];
  const style = animated
    ? ({ "--float": m.float, "--orbit": m.orbit, "--halo": m.halo, "--star": m.star } as CSSProperties)
    : undefined;

  return (
    <svg
      className={animated ? "dione-avatar" : "dione-avatar-static"}
      data-state={animated ? state : "static"}
      viewBox="-8 -8 80 80"
      width={size}
      height={size}
      style={{ ...style, overflow: "visible" }}
      role="img"
      aria-label={animated ? `Dione assistant, ${state}` : "Dione assistant"}
    >
      <defs>
        <radialGradient id={coreId} cx="35%" cy="30%" r="75%">
          <stop offset="0" stopColor="#4a3589" />
          <stop offset="1" stopColor="#120c26" />
        </radialGradient>
        <radialGradient id={haloId} cx="50%" cy="50%" r="50%">
          <stop offset="0" stopColor={state === "tool" ? "#34d399" : state === "thinking" ? "#fbbf24" : "#a88cff"} stopOpacity="0.6" />
          <stop offset="1" stopColor="#38bdf8" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={arcId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#67e8f9" />
          <stop offset="50%" stopColor="#a88cff" />
          <stop offset="100%" stopColor="#f472b6" stopOpacity="0.2" />
        </linearGradient>
      </defs>

      {animated && <circle className="halo" cx="32" cy="32" r="34" fill={`url(#${haloId})`} />}

      {/* THINKING: counter-rotating amber + cyan radar rings */}
      {animated && state === "thinking" && (
        <>
          <circle className="think-ring-a" cx="32" cy="32" r="28" fill="none" stroke="#fbbf24" strokeWidth="2.2" strokeLinecap="round" strokeDasharray="12 16" />
          <circle className="think-ring-b" cx="32" cy="32" r="34" fill="none" stroke="#c084fc" strokeWidth="1.6" strokeLinecap="round" strokeDasharray="6 18" />
        </>
      )}

      {/* TOOL: emerald telemetry ring + lock-on ping */}
      {animated && state === "tool" && (
        <>
          <circle className="tool-ring" cx="32" cy="32" r="29" fill="none" stroke="#34d399" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="18 12" />
          <circle className="tool-ping" cx="32" cy="32" r="22" fill="none" stroke="#6ee7b7" strokeWidth="1.8" />
        </>
      )}

      {/* STREAMING: bold sweeping neon arc + wide cyan/violet ripples */}
      {animated && state === "streaming" && (
        <>
          <circle className="ripple-lg" cx="32" cy="32" r="24" fill="none" stroke="#67e8f9" strokeWidth="2.4" />
          <circle className="ripple-lg" style={{ animationDelay: "-0.85s" }} cx="32" cy="32" r="24" fill="none" stroke="#a88cff" strokeWidth="2.2" />
          <circle className="outer-arc" cx="32" cy="32" r="30" fill="none" stroke={`url(#${arcId})`} strokeWidth="2.9" strokeLinecap="round" strokeDasharray="62 128" />
        </>
      )}

      <g className={animated ? "float" : undefined}>
        <Orbit moonDuration={m.moon} reverse={false} state={state} animated={animated} />
        <circle cx="32" cy="32" r="17" fill={`url(#${coreId})`} stroke="#a88cff" strokeWidth="2.5" />
        <path className={animated ? "star" : undefined} d="M32 21Q33.5 27.5 40 29Q33.5 30.5 32 37Q30.5 30.5 24 29Q30.5 27.5 32 21Z" fill="#fff" />
        <circle className={animated ? "dot" : undefined} cx="39" cy="38" r="1.5" fill="#d9cbff" />
        <circle className={animated ? "dot" : undefined} style={animated ? { animationDelay: "-1.1s" } : undefined} cx="25" cy="39" r="1.1" fill="#c9b6ff" />
        <Orbit moonDuration={m.moon} reverse state={state} animated={animated} />
      </g>
    </svg>
  );
}

function Orbit({ moonDuration, reverse, state, animated = true }: { moonDuration: string; reverse: boolean; state: AvatarState; animated?: boolean }) {
  const path = reverse ? "M61 32A29 9 0 0 1 3 32" : "M3 32A29 9 0 0 1 61 32";
  const fullPath = "M3 32A29 9 0 0 1 61 32A29 9 0 0 1 3 32";
  const ringStroke = !animated ? "#8b6fe8" : state === "tool" ? "#34d399" : state === "thinking" ? "#d8b4fe" : "#8b6fe8";
  return (
    <g transform="rotate(-20 32 32)">
      <path d={path} fill="none" stroke={ringStroke} strokeOpacity="0.82" strokeWidth="3" strokeLinecap="round" />
      {animated && (
        <>
          <path className="flow" pathLength="100" d={path} fill="none" stroke="#efe5ff" strokeWidth="3" strokeLinecap="round" />
          <circle className="moon" r="2.8" fill="#fff">
            <animateMotion dur={moonDuration} repeatCount="indefinite" path={fullPath} />
          </circle>
        </>
      )}
      {animated && state === "streaming" && (
        <circle className="moon" r="2.1" fill="#67e8f9">
          <animateMotion dur={moonDuration} begin={`-${parseFloat(moonDuration) / 2}s`} repeatCount="indefinite" path={fullPath} />
        </circle>
      )}
    </g>
  );
}
