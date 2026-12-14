'use client';

import { useEffect, useRef } from 'react';
import {
  PRISM_ACCENTS,
  paletteModeOf,
  type PrismAccentId,
  type PrismPaletteId,
} from '@/lib/ide/prism-appearance';

type Props = {
  palette: PrismPaletteId;
  accent: PrismAccentId;
  intensity: number;
  enabled: boolean;
  className?: string;
};

const GLYPHS = '0123456789αβχΣμσρR²pFtnN=±·+';

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = Number.parseInt(clean, 16);
  if (Number.isNaN(n)) return [13, 110, 104];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Clean-room Canvas2D empirical character-matrix ripple & horizon glow layer:
 * - Zero external dependencies, zero WebGL context overhead.
 * - Tracks parent pointer for smooth radial optical wave ripples.
 * - Automatically suspends to 0fps when hidden, disabled, or prefers-reduced-motion.
 */
export default function IdePrismRippleCanvas({
  palette,
  accent,
  intensity,
  enabled,
  className,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !enabled || intensity <= 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isDark = paletteModeOf(palette) === 'dark';
    const accentMeta = PRISM_ACCENTS.find(a => a.id === accent) ?? PRISM_ACCENTS[0];
    const [ar, ag, ab] = hexToRgb(isDark ? accentMeta.darkHex : accentMeta.lightHex);
    const [sr, sg, sb] = isDark ? [129, 140, 248] : [37, 99, 235];
    const alphaScale = Math.max(0.18, Math.min(1.25, intensity / 68));

    let width = 0;
    let height = 0;
    let cols = 0;
    let rows = 0;
    let seeds: Uint8Array = new Uint8Array(0);
    const cellW = 16;
    const cellH = 20;

    type Ripple = { x: number; y: number; born: number; strength: number };
    const ripples: Ripple[] = [];
    let pointerX = -9999;
    let pointerY = -9999;
    let lastRippleAt = 0;
    let rafId = 0;
    let running = true;
    let lastFrameAt = 0;

    const rebuildGrid = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = Math.max(320, Math.round(rect.width));
      height = Math.max(240, Math.round(rect.height));
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(width / cellW);
      rows = Math.ceil(height / cellH);
      seeds = new Uint8Array(cols * rows);
      for (let i = 0; i < seeds.length; i++) {
        seeds[i] = (i * 37 + ((i >> 3) * 19)) % GLYPHS.length;
      }
    };

    const drawFrame = (now: number) => {
      ctx.clearRect(0, 0, width, height);

      const t = now * 0.001;
      // 1. Subtle bottom harmonic horizon band
      const horizonY = height * 0.92;
      const grad = ctx.createRadialGradient(
        width * (0.48 + Math.sin(t * 0.35) * 0.08),
        horizonY,
        12,
        width * 0.5,
        horizonY,
        Math.max(width * 0.58, 360),
      );
      const baseGlow = (isDark ? 0.24 : 0.14) * alphaScale;
      grad.addColorStop(0, `rgba(${ar}, ${ag}, ${ab}, ${baseGlow.toFixed(3)})`);
      grad.addColorStop(0.45, `rgba(${sr}, ${sg}, ${sb}, ${(baseGlow * 0.55).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      // 2. Empirical glyph field with gentle horizon illumination + interactive radial wave ripples
      ctx.font = '500 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';

      // Prune expired ripples
      for (let i = ripples.length - 1; i >= 0; i--) {
        if (now - ripples[i].born > 1700) ripples.splice(i, 1);
      }

      const glyphStepX = cols > 72 ? 2 : 1;
      for (let r = 0; r < rows; r++) {
        const cy = r * cellH + cellH * 0.5;
        const vRatio = cy / height;
        // Concentrate visibility toward bottom horizon + edges so center typography stays crystal-clear
        const horizonWeight = Math.pow(Math.max(0, vRatio), 1.65);
        for (let c = 0; c < cols; c += glyphStepX) {
          const cx = c * cellW + cellW * 0.5;
          const hDist = Math.abs(cx / width - 0.5) * 2;
          const edgeWeight = Math.pow(hDist, 1.8) * 0.32;

          let wave =
            (Math.sin(c * 0.24 + t * 0.85) * Math.cos(r * 0.28 - t * 0.55) + 1) * 0.5;
          let rippleBoost = 0;

          if (pointerX > -1000) {
            const dx = cx - pointerX;
            const dy = cy - pointerY;
            const dist = Math.hypot(dx, dy);
            if (dist < 190) {
              rippleBoost += (1 - dist / 190) * 0.48;
            }
          }

          for (let k = 0; k < ripples.length; k++) {
            const rp = ripples[k];
            const age = (now - rp.born) / 1000;
            const radius = age * 240;
            const d = Math.abs(Math.hypot(cx - rp.x, cy - rp.y) - radius);
            if (d < 46) {
              const decay = Math.max(0, 1 - age / 1.7);
              rippleBoost += (1 - d / 46) * decay * rp.strength;
            }
          }

          const visibility = (horizonWeight * 0.62 + edgeWeight + rippleBoost * 0.85) * (0.55 + wave * 0.45);
          if (visibility < 0.08) continue;

          const baseAlpha = (isDark ? 0.26 : 0.17) * alphaScale;
          const alpha = Math.min(isDark ? 0.72 : 0.46, visibility * baseAlpha + rippleBoost * 0.38);
          if (alpha < 0.025) continue;

          const idx = r * cols + c;
          const shift = Math.floor(t * 0.7 + rippleBoost * 5);
          const ch = GLYPHS[(seeds[idx] + shift) % GLYPHS.length];
          const mix = Math.min(1, rippleBoost * 1.4 + horizonWeight * 0.65);
          const cr = Math.round((isDark ? 148 : 96) * (1 - mix) + ar * mix);
          const cg = Math.round((isDark ? 163 : 112) * (1 - mix) + ag * mix);
          const cb = Math.round((isDark ? 184 : 132) * (1 - mix) + ab * mix);

          ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`;
          ctx.fillText(ch, cx, cy);
        }
      }
    };

    const loop = (now: number) => {
      if (!running) return;
      if (document.hidden) {
        rafId = 0;
        return;
      }
      // 30fps soft cadence gives liquid optical flow with minimal battery draw
      if (now - lastFrameAt >= 33) {
        lastFrameAt = now;
        drawFrame(now);
      }
      rafId = window.requestAnimationFrame(loop);
    };

    const start = () => {
      if (!running || document.hidden) return;
      if (reducedMotion) {
        drawFrame(performance.now());
        return;
      }
      if (!rafId) {
        rafId = window.requestAnimationFrame(loop);
      }
    };

    const parent = canvas.parentElement;
    const onPointerMove = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) {
        pointerX = -9999;
        pointerY = -9999;
        return;
      }
      pointerX = x;
      pointerY = y;
      const now = performance.now();
      if (!reducedMotion && now - lastRippleAt > 260) {
        lastRippleAt = now;
        ripples.push({ x, y, born: now, strength: 0.72 });
        if (ripples.length > 5) ripples.shift();
      }
    };

    const onPointerDown = (e: MouseEvent) => {
      if (reducedMotion) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (x >= 0 && y >= 0 && x <= rect.width && y <= rect.height) {
        ripples.push({ x, y, born: performance.now(), strength: 1.0 });
        if (ripples.length > 6) ripples.shift();
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        start();
      }
    };

    rebuildGrid();
    start();

    const ro = new ResizeObserver(() => {
      rebuildGrid();
      if (reducedMotion) drawFrame(performance.now());
    });
    if (parent) ro.observe(parent);
    parent?.addEventListener('mousemove', onPointerMove, { passive: true });
    parent?.addEventListener('mousedown', onPointerDown, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      running = false;
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      parent?.removeEventListener('mousemove', onPointerMove);
      parent?.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [palette, accent, intensity, enabled]);

  if (!enabled || intensity <= 0) return null;

  return (
    <canvas
      ref={canvasRef}
      className={className}
      aria-hidden="true"
      data-testid="evix-prism-ripple-canvas"
    />
  );
}
