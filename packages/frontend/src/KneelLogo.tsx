import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react';

interface KneelLogoProps {
  className?: string | undefined;
  size?: number | undefined;
  title?: string | undefined;
  decorative?: boolean | undefined;
  assemble?: boolean | undefined;
  nested?: boolean | undefined;
}

interface SpinMotion {
  angle: number;
  speed: number;
  clicks: number;
  lastInteract: number;
  lastFrame: number;
  phase: 'idle' | 'spin' | 'coast' | 'settle';
  settleFrom: number;
  settleTo: number;
  settleStart: number;
  frame: number;
}

const IDLE_MS = 500;
const BASE_SPEED = 360 / 1.15;
const MAX_SPEED = 360 / 0.16;
const COAST_DECAY = 2.4;
const SETTLE_SPEED = 48;
const SETTLE_MS = 640;

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function nextRestAngle(angle: number): number {
  return Math.ceil((angle + 0.001) / 360) * 360;
}

function applyAngle(node: SVGGElement | null, angle: number) {
  if (node == null) {
    return;
  }
  node.style.transform = angle === 0 ? '' : `rotate(${String(angle)}deg)`;
}

export function KneelLogo({
  className,
  size = 24,
  title = 'Kneel',
  decorative = false,
  assemble = false,
  nested = false,
}: KneelLogoProps) {
  const spinRef = useRef<SVGGElement>(null);
  const motionRef = useRef<SpinMotion>({
    angle: 0,
    speed: 0,
    clicks: 0,
    lastInteract: 0,
    lastFrame: 0,
    phase: 'idle',
    settleFrom: 0,
    settleTo: 0,
    settleStart: 0,
    frame: 0,
  });
  useEffect(() => {
    const motion = motionRef.current;
    return () => {
      if (motion.frame !== 0) {
        cancelAnimationFrame(motion.frame);
        motion.frame = 0;
      }
    };
  }, []);

  function tick(now: number) {
    const motion = motionRef.current;
    const dt = Math.min(0.05, Math.max(0, (now - motion.lastFrame) / 1000));
    motion.lastFrame = now;

    if (motion.phase === 'spin') {
      if (now - motion.lastInteract >= IDLE_MS) {
        motion.phase = 'coast';
      } else {
        motion.angle += motion.speed * dt;
      }
    }

    if (motion.phase === 'coast') {
      motion.speed *= Math.exp(-COAST_DECAY * dt);
      motion.angle += motion.speed * dt;
      if (motion.speed <= SETTLE_SPEED) {
        motion.phase = 'settle';
        motion.settleFrom = motion.angle;
        motion.settleTo = nextRestAngle(motion.angle);
        motion.settleStart = now;
        motion.speed = 0;
      }
    }

    if (motion.phase === 'settle') {
      const t = Math.min(1, (now - motion.settleStart) / SETTLE_MS);
      const eased = 1 - (1 - t) ** 3;
      motion.angle = motion.settleFrom + (motion.settleTo - motion.settleFrom) * eased;
      if (t >= 1) {
        motion.angle = 0;
        motion.speed = 0;
        motion.clicks = 0;
        motion.phase = 'idle';
      }
    }

    applyAngle(spinRef.current, motion.phase === 'idle' ? 0 : motion.angle);
    if (spinRef.current != null) {
      spinRef.current.dataset.spinning = motion.phase === 'idle' ? 'false' : 'true';
      spinRef.current.dataset.phase = motion.phase;
    }

    if (motion.phase === 'idle') {
      motion.frame = 0;
      return;
    }
    motion.frame = requestAnimationFrame(tick);
  }

  function startLoop() {
    const motion = motionRef.current;
    if (motion.frame !== 0) {
      return;
    }
    motion.lastFrame = performance.now();
    motion.frame = requestAnimationFrame(tick);
  }

  function spin() {
    if (prefersReducedMotion()) {
      return;
    }
    const motion = motionRef.current;
    motion.clicks += 1;
    motion.speed = Math.min(MAX_SPEED, BASE_SPEED * motion.clicks);
    motion.lastInteract = performance.now();
    motion.phase = 'spin';
    if (spinRef.current != null) {
      spinRef.current.dataset.spinning = 'true';
      spinRef.current.dataset.phase = 'spin';
    }
    startLoop();
  }

  function onClick(event: MouseEvent<HTMLSpanElement>) {
    if (!nested) {
      event.preventDefault();
    }
    spin();
  }

  function onKeyDown(event: KeyboardEvent<HTMLSpanElement>) {
    if (nested) {
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      spin();
    }
  }

  return (
    <span
      className={['kneel-logo', assemble ? 'kneel-logo-assemble' : null, className].filter(Boolean).join(' ')}
      style={{ width: size, height: size }}
      role={nested ? undefined : 'button'}
      tabIndex={nested ? undefined : 0}
      aria-label={nested ? undefined : decorative ? 'Spin Kneel logo' : title}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <svg
        viewBox="0 0 40 40"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="2.4"
        aria-hidden="true"
      >
        <g ref={spinRef} className="kneel-logo-spin" data-spinning="false" data-phase="idle">
          <path className="kneel-logo-layer kneel-logo-layer-top" d="M3 12 20 3l17 9-17 9z" />
          <path className="kneel-logo-layer kneel-logo-layer-mid" d="M3 18l17 9 17-9" />
          <path className="kneel-logo-layer kneel-logo-layer-base" d="M6 25l14 11 14-11" />
          <path className="kneel-logo-layer kneel-logo-layer-stem" d="M20 21v15" />
        </g>
      </svg>
    </span>
  );
}
