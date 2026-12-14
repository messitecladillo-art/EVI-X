'use client';

import { useEffect, useRef, useState } from 'react';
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

const STAR_COORDS: ReadonlyArray<{ x: number; y: number; s: number; tier: number }> = [
  { x: 10, y: 34, s: 2, tier: 1 },
  { x: 18, y: 68, s: 1.5, tier: 1 },
  { x: 28, y: 42, s: 2.5, tier: 1 },
  { x: 37, y: 26, s: 1.5, tier: 1 },
  { x: 44, y: 70, s: 2, tier: 2 },
  { x: 52, y: 36, s: 2.5, tier: 2 },
  { x: 60, y: 62, s: 1.5, tier: 2 },
  { x: 67, y: 28, s: 2, tier: 2 },
  { x: 74, y: 54, s: 2.5, tier: 3 },
  { x: 80, y: 32, s: 1.5, tier: 3 },
  { x: 85, y: 72, s: 2, tier: 3 },
  { x: 90, y: 46, s: 2.5, tier: 3 },
];

export default function IdeEffortOpticalSlider({ level, onChange, onOpenPeriodic }: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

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

  const activeIdx = Math.max(
    0,
    PRISM_EFFORT_LEVELS.findIndex(item => item.id === level),
  );
  const activeMeta = PRISM_EFFORT_LEVELS[activeIdx] ?? PRISM_EFFORT_LEVELS[0];
  const fillPct = activeIdx === 0 ? 100 : Math.round((activeIdx / (PRISM_EFFORT_LEVELS.length - 1)) * 100);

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
              className={activeMeta.isCrystal ? styles.badgeCrystal : styles.badgeStar}
            >
              {activeMeta.shortLabel}
            </span>
          </div>

          <div
            className={`${styles.trackShell} ${activeMeta.isCrystal ? styles.trackCrystal : styles.trackStarfield}`}
          >
            {activeMeta.isCrystal ? (
              <div className={styles.crystalBeam} aria-hidden="true">
                <span className={styles.crystalFacetA} />
                <span className={styles.crystalFacetB} />
                <span className={styles.crystalSheen} />
                <span className={styles.crystalLock}>31阶</span>
              </div>
            ) : (
              <div className={styles.nebulaTrack} aria-hidden="true">
                <span
                  className={styles.nebulaFill}
                  style={{ width: `${Math.max(22, fillPct)}%` }}
                />
                {STAR_COORDS.filter(st => st.tier <= activeIdx).map((st, idx) => (
                  <span
                    key={idx}
                    className={styles.starDot}
                    style={{
                      left: `${st.x}%`,
                      top: `${st.y}%`,
                      width: `${st.s * 1.4}px`,
                      height: `${st.s * 1.4}px`,
                    }}
                  />
                ))}
                <span
                  className={styles.nebulaOrb}
                  style={{ left: `calc(${Math.max(14, Math.min(92, fillPct))}% - 10px)` }}
                />
              </div>
            )}

            <div className={styles.stopsOverlay} role="radiogroup" aria-label="选择实证推理档位">
              {PRISM_EFFORT_LEVELS.map((opt, idx) => (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={opt.id === level}
                  data-testid={`effort-stop-${opt.id}`}
                  className={styles.stopHit}
                  title={opt.label}
                  onClick={() => onChange(opt.id)}
                >
                  <span className={styles.srOnly}>{`${idx + 1}. ${opt.label}`}</span>
                </button>
              ))}
            </div>
          </div>

          <div className={styles.ticksRow}>
            {PRISM_EFFORT_LEVELS.map(opt => (
              <button
                key={opt.id}
                type="button"
                className={opt.id === level ? styles.tickActive : styles.tick}
                onClick={() => onChange(opt.id)}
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
