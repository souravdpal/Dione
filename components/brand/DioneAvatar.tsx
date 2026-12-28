"use client";

import { useEffect, useId, useRef, type CSSProperties } from "react";

const motion = {
  idle:      { orbit: "5.2s",  float: "5.2s", halo: "5s", star: "5s", moon: "6s" },
  listening: { orbit: "4.8s",  float: "4.4s", halo: "3.6s", star: "4.5s", moon: "5.5s" },
  thinking:  { orbit: "4.6s",  float: "4.4s", halo: "3.6s", star: "4.5s", moon: "5.4s" },
  tool:      { orbit: "4.3s",  float: "4.1s", halo: "3.4s", star: "4.2s", moon: "5.2s" },
  streaming: { orbit: "4.2s",  float: "4s", halo: "3.2s", star: "4s", moon: "5s" },
  happy:     { orbit: "4.5s",  float: "3.6s", halo: "3.4s", star: "4s", moon: "5s" },
} as const;

export type AvatarState = keyof typeof motion;

const haloColor: Record<AvatarState, string> = {
  idle: "#a88cff",
  listening: "#67e8f9",
  thinking: "#fbbf24",
  tool: "#34d399",
  streaming: "#a88cff",
  happy: "#f472b6",
};

/**
 * Dione's orb. Every animated avatar blinks; `alive` (default for 64px and up) also makes her
 * glance toward the pointer, which is what makes the larger avatars feel present.
 */
export function DioneAvatar({
  state = "idle",
  size = 44,
  animated = true,
  alive,
}: {
  state?: AvatarState;
  size?: number;
  animated?: boolean;
  alive?: boolean;
}) {
  const uid = useId().replace(/:/g, "");
  const ref = useRef<SVGSVGElement | null>(null);
  const coreId = `dione-core-${uid}`;
  const haloId = `dione-halo-${uid}`;
  const arcId = `dione-arc-${uid}`;
  const m = motion[state];
  const tracking = animated && (alive ?? size >= 64);
  const style = animated
    ? ({ "--float": m.float, "--orbit": m.orbit, "--halo": m.halo, "--star": m.star } as CSSProperties)
    : undefined;

  useEffect(() => {
    const svg = ref.current;
    if (!tracking || !svg || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    let idle = 0;
    const set = (x: number, y: number) => {
      svg.style.setProperty("--gx", x.toFixed(3));
      svg.style.setProperty("--gy", y.toFixed(3));
    };
    const onMove = (event: PointerEvent) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const box = svg.getBoundingClientRect();
        const dx = event.clientX - (box.left + box.width / 2);
        const dy = event.clientY - (box.top + box.height / 2);
        const distance = Math.hypot(dx, dy) || 1;
        const reach = Math.min(1, distance / 260);
        set((dx / distance) * reach, (dy / distance) * reach);
        window.clearTimeout(idle);
        idle = window.setTimeout(() => set(0, 0), 2600);
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(frame);
      window.clearTimeout(idle);
    };
  }, [tracking]);

  return (
    <svg
      ref={ref}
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
          <stop offset="0" stopColor={haloColor[state]} stopOpacity="0.6" />
          <stop offset="1" stopColor="#38bdf8" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={arcId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#67e8f9" />
          <stop offset="50%" stopColor="#a88cff" />
          <stop offset="100%" stopColor="#f472b6" stopOpacity="0.2" />
        </linearGradient>
      </defs>

      {animated && <circle className="halo" cx="32" cy="32" r="34" fill={`url(#${haloId})`} />}

      {/* LISTENING: soft cyan breathing ring */}
      {animated && state === "listening" && (
        <circle className="listen-ring" cx="32" cy="32" r="26" fill="none" stroke="#67e8f9" strokeWidth="1.6" strokeOpacity="0.8" />
      )}

      <g className={animated ? "lean" : undefined}>
        <g className={animated ? "float" : undefined}>
          <Orbit moonDuration={m.moon} reverse={false} state={state} animated={animated} />
          <circle cx="32" cy="32" r="18" fill={`url(#${coreId})`} stroke="#c4b5fd" strokeOpacity=".8" strokeWidth="1.5" />
          <g className={animated ? "gaze" : undefined}>
            <g className={animated ? "wink" : undefined}>
              <path className={animated ? "star" : undefined} d="M32 21Q33.5 27.5 40 29Q33.5 30.5 32 37Q30.5 30.5 24 29Q30.5 27.5 32 21Z" fill="#fff" />
            </g>
          </g>
          <Orbit moonDuration={m.moon} reverse state={state} animated={animated} />
          <g className={animated ? "buddy-arms" : undefined} fill="none" stroke="#e9ddff" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M17 34Q10 34 7 25" />
            <path d="M47 34Q54 34 57 24" />
            <circle cx="7" cy="24" r="2.8" fill="#f0abfc" stroke="none" />
            <circle cx="57" cy="23" r="2.8" fill="#f0abfc" stroke="none" />
          </g>
        </g>
      </g>
    </svg>
  );
}

function Orbit({ moonDuration, reverse, state, animated = true }: { moonDuration: string; reverse: boolean; state: AvatarState; animated?: boolean }) {
  const path = reverse ? "M61 32A29 9 0 0 1 3 32" : "M3 32A29 9 0 0 1 61 32";
  const fullPath = "M3 32A29 9 0 0 1 61 32A29 9 0 0 1 3 32";
  const ringStroke = !animated ? "#8b6fe8" : state === "tool" ? "#34d399" : state === "thinking" ? "#d8b4fe" : state === "listening" ? "#7dd3fc" : state === "happy" ? "#f0abfc" : "#8b6fe8";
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
