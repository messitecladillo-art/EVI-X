'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  PRISM_EFFORT_LEVELS,
  type PrismEffortLevel,
} from '@/lib/ide/prism-appearance';
import styles from './IdeEffortOpticalSlider.module.css';

type Props = {
  level: PrismEffortLevel;
  onChange: (next: PrismEffortLevel) => void;
  onOpenPeriodic?: () => void;
};

type StarSpec = {
  /** Normalized x along track [0..1] */
  x: number;
  /** Vertical percentage [0..100] */
  y: number;
  /** Base pixel size */
  size: number;
  /** Animation delay in seconds */
  delay: number;
};

const STARS: ReadonlyArray<StarSpec> = [
  { x: 0.09, y: 34, size: 2.2, delay: 0.0 },
  { x: 0.16, y: 68, size: 1.8, delay: 0.4 },
  { x: 0.23, y: 28, size: 2.6, delay: 0.9 },
  { x: 0.30, y: 62, size: 2.0, delay: 1.3 },
  { x: 0.37, y: 40, size: 3.0, delay: 0.2 },
  { x: 0.45, y: 72, size: 2.2, delay: 0.8 },
  { x: 0.52, y: 26, size: 2.8, delay: 1.5 },
  { x: 0.59, y: 56, size: 2.0, delay: 0.5 },
  { x: 0.66, y: 34, size: 3.2, delay: 1.1 },
  { x: 0.73, y: 70, size: 2.4, delay: 0.3 },
  { x: 0.79, y: 38, size: 2.6, delay: 1.7 },
  { x: 0.85, y: 64, size: 2.2, delay: 0.6 },
  { x: 0.90, y: 30, size: 3.0, delay: 1.2 },
  { x: 0.95, y: 54, size: 2.0, delay: 0.9 },
];

const STOP_COUNT = PRISM_EFFORT_LEVELS.length;
const STOP_POSITIONS = PRISM_EFFORT_LEVELS.map((_, i) => i / Math.max(1, STOP_COUNT - 1));

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function indexToPos(idx: number): number {
  return STOP_POSITIONS[Math.max(0, Math.min(STOP_COUNT - 1, idx))] ?? 0;
}

function levelToIndex(level: PrismEffortLevel): number {
  const idx = PRISM_EFFORT_LEVELS.findIndex(item => item.id === level);
  return idx >= 0 ? idx : 0;
}

function nearestIndexWithHysteresis(pos: number, currentIdx: number): number {
  const rawIdx = Math.round(pos * (STOP_COUNT - 1));
  if (rawIdx === currentIdx) return currentIdx;
  const currentCenter = indexToPos(currentIdx);
  const halfStep = 0.5 / (STOP_COUNT - 1);
  // Subtle hysteresis band avoids jitter on boundary crossings
  if (Math.abs(pos - currentCenter) < halfStep * 1.08) {
    return currentIdx;
  }
  return Math.max(0, Math.min(STOP_COUNT - 1, rawIdx));
}

export default function IdeEffortOpticalSlider({ level, onChange, onOpenPeriodic }: Props) {
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const initialPos = indexToPos(levelToIndex(level));
  const [visualPos, setVisualPos] = useState(initialPos);
  const [velocity, setVelocity] = useState(0);

  const wrapRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  // Mutable physics state for 120Hz/300Hz zero-allocation spring integration
  const posRef = useRef(initialPos);
  const velRef = useRef(0);
  const targetRef = useRef(initialPos);
  const draggingRef = useRef(false);
  const activeIdxRef = useRef(levelToIndex(level));
  const rafRef = useRef<number>(0);
  const lastTsRef = useRef<number>(0);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const isReducedMotion = () =>
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const stopSpringLoop = useCallback(() => {
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    lastTsRef.current = 0;
  }, []);

  const ensureSpringRunning = useCallback(() => {
    if (isReducedMotion()) {
      stopSpringLoop();
      posRef.current = targetRef.current;
      velRef.current = 0;
      setVisualPos(targetRef.current);
      setVelocity(0);
      return;
    }
    if (rafRef.current) return;

    const tick = (now: number) => {
      const prev = lastTsRef.current || now;
      lastTsRef.current = now;
      // Clamp dt to <= 32ms so tab switches never explode spring integration
      const dt = Math.min(0.032, Math.max(0.001, (now - prev) / 1000));

      const stiffness = draggingRef.current ? 460 : 270;
      const damping = draggingRef.current ? 36 : 24;
      const disp = targetRef.current - posRef.current;
      const accel = disp * stiffness - velRef.current * damping;
      velRef.current += accel * dt;
      posRef.current = clamp01(posRef.current + velRef.current * dt);

      setVisualPos(posRef.current);
      setVelocity(velRef.current);

      const settled =
        !draggingRef.current &&
        Math.abs(targetRef.current - posRef.current) < 0.0004 &&
        Math.abs(velRef.current) < 0.001;

      if (settled) {
        posRef.current = targetRef.current;
        velRef.current = 0;
        setVisualPos(targetRef.current);
        setVelocity(0);
        rafRef.current = 0;
        lastTsRef.current = 0;
        return;
      }

      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
  }, [stopSpringLoop]);

  // Sync external level changes smoothly via spring
  useEffect(() => {
    const idx = levelToIndex(level);
    activeIdxRef.current = idx;
    if (!draggingRef.current) {
      targetRef.current = indexToPos(idx);
      ensureSpringRunning();
    }
  }, [level, ensureSpringRunning]);

  useEffect(() => () => stopSpringLoop(), [stopSpringLoop]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const clientXToPos = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return targetRef.current;
    const rect = el.getBoundingClientRect();
    const pad = 16;
    const usable = Math.max(1, rect.width - pad * 2);
    return clamp01((clientX - rect.left - pad) / usable);
  };

  const commitIdx = (idx: number) => {
    const clamped = Math.max(0, Math.min(STOP_COUNT - 1, idx));
    activeIdxRef.current = clamped;
    const spec = PRISM_EFFORT_LEVELS[clamped];
    if (spec) onChangeRef.current(spec.id);
  };

  const handleTrackPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    setDragging(true);

    const p = clientXToPos(e.clientX);
    targetRef.current = p;
    const nextIdx = nearestIndexWithHysteresis(p, activeIdxRef.current);
    if (nextIdx !== activeIdxRef.current) commitIdx(nextIdx);
    ensureSpringRunning();
  };

  const handleTrackPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const p = clientXToPos(e.clientX);
    targetRef.current = p;
    const nextIdx = nearestIndexWithHysteresis(p, activeIdxRef.current);
    if (nextIdx !== activeIdxRef.current) commitIdx(nextIdx);
    ensureSpringRunning();
  };

  const finishDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      /* Ignore release errors */
    }
    // Velocity-projected snap so quick flicks smoothly carry into the adjacent tier
    const projected = clamp01(posRef.current + velRef.current * 0.065);
    const snapIdx = Math.max(0, Math.min(STOP_COUNT - 1, Math.round(projected * (STOP_COUNT - 1))));
    targetRef.current = indexToPos(snapIdx);
    commitIdx(snapIdx);
    ensureSpringRunning();
  };

  const selectStopSmoothly = (idx: number) => {
    draggingRef.current = false;
    setDragging(false);
    targetRef.current = indexToPos(idx);
    commitIdx(idx);
    ensureSpringRunning();
  };

  const handleTrackKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const cur = activeIdxRef.current;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      selectStopSmoothly(Math.min(STOP_COUNT - 1, cur + 1));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      selectStopSmoothly(Math.max(0, cur - 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      selectStopSmoothly(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      selectStopSmoothly(STOP_COUNT - 1);
    }
  };

  const activeIdx = levelToIndex(level);
  const activeMeta = PRISM_EFFORT_LEVELS[activeIdx] ?? PRISM_EFFORT_LEVELS[0];

  // Continuous optical cross-morph weights derived from live spring `visualPos`
  const crystalMix = clamp01(1 - visualPos / 0.34);
  const nebulaMix = clamp01((visualPos - 0.04) / 0.28);
  const thumbStretchX = 1 + Math.min(0.18, Math.abs(velocity) * 0.045);
  const thumbScaleY = 1 / Math.sqrt(thumbStretchX);
  const thumbScaleBase = dragging ? 1.12 : 1;

  return (
    <div className={styles.wrap} ref={wrapRef}>
      <button
        type="button"
        data-testid="evix-effort-slider-trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`${styles.trigger} ${activeMeta.isCrystal ? styles.triggerCrystal : styles.triggerStarfield}`}
        title={activeMeta.desc}
        onClick={() => setOpen(v => !v)}
      >
        <span className={styles.triggerGlyph} aria-hidden="true">
          {activeMeta.isCrystal ? '◆' : '✦'}
        </span>
        <span>{activeMeta.shortLabel}</span>
      </button>

      {open && (
        <div
          className={styles.popover}
          data-testid="evix-effort-slider-popover"
          role="dialog"
          aria-label="推理与实证深度光学滑块"
        >
          <div className={styles.head}>
            <span className={styles.headLabel}>推理与实证深度</span>
            <span
              className={crystalMix > 0.5 ? styles.badgeCrystal : styles.badgeStar}
            >
              {activeMeta.shortLabel}
            </span>
          </div>

          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label="拖动或按键平滑切换推理与实证深度"
            aria-valuemin={0}
            aria-valuemax={STOP_COUNT - 1}
            aria-valuenow={activeIdx}
            aria-valuetext={activeMeta.label}
            data-testid="evix-effort-slider-track"
            data-dragging={dragging ? 'true' : 'false'}
            data-progress={visualPos.toFixed(3)}
            className={`${styles.trackShell} ${dragging ? styles.trackDragging : ''}`}
            onPointerDown={handleTrackPointerDown}
            onPointerMove={handleTrackPointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            onKeyDown={handleTrackKeyDown}
          >
            {/* Layer 1: Deep Ionized Nebula Base + Continuous Energy Fill */}
            <div className={styles.nebulaBase} aria-hidden="true">
              <span
                className={styles.nebulaFill}
                style={{
                  width: `calc(28px + (100% - 28px) * ${visualPos.toFixed(4)})`,
                  opacity: Math.max(0.16, nebulaMix),
                }}
              />
              {STARS.map((st, idx) => {
                const reveal = clamp01((visualPos - (st.x - 0.14)) / 0.16) * nebulaMix;
                if (reveal <= 0.01) return null;
                return (
                  <span
                    key={idx}
                    className={styles.starDot}
                    style={{
                      left: `${st.x * 100}%`,
                      top: `${st.y}%`,
                      width: `${st.size}px`,
                      height: `${st.size}px`,
                      opacity: reveal,
                      transform: `translate(-50%, -50%) scale(${(0.4 + reveal * 0.7).toFixed(3)})`,
                      animationDelay: `${st.delay}s`,
                    }}
                  />
                );
              })}
            </div>

            {/* Layer 2: Refractive Faceted Crystal Overlay (smoothly cross-fades out as you drag right) */}
            <div
              className={styles.crystalLayer}
              style={{ opacity: crystalMix }}
              aria-hidden="true"
            >
              <span
                className={styles.crystalFacetA}
                style={{
                  transform: `translateX(${(visualPos * 38).toFixed(1)}px)`,
                }}
              />
              <span className={styles.crystalFacetB} />
              <span className={styles.crystalSheen} />
              <span className={styles.crystalLock}>31阶</span>
            </div>

            {/* Detent notch dots along the track */}
            <div className={styles.detentRail} aria-hidden="true">
              {STOP_POSITIONS.map((sp, i) => (
                <span
                  key={i}
                  className={styles.detentDot}
                  style={{
                    left: `calc(16px + (100% - 32px) * ${sp})`,
                    opacity: Math.abs(visualPos - sp) < 0.09 ? 0 : 0.42,
                  }}
                />
              ))}
            </div>

            {/* Layer 3: Continuous Spring-Driven Optical Thumb (morphs crystal diamond <-> luminous nebula orb) */}
            <span
              className={`${styles.thumbOrb} ${crystalMix > 0.5 ? styles.thumbCrystal : styles.thumbNebula}`}
              style={{
                left: `calc(16px + (100% - 32px) * ${visualPos.toFixed(4)})`,
                transform: `translate(-50%, -50%) scale(${(thumbScaleBase * thumbStretchX).toFixed(3)}, ${(thumbScaleBase * thumbScaleY).toFixed(3)})`,
              }}
              aria-hidden="true"
            >
              <span
                className={styles.thumbCoreGlyph}
                style={{ opacity: crystalMix > 0.5 ? 0.92 : 0 }}
              >
                ◆
              </span>
            </span>
          </div>

          <div className={styles.ticksRow}>
            {PRISM_EFFORT_LEVELS.map((opt, idx) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`effort-stop-${opt.id}`}
                className={opt.id === level ? styles.tickActive : styles.tick}
                onClick={() => selectStopSmoothly(idx)}
              >
                {opt.shortLabel}
              </button>
            ))}
          </div>

          <p className={styles.desc}>{activeMeta.desc}</p>

          {onOpenPeriodic && (
            <button
              type="button"
              className={styles.periodicLink}
              onClick={() => {
                setOpen(false);
                onOpenPeriodic();
              }}
            >
              打开 31 阶实证模型元素周期表 ↗
            </button>
          )}
        </div>
      )}
    </div>
  );
}
