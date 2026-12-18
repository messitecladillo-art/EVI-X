'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  parseEditorContent,
  type EditorContent,
  type Slide,
} from '@/lib/editor-model';
import { figureInk } from '@/lib/figure-palette';
import { figureSVG } from '@/lib/report-figures';
import type { SectionIllustration } from '@/lib/page-art-schema';
import type { ResultSnapshot } from '@/lib/research-quality';

type Props = {
  report: EditorContent;
  onUpdateReport: (next: EditorContent, message?: string) => void;
  onExportPptx?: () => void;
  onOpenDefense?: () => void;
};

const LAYOUT_LABELS: Record<string, string> = {
  cover: '封面主视觉',
  problem: '破题张力',
  content: '核心论点',
  'two-column': '双栏对照',
  chart: '实证图表',
  comparison: '稳健对照',
  segments: '分群画像',
  insight: '母洞察',
  action: '四要素施策',
  closing: '致谢与边界',
};

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function splitBullets(raw: string): string[] {
  return String(raw || '')
    .split(/\r?\n/u)
    .map(l => l.replace(/^\s*(?:[-*•·]|\d+[.、)])\s*/u, '').trim())
    .filter(Boolean);
}

function SlideVisualSlot({
  slide,
  report,
  resultsById,
  illsByResultId,
  fallbackResult,
  primaryHex,
}: {
  slide: Slide;
  report: EditorContent;
  resultsById: Map<string, ResultSnapshot>;
  illsByResultId: Map<string, SectionIllustration>;
  fallbackResult?: ResultSnapshot;
  primaryHex: string;
}) {
  const [svgMarkup, setSvgMarkup] = useState<string | null>(null);

  const linkedResultId = useMemo(() => {
    const objId = slide.objects?.find(o => o.evidenceId)?.evidenceId;
    if (objId) return objId;
    return fallbackResult?.id ?? null;
  }, [slide.objects, fallbackResult]);

  const illustration = linkedResultId ? illsByResultId.get(linkedResultId) : undefined;
  const snapshot = linkedResultId ? resultsById.get(linkedResultId) : undefined;

  useEffect(() => {
    let alive = true;
    if (illustration || !snapshot) {
      setSvgMarkup(null);
      return;
    }
    const ink = figureInk(report);
    void figureSVG(snapshot, 1, ink)
      .then(svg => {
        if (alive) setSvgMarkup(svg || null);
      })
      .catch(() => {
        if (alive) setSvgMarkup(null);
      });
    return () => {
      alive = false;
    };
  }, [illustration, snapshot, report]);

  if (illustration) {
    return (
      <div
        style={{
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          background: '#FFFFFF',
          borderRadius: 10,
          padding: 8,
          border: '1px solid rgba(15,23,42,0.1)',
          overflow: 'hidden',
        }}
      >
        <img
          src={`data:${illustration.mime};base64,${illustration.data}`}
          alt={illustration.note}
          style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
        />
      </div>
    );
  }

  if (svgMarkup) {
    return (
      <div
        style={{
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#FFFFFF',
          borderRadius: 10,
          padding: 8,
          border: '1px solid rgba(15,23,42,0.1)',
          overflow: 'hidden',
        }}
        dangerouslySetInnerHTML={{ __html: svgMarkup }}
      />
    );
  }

  if (snapshot) {
    return (
      <div
        style={{
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          gap: 8,
          padding: 14,
          borderRadius: 10,
          background: 'rgba(255,255,255,0.88)',
          border: `1px solid ${primaryHex}33`,
        }}
      >
        <div style={{ fontSize: 11, fontWeight: 700, color: primaryHex }}>{snapshot.title}</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          {snapshot.metrics.slice(0, 4).map(m => (
            <div key={m.label} style={{ padding: '6px 8px', borderRadius: 7, background: '#F8FAFC' }}>
              <div style={{ fontSize: 9.5, color: '#64748B' }}>{m.label}</div>
              <div style={{ fontSize: 14, fontWeight: 800, color: '#0F172A', fontFamily: 'monospace' }}>
                {m.value === null ? '—' : String(m.value)}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return null;
}

export default function IdeSlidesDeckStudio({
  report,
  onUpdateReport,
  onExportPptx,
  onOpenDefense,
}: Props) {
  const slides = report.slides ?? [];
  const [activeIdx, setActiveIdx] = useState(0);
  const [theaterMode, setTheaterMode] = useState(false);
  const [timerSec, setTimerSec] = useState(480);
  const [timerOn, setTimerOn] = useState(false);

  const safeIdx = Math.min(activeIdx, Math.max(0, slides.length - 1));
  const current = slides[safeIdx] ?? null;

  const primaryHex = report.figurePalette?.primary ?? '#8A3449';
  const secondaryHex = report.figurePalette?.secondary ?? '#1F4E78';
  const oppositeHex = report.figurePalette?.opposite ?? '#B5802A';

  const results = report.quality?.results ?? [];
  const resultsById = useMemo(() => new Map(results.map(r => [r.id, r])), [results]);
  const illsByResultId = useMemo(
    () => new Map((report.illustrations ?? []).map(i => [i.resultId, i])),
    [report.illustrations],
  );

  // Pick smart visual anchor per slide when slide.objects has no explicit chart bound yet
  const fallbackResultForSlide = useCallback(
    (idx: number, slide: Slide): ResultSnapshot | undefined => {
      if (slide.layout === 'cover' || slide.layout === 'closing') return undefined;
      const illResults = (report.illustrations ?? [])
        .map(ill => resultsById.get(ill.resultId))
        .filter((r): r is ResultSnapshot => Boolean(r));
      const pool = illResults.length > 0 ? illResults : results;
      if (pool.length === 0) return undefined;
      if (/样本|质控|抽样|效度/u.test(slide.title)) {
        return pool.find(r => /fornell|qc|freq|alpha/i.test(r.method)) ?? pool[0];
      }
      if (/预测|ROC|稳健|Oster|回归|驱动/u.test(slide.title)) {
        return pool.find(r => /model-pk|oster|regression|aipw/i.test(r.method)) ?? pool[idx % pool.length];
      }
      if (/分群|聚类|词云|画像|痛点/u.test(slide.title)) {
        return pool.find(r => /wordcloud|latent-profile|kmeans|ipa/i.test(r.method)) ?? pool[idx % pool.length];
      }
      if (/对策|施策|靶向|增益/u.test(slide.title)) {
        return pool.find(r => /uplift|policy|ipa/i.test(r.method)) ?? pool[idx % pool.length];
      }
      return pool[idx % pool.length];
    },
    [report.illustrations, results, resultsById],
  );

  // Keyboard navigation in Theater Mode
  useEffect(() => {
    if (!theaterMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTheaterMode(false);
      else if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        setActiveIdx(i => Math.min(slides.length - 1, i + 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setActiveIdx(i => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [theaterMode, slides.length]);

  // Live 8-min countdown in Theater Mode
  useEffect(() => {
    if (!timerOn) return;
    const id = window.setInterval(() => {
      setTimerSec(prev => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerOn]);

  const updateCurrentSlide = (patch: Partial<Slide>) => {
    if (!current) return;
    const nextSlides = slides.map((s, idx) => (idx === safeIdx ? { ...s, ...patch } : s));
    try {
      onUpdateReport(parseEditorContent({ ...report, slides: nextSlides }));
    } catch {
      onUpdateReport({ ...report, slides: nextSlides });
    }
  };

  const moveSlide = (dir: -1 | 1) => {
    const target = safeIdx + dir;
    if (target < 0 || target >= slides.length) return;
    const nextSlides = [...slides];
    const [picked] = nextSlides.splice(safeIdx, 1);
    nextSlides.splice(target, 0, picked);
    onUpdateReport({ ...report, slides: nextSlides }, `已移动第 ${safeIdx + 1} 页幻灯片`);
    setActiveIdx(target);
  };

  const renderSlideCard = (slide: Slide, idx: number, large: boolean) => {
    const isCover = slide.layout === 'cover' || idx === 0;
    const bullets = splitBullets(slide.body);
    const fb = fallbackResultForSlide(idx, slide);
    const hasVisual = !isCover && Boolean(slide.objects?.some(o => o.evidenceId) || fb);

    return (
      <div
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: '16 / 9',
          borderRadius: large ? 14 : 8,
          overflow: 'hidden',
          background: isCover ? '#FAF7F2' : '#FFFFFF',
          border: '1px solid rgba(15, 23, 42, 0.12)',
          boxShadow: large ? '0 18px 46px rgba(15,23,42,0.14)' : '0 3px 10px rgba(15,23,42,0.06)',
          display: 'flex',
          flexDirection: 'column',
          color: '#1E293B',
        }}
      >
        {/* Top accent hairline */}
        <div
          style={{
            height: large ? 5 : 3,
            background: `linear-gradient(90deg, ${primaryHex} 0%, ${secondaryHex} 65%, ${oppositeHex} 100%)`,
            flexShrink: 0,
          }}
        />

        {isCover ? (
          <div
            style={{
              position: 'relative',
              flex: 1,
              display: 'grid',
              gridTemplateColumns: report.coverImage ? '1.35fr 0.65fr' : '1fr',
              padding: large ? '32px 38px' : '10px 12px',
              gap: large ? 22 : 6,
              alignItems: 'center',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: large ? 12 : 4 }}>
              <div
                style={{
                  fontSize: large ? 11.5 : 7,
                  fontWeight: 700,
                  letterSpacing: '0.12em',
                  color: primaryHex,
                  textTransform: 'uppercase',
                }}
              >
                全国大学生市场调查与分析大赛 · 总决赛路演答辩稿
              </div>
              <div
                style={{
                  fontSize: large ? 24 : 9.5,
                  fontWeight: 800,
                  lineHeight: 1.3,
                  color: '#0F172A',
                  fontFamily: '"Noto Serif SC", "SimSun", serif',
                }}
              >
                {slide.title || report.title}
              </div>
              <div style={{ fontSize: large ? 13.5 : 7, color: '#475569', lineHeight: 1.55 }}>
                {slide.body || report.subtitle}
              </div>
              {large && (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
                  <span style={{ fontSize: 11.5, padding: '3px 10px', borderRadius: 99, background: `${primaryHex}16`, color: primaryHex, fontWeight: 600 }}>
                    锁定模型：{results.length} 项
                  </span>
                  <span style={{ fontSize: 11.5, padding: '3px 10px', borderRadius: 99, background: `${secondaryHex}16`, color: secondaryHex, fontWeight: 600 }}>
                    出版级插图：{(report.illustrations ?? []).length} 幅
                  </span>
                  <span style={{ fontSize: 11.5, padding: '3px 10px', borderRadius: 99, background: '#F1F5F9', color: '#334155', fontWeight: 600 }}>
                    盲审匿名赛队
                  </span>
                </div>
              )}
            </div>
            {report.coverImage && (
              <div style={{ height: '100%', maxHeight: large ? 310 : 76, borderRadius: 8, overflow: 'hidden', boxShadow: '0 8px 20px rgba(0,0,0,0.12)' }}>
                <img
                  src={`data:${report.coverImage.mime};base64,${report.coverImage.data}`}
                  alt="封面主视觉"
                  style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                />
              </div>
            )}
          </div>
        ) : (
          <div
            style={{
              flex: 1,
              padding: large ? '22px 30px 18px' : '7px 9px',
              display: 'flex',
              flexDirection: 'column',
              gap: large ? 12 : 4,
              minHeight: 0,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, borderBottom: `1px solid ${primaryHex}28`, paddingBottom: large ? 8 : 3 }}>
              <div
                style={{
                  fontSize: large ? 18 : 8.5,
                  fontWeight: 800,
                  color: '#0F172A',
                  lineHeight: 1.3,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: large ? 'normal' : 'nowrap',
                }}
              >
                {slide.title}
              </div>
              {large && (
                <span style={{ fontSize: 11, fontFamily: 'monospace', color: primaryHex, fontWeight: 700, flexShrink: 0 }}>
                  {String(idx + 1).padStart(2, '0')} / {String(slides.length).padStart(2, '0')}
                </span>
              )}
            </div>

            <div
              style={{
                flex: 1,
                minHeight: 0,
                display: 'grid',
                gridTemplateColumns: large && hasVisual ? '1.05fr 0.95fr' : '1fr',
                gap: large ? 18 : 4,
                alignItems: 'stretch',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: large ? 8 : 2, overflow: 'hidden' }}>
                <ul
                  style={{
                    margin: 0,
                    paddingLeft: large ? 18 : 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: large ? 7 : 2,
                    fontSize: large ? 13 : 6.5,
                    lineHeight: large ? 1.55 : 1.3,
                    color: '#334155',
                  }}
                >
                  {(bullets.length ? bullets : [slide.body || '请填写本页核心实证论点']).slice(0, large ? 6 : 3).map((b, bi) => (
                    <li key={bi}>{b}</li>
                  ))}
                </ul>

                {slide.aside && large && (
                  <div
                    style={{
                      padding: '8px 12px',
                      borderRadius: 8,
                      background: `${primaryHex}0E`,
                      borderLeft: `3px solid ${primaryHex}`,
                      fontSize: 12,
                      color: '#1E293B',
                      lineHeight: 1.45,
                    }}
                  >
                    <strong style={{ color: primaryHex }}>实证锚点：</strong>
                    {slide.aside}
                  </div>
                )}
              </div>

              {large && hasVisual && (
                <SlideVisualSlot
                  slide={slide}
                  report={report}
                  resultsById={resultsById}
                  illsByResultId={illsByResultId}
                  fallbackResult={fb}
                  primaryHex={primaryHex}
                />
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  if (!current) {
    return (
      <div style={{ padding: 24, color: 'var(--ink-soft)', fontSize: 13 }}>
        当前尚未生成路演幻灯片，请上传问卷 CSV 并点击「国赛满血」一键生成 10 页路演答辩稿。
      </div>
    );
  }

  return (
    <div
      data-testid="evix-slides-deck-studio"
      style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 1120, margin: '0 auto' }}
    >
      {/* Top Toolbar */}
      <header
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          paddingBottom: 12,
          borderBottom: '1px solid var(--line)',
        }}
      >
        <div>
          <div style={{ fontSize: 11, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--ink-soft)' }}>
            16:9 NATIONAL FINALS ROADSHOW DECK STUDIO
          </div>
          <h2 style={{ margin: '3px 0 0', fontSize: 18, fontWeight: 700, color: 'var(--ink)' }}>
            总决赛 10 页路演幻灯片工坊（第 {safeIdx + 1}/{slides.length} 页 · {LAYOUT_LABELS[current.layout] ?? current.layout}）
          </h2>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, alignItems: 'center' }}>
          <button
            type="button"
            disabled={safeIdx === 0}
            onClick={() => moveSlide(-1)}
            style={{ padding: '5px 10px', borderRadius: 7, border: '1px solid var(--line)', background: 'transparent', color: 'var(--ink)', fontSize: 12, cursor: 'pointer' }}
          >
            ← 前移
          </button>
          <button
            type="button"
            disabled={safeIdx >= slides.length - 1}
            onClick={() => moveSlide(1)}
            style={{ padding: '5px 10px', borderRadius: 7, border: '1px solid var(--line)', background: 'transparent', color: 'var(--ink)', fontSize: 12, cursor: 'pointer' }}
          >
            后移 →
          </button>
          {onOpenDefense && (
            <button
              type="button"
              onClick={onOpenDefense}
              style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid var(--line-strong)', background: 'transparent', color: 'var(--ink)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
            >
              进入答辩竞技场
            </button>
          )}
          <button
            type="button"
            data-testid="evix-slides-theater-btn"
            onClick={() => setTheaterMode(true)}
            style={{ padding: '6px 13px', borderRadius: 8, border: `1px solid ${primaryHex}`, background: 'transparent', color: primaryHex, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
          >
            全屏路演放映
          </button>
          {onExportPptx && (
            <button
              type="button"
              data-testid="evix-slides-export-pptx"
              onClick={onExportPptx}
              style={{ padding: '6px 14px', borderRadius: 8, border: 'none', background: primaryHex, color: '#FFFFFF', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
            >
              导出 .pptx 路演稿
            </button>
          )}
        </div>
      </header>

      {/* Main 16:9 Stage */}
      <div>{renderSlideCard(current, safeIdx, true)}</div>

      {/* Horizontal Filmstrip */}
      <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 6 }}>
        {slides.map((sl, idx) => (
          <button
            key={sl.id}
            type="button"
            data-testid={`evix-slide-thumb-${idx + 1}`}
            onClick={() => setActiveIdx(idx)}
            style={{
              flex: '0 0 156px',
              padding: 4,
              borderRadius: 10,
              border: idx === safeIdx ? `2px solid ${primaryHex}` : '1px solid var(--line)',
              background: 'var(--surface)',
              cursor: 'pointer',
              textAlign: 'left',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            {renderSlideCard(sl, idx, false)}
            <span style={{ fontSize: 10.5, color: 'var(--ink-soft)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              P{idx + 1} · {sl.title}
            </span>
          </button>
        ))}
      </div>

      {/* Inline Editor & 4-Part Speaker Notes */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: 14,
          padding: 14,
          borderRadius: 12,
          background: 'color-mix(in srgb, var(--surface) 75%, transparent)',
          border: '1px solid var(--line)',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-soft)' }}>
            行动标题（Action Title）
            <input
              type="text"
              value={current.title}
              onChange={e => updateCurrentSlide({ title: e.target.value })}
              style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--paper)', color: 'var(--ink)', fontSize: 13 }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-soft)' }}>
            页内精炼要点（每行 1 条，严控文字墙）
            <textarea
              rows={4}
              value={current.body}
              onChange={e => updateCurrentSlide({ body: e.target.value })}
              style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--paper)', color: 'var(--ink)', fontSize: 12.5, lineHeight: 1.55 }}
            />
          </label>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-soft)' }}>
            页脚关键实证锚点（KPI / 口径）
            <input
              type="text"
              value={current.aside}
              onChange={e => updateCurrentSlide({ aside: e.target.value })}
              style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--paper)', color: 'var(--ink)', fontSize: 12.5 }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-soft)' }}>
            路演口播与评委防线备注（同步联动答辩提词台）
            <textarea
              rows={4}
              value={current.notes}
              onChange={e => updateCurrentSlide({ notes: e.target.value })}
              style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--paper)', color: 'var(--ink)', fontSize: 12.5, lineHeight: 1.55 }}
            />
          </label>
        </div>
      </div>

      {/* Full-Screen Dark Theater Mode */}
      {theaterMode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="16:9 全屏路演放映模式"
          data-testid="evix-slides-theater-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 140,
            background: '#0B0F17',
            color: '#F8FAFC',
            display: 'flex',
            flexDirection: 'column',
            padding: '18px 28px',
            gap: 14,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <strong style={{ fontSize: 14 }}>路演放映 · 第 {safeIdx + 1} / {slides.length} 页</strong>
              <span style={{ fontFamily: 'monospace', fontSize: 15, padding: '2px 10px', borderRadius: 99, background: timerSec <= 60 ? '#B91C1C' : '#0F766E' }}>
                {fmtClock(timerSec)}
              </span>
              <button
                type="button"
                onClick={() => setTimerOn(v => !v)}
                style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.25)', background: 'transparent', color: '#FFF', fontSize: 12, cursor: 'pointer' }}
              >
                {timerOn ? '暂停倒计时' : '开始 8 分钟倒计时'}
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                disabled={safeIdx === 0}
                onClick={() => setActiveIdx(i => Math.max(0, i - 1))}
                style={{ padding: '5px 12px', borderRadius: 7, border: '1px solid rgba(255,255,255,0.25)', background: 'transparent', color: '#FFF', fontSize: 12, cursor: 'pointer' }}
              >
                ← 上一页
              </button>
              <button
                type="button"
                disabled={safeIdx >= slides.length - 1}
                onClick={() => setActiveIdx(i => Math.min(slides.length - 1, i + 1))}
                style={{ padding: '5px 12px', borderRadius: 7, border: '1px solid rgba(255,255,255,0.25)', background: 'transparent', color: '#FFF', fontSize: 12, cursor: 'pointer' }}
              >
                下一页 →
              </button>
              <button
                type="button"
                onClick={() => setTheaterMode(false)}
                style={{ padding: '5px 12px', borderRadius: 7, border: 'none', background: '#EF4444', color: '#FFF', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
              >
                退出放映 (Esc)
              </button>
            </div>
          </div>

          <div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div style={{ width: 'min(1080px, 100%)' }}>{renderSlideCard(current, safeIdx, true)}</div>
          </div>

          {current.notes && (
            <div style={{ padding: '10px 16px', borderRadius: 10, background: 'rgba(255,255,255,0.08)', fontSize: 13, lineHeight: 1.6, maxHeight: 110, overflowY: 'auto' }}>
              <strong style={{ color: '#5EEAD4' }}>口播提词：</strong>
              {current.notes}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
