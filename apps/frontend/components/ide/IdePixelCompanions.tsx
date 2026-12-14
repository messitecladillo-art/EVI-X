'use client';

import { useEffect, useRef, useState } from 'react';
import {
  PRISM_COMPANIONS,
  type PrismCompanionId,
} from '@/lib/ide/prism-appearance';
import styles from './IdePixelCompanions.module.css';

type Props = {
  enabled: boolean;
  roster: readonly PrismCompanionId[];
  stacked: boolean;
  running: boolean;
  typingTick: number;
  modelsCount: number;
  onToggleStack: () => void;
};

const REACTIONS: Readonly<Record<PrismCompanionId, readonly string[]>> = {
  'prism-fox': ['31阶已就绪', '光学边界锁定', '四阶质控稳!'],
  'ink-cat': ['排印对齐中', '零模板味校验', '彩虹极光喵!'],
  'stat-duck': ['p < 0.001!', 'HC3 稳健过关', 'VIF < 3 达标'],
  'star-whale': ['65页红线充裕', '引证溯源完备', '喷泉加满算力'],
};

function CompanionSprite({
  id,
  rainbow,
}: {
  id: PrismCompanionId;
  rainbow: boolean;
}) {
  if (id === 'prism-fox') {
    return (
      <svg viewBox="0 0 16 12" width={30} height={22} shapeRendering="crispEdges" aria-hidden="true">
        <rect x="2" y="1" width="2" height="2" fill="#e07a5f" />
        <rect x="12" y="1" width="2" height="2" fill="#e07a5f" />
        <rect x="2" y="3" width="12" height="6" fill="#d97757" />
        <rect x="7" y="3" width="2" height="2" fill="#facc15" />
        <rect x="4" y="5" width="2" height="2" fill="#18181b" />
        <rect x="10" y="5" width="2" height="2" fill="#18181b" />
        <rect x="1" y="6" width="1" height="1" fill="#e07a5f" />
        <rect x="14" y="6" width="1" height="1" fill="#e07a5f" />
        <rect x="3" y="9" width="2" height="2" fill="#c25e42" />
        <rect x="6" y="9" width="2" height="2" fill="#c25e42" />
        <rect x="8" y="9" width="2" height="2" fill="#c25e42" />
        <rect x="11" y="9" width="2" height="2" fill="#c25e42" />
      </svg>
    );
  }
  if (id === 'ink-cat') {
    if (rainbow) {
      return (
        <svg viewBox="0 0 16 12" width={30} height={22} shapeRendering="crispEdges" aria-hidden="true">
          <rect x="2" y="1" width="2" height="2" fill="#f43f5e" />
          <rect x="12" y="1" width="2" height="2" fill="#8b5cf6" />
          <rect x="2" y="3" width="3" height="6" fill="#f97316" />
          <rect x="5" y="3" width="3" height="6" fill="#eab308" />
          <rect x="8" y="3" width="3" height="6" fill="#10b981" />
          <rect x="11" y="3" width="3" height="6" fill="#3b82f6" />
          <rect x="4" y="5" width="2" height="2" fill="#ffffff" />
          <rect x="10" y="5" width="2" height="2" fill="#ffffff" />
          <rect x="3" y="9" width="2" height="2" fill="#ec4899" />
          <rect x="11" y="9" width="2" height="2" fill="#6366f1" />
        </svg>
      );
    }
    return (
      <svg viewBox="0 0 16 12" width={30} height={22} shapeRendering="crispEdges" aria-hidden="true">
        <rect x="2" y="1" width="2" height="2" fill="#8b5cf6" />
        <rect x="12" y="1" width="2" height="2" fill="#8b5cf6" />
        <rect x="2" y="3" width="12" height="6" fill="#7c3aed" />
        <rect x="6" y="2" width="4" height="1" fill="#a78bfa" />
        <rect x="4" y="5" width="2" height="2" fill="#fef08a" />
        <rect x="10" y="5" width="2" height="2" fill="#fef08a" />
        <rect x="7" y="7" width="2" height="1" fill="#f472b6" />
        <rect x="3" y="9" width="2" height="2" fill="#5b21b6" />
        <rect x="11" y="9" width="2" height="2" fill="#5b21b6" />
      </svg>
    );
  }
  if (id === 'stat-duck') {
    return (
      <svg viewBox="0 0 16 12" width={30} height={22} shapeRendering="crispEdges" aria-hidden="true">
        <rect x="4" y="2" width="8" height="2" fill="#f59e0b" />
        <rect x="3" y="4" width="10" height="5" fill="#fbbf24" />
        <rect x="5" y="5" width="2" height="2" fill="#0f172a" />
        <rect x="10" y="5" width="2" height="2" fill="#0f172a" />
        <rect x="7" y="6" width="3" height="2" fill="#ea580c" />
        <rect x="5" y="1" width="6" height="1" fill="#0d9488" />
        <rect x="4" y="9" width="2" height="2" fill="#d97706" />
        <rect x="10" y="9" width="2" height="2" fill="#d97706" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 12" width={30} height={22} shapeRendering="crispEdges" aria-hidden="true">
      <rect x="7" y="0" width="2" height="2" fill="#7dd3fc" />
      <rect x="5" y="1" width="1" height="1" fill="#bae6fd" />
      <rect x="10" y="1" width="1" height="1" fill="#bae6fd" />
      <rect x="3" y="3" width="10" height="6" fill="#2563eb" />
      <rect x="1" y="5" width="2" height="3" fill="#3b82f6" />
      <rect x="4" y="7" width="8" height="2" fill="#93c5fd" />
      <rect x="5" y="5" width="2" height="1" fill="#ffffff" />
      <rect x="10" y="5" width="2" height="1" fill="#ffffff" />
      <rect x="13" y="4" width="2" height="2" fill="#1d4ed8" />
    </svg>
  );
}

export default function IdePixelCompanions({
  enabled,
  roster,
  stacked,
  running,
  typingTick,
  modelsCount,
  onToggleStack,
}: Props) {
  const [catClicks, setCatClicks] = useState(0);
  const [bubble, setBubble] = useState<{ id: PrismCompanionId; text: string } | null>(null);
  const [hoppingId, setHoppingId] = useState<PrismCompanionId | null>(null);
  const [typingBounce, setTypingBounce] = useState(false);
  const bubbleTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (typingTick === 0) return;
    setTypingBounce(true);
    const t = window.setTimeout(() => setTypingBounce(false), 320);
    return () => window.clearTimeout(t);
  }, [typingTick]);

  useEffect(() => {
    return () => {
      if (bubbleTimerRef.current) window.clearTimeout(bubbleTimerRef.current);
    };
  }, []);

  if (!enabled || roster.length === 0) return null;

  const rainbowUnlocked = catClicks >= 5 || modelsCount >= 31;

  const triggerPet = (id: PrismCompanionId) => {
    const nextClicks = id === 'ink-cat' ? catClicks + 1 : catClicks;
    if (id === 'ink-cat') setCatClicks(nextClicks);

    setHoppingId(id);
    window.setTimeout(() => setHoppingId(prev => (prev === id ? null : prev)), 360);

    const pool = REACTIONS[id];
    const msg =
      id === 'ink-cat' && nextClicks === 5
        ? '彩虹极光彩蛋已解锁!'
        : pool[(nextClicks + modelsCount) % pool.length];
    setBubble({ id, text: msg });
    if (bubbleTimerRef.current) window.clearTimeout(bubbleTimerRef.current);
    bubbleTimerRef.current = window.setTimeout(() => setBubble(null), 2200);
  };

  return (
    <div
      className={`${styles.rail} ${stacked ? styles.railStacked : ''} ${rainbowUnlocked ? styles.railRainbow : ''}`}
      data-testid="evix-pixel-companions"
      aria-label="像素科研伙伴互动栏"
    >
      {bubble && (
        <span className={styles.bubble} role="status" aria-live="polite">
          {bubble.text}
        </span>
      )}
      <div className={stacked ? styles.towerWrap : styles.rowWrap}>
        {roster.map((id, idx) => {
          const meta = PRISM_COMPANIONS.find(c => c.id === id);
          const isHopping = hoppingId === id;
          return (
            <button
              key={id}
              type="button"
              data-testid={`companion-${id}`}
              className={`${styles.petBtn} ${isHopping ? styles.petHop : ''} ${running ? styles.petBusy : ''} ${typingBounce && idx === 0 ? styles.petTyping : ''}`}
              title={`${meta?.name ?? id}（${meta?.role ?? '研究伙伴'}）· 点击互动 · 双击切换叠叠乐`}
              onClick={() => triggerPet(id)}
              onDoubleClick={onToggleStack}
            >
              <CompanionSprite id={id} rainbow={id === 'ink-cat' && rainbowUnlocked} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
