'use client';

import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import dynamic from 'next/dynamic';
import {
  applyReportFrame,
  parseEditorContent,
  type EditorContent,
} from '@/lib/editor-model';
import type { FigurePalette } from '@/lib/figure-palette';
import {
  DOMAIN_VISUAL_PRESETS,
  type DomainVisualPreset,
} from '@/lib/ide/report-visual-packager';
import {
  imageSize,
  parseCoverImage,
  parseFrameImage,
  type CoverImage,
  type FrameImage,
} from '@/lib/page-art-schema';
import type { ProjectVisualStyle } from '@/lib/report-figure-schema';

const ReportFramePanel = dynamic(() => import('@/components/editors/ReportFramePanel'), {
  ssr: false,
  loading: () => <p style={{ padding: 12, color: 'var(--ink-soft)' }}>正在载入矢量绘制页框工坊…</p>,
});

type Props = {
  report: EditorContent;
  visualStyle: ProjectVisualStyle;
  reviewerName: string;
  onUpdateReport: (next: EditorContent, message?: string) => void;
};

type CoverBackdropId = DomainVisualPreset['id'] | 'custom' | 'none';
type FrameChoiceId = 'burgundy-frame' | 'blue-frame' | 'teal-frame' | 'none' | 'drawn';
type CoverMode = 'editorial-overlay' | 'bezier-assemble';

const TYPOGRAPHY_STYLES: ReadonlyArray<{
  id: string;
  label: string;
  desc: string;
}> = [
  { id: 'sculpted_orbit', label: '雕塑轨弧大字', desc: '现代期刊主视觉弧线构图' },
  { id: 'editorial_serif', label: '典雅衬线大刊', desc: '学术白皮书左对齐权威版式' },
  { id: 'cinnabar_vertical', label: '朱砂竖排印章', desc: '新中式人文与文旅专题竖题' },
  { id: 'xuan_calligraphy', label: '宣纸手书长锋', desc: '文化田野与社会议题书法感' },
  { id: 'staggered_poster', label: '错落海报字组', desc: '青年与消费活力错落构图' },
  { id: 'modern_geometric', label: '几何锐角数智', desc: '新能源与人工智能科技质感' },
];

const FRAME_CHOICES: ReadonlyArray<{
  id: Exclude<FrameChoiceId, 'drawn'>;
  label: string;
  desc: string;
  path: string | null;
  presetId: DomainVisualPreset['id'];
}> = [
  {
    id: 'burgundy-frame',
    label: '朱砂双线四角云纹',
    desc: '经典双线外框 + 留白区四角细纹，零正文遮挡',
    path: '/art/candidates/frame-cand-b.png',
    presetId: 'burgundy-editorial',
  },
  {
    id: 'blue-frame',
    label: '群青鎏金几何角饰',
    desc: '理性几何边角，适配新能源/数智/城市专题',
    path: '/art/frame-blue-geometric-a4.png',
    presetId: 'blue-editorial',
  },
  {
    id: 'teal-frame',
    label: '黛青丝带轻盈角纹',
    desc: '清雅人文丝带边角，适配康养/教育/民生专题',
    path: '/art/candidates/frame-cand-a.png',
    presetId: 'teal-editorial',
  },
  {
    id: 'none',
    label: '无框极简学术版心',
    desc: '仅保留页眉细线与页脚页码，纯白纸面质感',
    path: null,
    presetId: 'teal-editorial',
  },
];

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function upperHex(hex: string, fallback: string): string {
  const clean = (hex || '').trim().toUpperCase();
  return /^#[0-9A-F]{6}$/.test(clean) ? clean : fallback;
}

export default function IdeCoverFrameStudio({
  report,
  visualStyle,
  reviewerName,
  onUpdateReport,
}: Props) {
  const initialPresetId: DomainVisualPreset['id'] =
    report.accent === 'burgundy'
      ? 'burgundy-editorial'
      : report.accent === 'blue'
        ? 'blue-editorial'
        : 'teal-editorial';

  const [backdropId, setBackdropId] = useState<CoverBackdropId>(initialPresetId);
  const [frameChoice, setFrameChoice] = useState<FrameChoiceId>(
    report.reportFrame
      ? 'drawn'
      : report.frameImage
        ? report.accent === 'burgundy'
          ? 'burgundy-frame'
          : report.accent === 'blue'
            ? 'blue-frame'
            : 'teal-frame'
        : 'none',
  );
  const [coverMode, setCoverMode] = useState<CoverMode>('editorial-overlay');
  const [typographyStyle, setTypographyStyle] = useState<string>('editorial_serif');
  const [inkMode, setInkMode] = useState<'auto' | 'dark' | 'light'>('auto');
  const [coverTitle, setCoverTitle] = useState<string>(report.title || '全国市场调查与实证分析报告');
  const [coverSubtitle, setCoverSubtitle] = useState<string>(
    report.subtitle || '基于多阶段抽样与多模型交叉验证的实证研究',
  );
  const [competitionName, setCompetitionName] = useState<string>(
    '全国大学生市场调查与分析大赛参赛作品',
  );
  const [teamName, setTeamName] = useState<string>('匿名评审赛队');

  const [customCoverDataUrl, setCustomCoverDataUrl] = useState<string | null>(null);
  const [customCoverBytes, setCustomCoverBytes] = useState<{
    base64: string;
    mime: 'image/png' | 'image/jpeg';
    width: number;
    height: number;
  } | null>(null);

  const [assembledPreviewUrl, setAssembledPreviewUrl] = useState<string | null>(null);
  const [assembledCoverImage, setAssembledCoverImage] = useState<CoverImage | null>(null);
  const [assembledPalette, setAssembledPalette] = useState<FigurePalette | null>(null);

  const [busy, setBusy] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [showDrawnStudio, setShowDrawnStudio] = useState<boolean>(Boolean(report.reportFrame));
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const activePreset = useMemo<DomainVisualPreset>(() => {
    if (backdropId === 'burgundy-editorial' || backdropId === 'blue-editorial' || backdropId === 'teal-editorial') {
      return DOMAIN_VISUAL_PRESETS[backdropId];
    }
    return DOMAIN_VISUAL_PRESETS[initialPresetId];
  }, [backdropId, initialPresetId]);

  const currentCoverPreviewSrc = useMemo(() => {
    if (coverMode === 'bezier-assemble' && assembledPreviewUrl) return assembledPreviewUrl;
    if (backdropId === 'custom' && customCoverDataUrl) return customCoverDataUrl;
    if (backdropId === 'none') return null;
    if (backdropId === 'burgundy-editorial' || backdropId === 'blue-editorial' || backdropId === 'teal-editorial') {
      return DOMAIN_VISUAL_PRESETS[backdropId].coverPath;
    }
    if (report.coverImage) {
      return `data:${report.coverImage.mime};base64,${report.coverImage.data}`;
    }
    return activePreset.coverPath;
  }, [assembledPreviewUrl, backdropId, coverMode, customCoverDataUrl, report.coverImage, activePreset]);

  const currentFramePreviewSrc = useMemo(() => {
    if (frameChoice === 'none' || frameChoice === 'drawn') return null;
    return FRAME_CHOICES.find(f => f.id === frameChoice)?.path ?? null;
  }, [frameChoice]);

  const activePalette = useMemo(() => {
    if (assembledPalette) return assembledPalette;
    return {
      schema: 'FigurePalette/v1' as const,
      primary: activePreset.ink.primary,
      secondary: activePreset.ink.secondary,
      opposite: activePreset.ink.opposite,
      source: 'cover' as const,
    };
  }, [activePreset, assembledPalette]);

  const handleUploadBackdrop = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 4_000_000) {
      setStatusMsg('封面图片超过 4MB 上限，请压缩至 2MB 以内后再上传。');
      return;
    }
    const mime: 'image/png' | 'image/jpeg' = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const buf = new Uint8Array(await file.arrayBuffer());
    const dim = imageSize(buf, mime);
    if (!dim) {
      setStatusMsg('未能识别该图片的宽高尺寸，请上传标准 PNG 或 JPEG 文件。');
      return;
    }
    const base64 = bytesToBase64(buf);
    setCustomCoverBytes({ base64, mime, width: dim.width, height: dim.height });
    setCustomCoverDataUrl(`data:${mime};base64,${base64}`);
    setBackdropId('custom');
    setAssembledPreviewUrl(null);
    setAssembledCoverImage(null);
    setStatusMsg(`已载入自定义底图（${dim.width}×${dim.height}px），可直接应用或合成矢量书法标题。`);
  };

  const fetchBackdropBase64 = async (): Promise<{
    base64: string;
    mime: 'image/png' | 'image/jpeg';
    width: number;
    height: number;
  } | null> => {
    if (backdropId === 'none') return null;
    if (backdropId === 'custom' && customCoverBytes) return customCoverBytes;
    const url = activePreset.coverPath;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`读取内置大刊底图失败 (${resp.status})`);
    const bytes = new Uint8Array(await resp.arrayBuffer());
    const dim = imageSize(bytes, 'image/png');
    if (!dim) throw new Error('内置底图尺寸异常');
    return { base64: bytesToBase64(bytes), mime: 'image/png', width: dim.width, height: dim.height };
  };

  const handleAssembleBezierCover = async () => {
    setBusy('正在调用后端贝塞尔矢量书法引擎合成封面…');
    setStatusMsg(null);
    try {
      const backdrop = await fetchBackdropBase64();
      const payload: Record<string, unknown> = {
        mode: 'layered_assembly',
        title: coverTitle.trim() || report.title,
        subtitle: coverSubtitle.trim(),
        competitionName: competitionName.trim(),
        teamName: teamName.trim() || '匿名评审赛队',
        typographyStyle,
        accent: activePreset.accent,
        accentHex: activePreset.ink.primary,
        inkMode,
      };
      if (backdrop) {
        payload.backdropDataUrl = `data:${backdrop.mime};base64,${backdrop.base64}`;
      }
      const res = await fetch('/api/reports/cover-assemble', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        let msg = `封面合成接口返回 ${res.status}`;
        try {
          const j = (await res.json()) as { error?: { message?: string }; detail?: string };
          msg = j.error?.message || j.detail || msg;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      const data = (await res.json()) as {
        coverImage?: Record<string, unknown>;
        figurePalette?: Record<string, unknown>;
        assembledDataUrl?: string;
      };
      if (data.coverImage) {
        const parsedCover = parseCoverImage(data.coverImage);
        setAssembledCoverImage(parsedCover);
        setAssembledPreviewUrl(
          data.assembledDataUrl || `data:${parsedCover.mime};base64,${parsedCover.data}`,
        );
      }
      if (data.figurePalette && typeof data.figurePalette.primary === 'string') {
        setAssembledPalette({
          schema: 'FigurePalette/v1',
          primary: upperHex(String(data.figurePalette.primary), activePreset.ink.primary),
          secondary: upperHex(String(data.figurePalette.secondary ?? ''), activePreset.ink.secondary),
          opposite: upperHex(String(data.figurePalette.opposite ?? ''), activePreset.ink.opposite),
          source: 'cover',
        });
      }
      setCoverMode('bezier-assemble');
      setStatusMsg('已完成真贝塞尔矢量书法封面合成并同步提取封面主色板，点击下方「应用装帧」即可写入报告。');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '矢量封面合成失败，请检查后端服务状态。');
    } finally {
      setBusy(null);
    }
  };

  const handleApplyStudioPackage = async () => {
    setBusy('正在写入封面、透明 A4 页框与全书同源配色…');
    setStatusMsg(null);
    try {
      let nextCover: CoverImage | undefined;
      if (backdropId === 'none') {
        nextCover = undefined;
      } else if (coverMode === 'bezier-assemble' && assembledCoverImage) {
        nextCover = assembledCoverImage;
      } else {
        const backdrop = await fetchBackdropBase64();
        if (backdrop) {
          nextCover = parseCoverImage({
            schema: 'CoverImage/v1',
            mime: backdrop.mime,
            data: backdrop.base64,
            widthPx: backdrop.width,
            heightPx: backdrop.height,
            note:
              backdropId === 'custom'
                ? '用户自定义无字艺术封面底图（标题由排版引擎清晰叠加）'
                : activePreset.coverNote,
          });
        }
      }

      let nextFrame: FrameImage | undefined;
      const keepDrawnFrame = frameChoice === 'drawn';
      if (!keepDrawnFrame && frameChoice !== 'none') {
        const chosen = FRAME_CHOICES.find(f => f.id === frameChoice);
        if (chosen?.path) {
          const resp = await fetch(chosen.path);
          if (!resp.ok) throw new Error(`读取透明页框失败 (${resp.status})`);
          const bytes = new Uint8Array(await resp.arrayBuffer());
          const dim = imageSize(bytes, 'image/png');
          if (dim) {
            const fPreset = DOMAIN_VISUAL_PRESETS[chosen.presetId];
            nextFrame = parseFrameImage({
              schema: 'FrameImage/v1',
              mime: 'image/png',
              data: bytesToBase64(bytes),
              widthPx: dim.width,
              heightPx: dim.height,
              note: fPreset.frameNote,
              palette: {
                primary: activePalette.primary,
                secondary: activePalette.secondary,
                opposite: activePalette.opposite,
              },
            });
          }
        }
      }

      const nextStyle: ProjectVisualStyle = {
        schema: 'ProjectVisualStyle/v1',
        paletteId: activePreset.paletteId,
        version: 1,
      };

      const baseDraft: Record<string, unknown> = {
        ...report,
        version: 3,
        title: coverTitle.trim() || report.title,
        subtitle: coverSubtitle.trim(),
        accent: activePreset.accent,
        visualStyle: nextStyle,
        figurePalette: activePalette,
      };

      if (nextCover) {
        baseDraft.coverImage = nextCover;
      } else {
        delete baseDraft.coverImage;
      }

      if (!keepDrawnFrame) {
        delete baseDraft.reportFrame;
        if (nextFrame) {
          baseDraft.frameImage = nextFrame;
        } else {
          delete baseDraft.frameImage;
        }
      }

      const parsed = parseEditorContent(baseDraft);
      onUpdateReport(parsed, '已更新封面装帧、透明 A4 页框与全书同源图表配色');
      setStatusMsg('装帧已写入当前报告：A4 实时预览、Word 双卷与 XeLaTeX 印刷 PDF 将自动同步本次封面、页框与色板。');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '应用装帧时发生校验错误。');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 1120, margin: '0 auto' }}>
      <header
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          paddingBottom: 14,
          borderBottom: '1px solid var(--line)',
        }}
      >
        <div>
          <div style={{ fontSize: 11, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--ink-soft)' }}>
            EDITORIAL COVER &amp; A4 PAGE-FRAME ATELIER
          </div>
          <h2 style={{ margin: '4px 0 0', fontSize: 19, fontWeight: 700, color: 'var(--ink)' }}>
            封面装帧与透明 A4 页框工坊
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--ink-soft)' }}>
            双轨封面引擎（大刊无字叠字 / 后端真贝塞尔矢量书法）+ 透明外边距 A4 花边页框，全书三线表与图表自动继承同源色板。
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => void handleAssembleBezierCover()}
            style={{
              padding: '7px 14px',
              borderRadius: 8,
              border: '1px solid var(--accent)',
              background: 'transparent',
              color: 'var(--accent)',
              fontSize: 12.5,
              fontWeight: 600,
              cursor: busy ? 'wait' : 'pointer',
            }}
          >
            合成贝塞尔书法封面
          </button>
          <button
            type="button"
            disabled={Boolean(busy)}
            data-testid="evix-apply-cover-studio"
            onClick={() => void handleApplyStudioPackage()}
            style={{
              padding: '7px 16px',
              borderRadius: 8,
              border: 'none',
              background: activePalette.primary,
              color: '#FFFFFF',
              fontSize: 12.5,
              fontWeight: 600,
              cursor: busy ? 'wait' : 'pointer',
            }}
          >
            {busy ? '处理中…' : '应用装帧并同步全书配色'}
          </button>
        </div>
      </header>

      {(busy || statusMsg) && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: 'color-mix(in srgb, var(--accent) 8%, var(--paper))',
            border: '1px solid color-mix(in srgb, var(--accent) 26%, transparent)',
            fontSize: 12.5,
            color: 'var(--ink)',
          }}
        >
          {busy ?? statusMsg}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))',
          gap: 20,
          alignItems: 'start',
        }}
      >
        {/* Left Controls */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>1. 封面底图与色系基底</span>
              <input
                ref={uploadInputRef}
                type="file"
                accept="image/png,image/jpeg"
                hidden
                onChange={e => void handleUploadBackdrop(e)}
              />
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                style={{
                  fontSize: 12,
                  color: 'var(--accent)',
                  background: 'transparent',
                  border: '1px dashed var(--line-strong)',
                  borderRadius: 6,
                  padding: '3px 10px',
                  cursor: 'pointer',
                }}
              >
                + 上传本地底图 (.png/.jpg)
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(96px, 1fr))', gap: 10 }}>
              {(Object.values(DOMAIN_VISUAL_PRESETS) as DomainVisualPreset[]).map(preset => {
                const selected = backdropId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      setBackdropId(preset.id);
                      setAssembledPreviewUrl(null);
                      setAssembledCoverImage(null);
                      setAssembledPalette(null);
                    }}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      padding: 6,
                      borderRadius: 10,
                      border: selected ? `2px solid ${preset.ink.primary}` : '1px solid var(--line)',
                      background: 'var(--surface)',
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    <img
                      src={preset.coverPath}
                      alt={preset.label}
                      style={{
                        width: '100%',
                        aspectRatio: '210 / 297',
                        objectFit: 'cover',
                        borderRadius: 6,
                        display: 'block',
                      }}
                    />
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ink)' }}>{preset.label}</span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => {
                  setBackdropId('none');
                  setAssembledPreviewUrl(null);
                  setAssembledCoverImage(null);
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 6,
                  padding: 6,
                  borderRadius: 10,
                  border: backdropId === 'none' ? '2px solid var(--accent)' : '1px solid var(--line)',
                  background: 'var(--surface)',
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                <div
                  style={{
                    width: '100%',
                    aspectRatio: '210 / 297',
                    borderRadius: 6,
                    background: '#FAF8F5',
                    border: '1px dashed var(--line-strong)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 11,
                    color: 'var(--ink-soft)',
                    padding: 6,
                    textAlign: 'center',
                  }}
                >
                  纯白极简学术封面
                </div>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ink)' }}>无底图纯白</span>
              </button>
            </div>
          </section>

          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>2. 封面标题文字与矢量书法引擎</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={() => setCoverMode('editorial-overlay')}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: coverMode === 'editorial-overlay' ? '1.5px solid var(--accent)' : '1px solid var(--line)',
                  background: coverMode === 'editorial-overlay' ? 'color-mix(in srgb, var(--accent) 10%, transparent)' : 'transparent',
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--ink)',
                  cursor: 'pointer',
                }}
              >
                模式一：无字底图 + 排版清晰叠字
              </button>
              <button
                type="button"
                onClick={() => setCoverMode('bezier-assemble')}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: coverMode === 'bezier-assemble' ? '1.5px solid var(--accent)' : '1px solid var(--line)',
                  background: coverMode === 'bezier-assemble' ? 'color-mix(in srgb, var(--accent) 10%, transparent)' : 'transparent',
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--ink)',
                  cursor: 'pointer',
                }}
              >
                模式二：真贝塞尔矢量书法合成
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-soft)' }}>
                主标题
                <input
                  type="text"
                  value={coverTitle}
                  onChange={e => setCoverTitle(e.target.value)}
                  style={{
                    padding: '6px 9px',
                    borderRadius: 7,
                    border: '1px solid var(--line)',
                    background: 'var(--paper)',
                    color: 'var(--ink)',
                    fontSize: 12.5,
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-soft)' }}>
                副标题
                <input
                  type="text"
                  value={coverSubtitle}
                  onChange={e => setCoverSubtitle(e.target.value)}
                  style={{
                    padding: '6px 9px',
                    borderRadius: 7,
                    border: '1px solid var(--line)',
                    background: 'var(--paper)',
                    color: 'var(--ink)',
                    fontSize: 12.5,
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-soft)' }}>
                竞赛 / 报告抬眉
                <input
                  type="text"
                  value={competitionName}
                  onChange={e => setCompetitionName(e.target.value)}
                  style={{
                    padding: '6px 9px',
                    borderRadius: 7,
                    border: '1px solid var(--line)',
                    background: 'var(--paper)',
                    color: 'var(--ink)',
                    fontSize: 12.5,
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-soft)' }}>
                匿名落款（盲审勿含校名）
                <input
                  type="text"
                  value={teamName}
                  onChange={e => setTeamName(e.target.value)}
                  style={{
                    padding: '6px 9px',
                    borderRadius: 7,
                    border: '1px solid var(--line)',
                    background: 'var(--paper)',
                    color: 'var(--ink)',
                    fontSize: 12.5,
                  }}
                />
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 8 }}>
              {TYPOGRAPHY_STYLES.map(st => {
                const active = typographyStyle === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setTypographyStyle(st.id)}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: active ? `1.5px solid ${activePalette.primary}` : '1px solid var(--line)',
                      background: active ? 'color-mix(in srgb, var(--accent) 8%, var(--paper))' : 'var(--surface)',
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink)' }}>{st.label}</div>
                    <div style={{ fontSize: 11, color: 'var(--ink-soft)', marginTop: 2 }}>{st.desc}</div>
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--ink-soft)' }}>
              <span>墨色极性：</span>
              {(['auto', 'dark', 'light'] as const).map(m => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setInkMode(m)}
                  style={{
                    padding: '3px 10px',
                    borderRadius: 99,
                    border: inkMode === m ? '1px solid var(--accent)' : '1px solid var(--line)',
                    background: inkMode === m ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent',
                    color: 'var(--ink)',
                    fontSize: 11.5,
                    cursor: 'pointer',
                  }}
                >
                  {m === 'auto' ? '自动反差' : m === 'dark' ? '深墨字' : '浅金/宣白字'}
                </button>
              ))}
            </div>
          </section>

          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>3. 正文 A4 透明花边页框</span>
              <button
                type="button"
                onClick={() => {
                  setShowDrawnStudio(v => !v);
                  if (!showDrawnStudio) setFrameChoice('drawn');
                }}
                style={{
                  fontSize: 11.5,
                  color: 'var(--accent)',
                  background: 'transparent',
                  border: 'none',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
              >
                {showDrawnStudio ? '收起高级矢量自绘页框' : '切换高级矢量自绘页框'}
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
              {FRAME_CHOICES.map(fc => {
                const active = frameChoice === fc.id;
                return (
                  <button
                    key={fc.id}
                    type="button"
                    onClick={() => {
                      setFrameChoice(fc.id);
                      setShowDrawnStudio(false);
                    }}
                    style={{
                      padding: '9px 11px',
                      borderRadius: 9,
                      border: active ? `1.5px solid ${activePalette.primary}` : '1px solid var(--line)',
                      background: active ? 'color-mix(in srgb, var(--accent) 8%, var(--paper))' : 'var(--surface)',
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink)' }}>{fc.label}</div>
                    <div style={{ fontSize: 11, color: 'var(--ink-soft)', marginTop: 2 }}>{fc.desc}</div>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {/* Right Real-Time A4 Preview */}
        <aside
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            padding: 16,
            borderRadius: 14,
            background: 'color-mix(in srgb, var(--surface) 75%, transparent)',
            border: '1px solid var(--line)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink)' }}>A4 装帧实景联览</span>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              {[activePalette.primary, activePalette.secondary, activePalette.opposite].map((hex, i) => (
                <span
                  key={`${hex}-${i}`}
                  title={hex}
                  style={{
                    width: 14,
                    height: 14,
                    borderRadius: 99,
                    background: hex,
                    border: '1px solid rgba(0,0,0,0.18)',
                    display: 'inline-block',
                  }}
                />
              ))}
              <span style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--ink-soft)' }}>
                {activePalette.primary}
              </span>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            {/* Cover A4 preview */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                style={{
                  position: 'relative',
                  width: '100%',
                  aspectRatio: '210 / 297',
                  borderRadius: 8,
                  overflow: 'hidden',
                  background: '#FAF8F5',
                  boxShadow: '0 8px 24px rgba(15,23,42,0.12)',
                  border: '1px solid rgba(15,23,42,0.08)',
                }}
              >
                {currentCoverPreviewSrc && (
                  <img
                    src={currentCoverPreviewSrc}
                    alt="封面预览"
                    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                )}
                {!(coverMode === 'bezier-assemble' && assembledPreviewUrl) && (
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      padding: '16% 12%',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      background: currentCoverPreviewSrc
                        ? 'linear-gradient(180deg, rgba(255,255,255,0.72) 0%, rgba(255,255,255,0.42) 45%, rgba(255,255,255,0.14) 100%)'
                        : 'none',
                    }}
                  >
                    <div style={{ fontSize: 8.5, letterSpacing: '0.08em', color: activePalette.primary, fontWeight: 700 }}>
                      {competitionName}
                    </div>
                    <div>
                      <div
                        style={{
                          fontSize: 13.5,
                          lineHeight: 1.35,
                          fontWeight: 800,
                          color: '#1E293B',
                          fontFamily: '"Noto Serif SC", "SimSun", serif',
                        }}
                      >
                        {coverTitle}
                      </div>
                      <div style={{ fontSize: 9, lineHeight: 1.45, color: '#475569', marginTop: 6 }}>
                        {coverSubtitle}
                      </div>
                    </div>
                    <div style={{ fontSize: 8.5, color: '#334155', borderTop: `1px solid ${activePalette.primary}`, paddingTop: 5 }}>
                      {teamName}
                    </div>
                  </div>
                )}
              </div>
              <span style={{ fontSize: 11, color: 'var(--ink-soft)', textAlign: 'center' }}>
                {coverMode === 'bezier-assemble' && assembledPreviewUrl ? '封面 · 贝塞尔合成实图' : '封面 · 排版叠字'}
              </span>
            </div>

            {/* Body page with frame preview */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                style={{
                  position: 'relative',
                  width: '100%',
                  aspectRatio: '210 / 297',
                  borderRadius: 8,
                  overflow: 'hidden',
                  background: '#FFFFFF',
                  boxShadow: '0 8px 24px rgba(15,23,42,0.10)',
                  border: '1px solid rgba(15,23,42,0.08)',
                  padding: '15% 13%',
                }}
              >
                {currentFramePreviewSrc && (
                  <img
                    src={currentFramePreviewSrc}
                    alt="透明页框预览"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      width: '100%',
                      height: '100%',
                      objectFit: 'fill',
                      pointerEvents: 'none',
                    }}
                  />
                )}
                <div style={{ position: 'relative', zIndex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div
                    style={{
                      fontSize: 8,
                      color: activePalette.primary,
                      borderBottom: `0.5px solid ${activePalette.primary}`,
                      paddingBottom: 3,
                    }}
                  >
                    第四章 实证建模与稳健性边界
                  </div>
                  <div style={{ height: 5, width: '75%', borderRadius: 2, background: '#1E293B', opacity: 0.78 }} />
                  <div style={{ height: 3.5, width: '100%', borderRadius: 2, background: '#94A3B8', opacity: 0.45 }} />
                  <div style={{ height: 3.5, width: '94%', borderRadius: 2, background: '#94A3B8', opacity: 0.45 }} />
                  <div
                    style={{
                      marginTop: 4,
                      borderTop: `1.5px solid ${activePalette.primary}`,
                      borderBottom: `1.5px solid ${activePalette.primary}`,
                      padding: '5px 2px',
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr 1fr',
                      gap: 4,
                    }}
                  >
                    <div style={{ height: 4, background: activePalette.primary, opacity: 0.65, borderRadius: 1 }} />
                    <div style={{ height: 4, background: activePalette.secondary, opacity: 0.5, borderRadius: 1 }} />
                    <div style={{ height: 4, background: activePalette.opposite, opacity: 0.5, borderRadius: 1 }} />
                    <div style={{ height: 3, background: '#CBD5E1', borderRadius: 1 }} />
                    <div style={{ height: 3, background: '#CBD5E1', borderRadius: 1 }} />
                    <div style={{ height: 3, background: '#CBD5E1', borderRadius: 1 }} />
                  </div>
                  <div style={{ height: 3.5, width: '96%', borderRadius: 2, background: '#94A3B8', opacity: 0.4 }} />
                  <div style={{ height: 3.5, width: '82%', borderRadius: 2, background: '#94A3B8', opacity: 0.4 }} />
                </div>
              </div>
              <span style={{ fontSize: 11, color: 'var(--ink-soft)', textAlign: 'center' }}>
                正文页 · {frameChoice === 'none' ? '无框纯白' : frameChoice === 'drawn' ? '矢量自绘' : '透明花边'}
              </span>
            </div>
          </div>

          <div style={{ fontSize: 11.5, lineHeight: 1.55, color: 'var(--ink-soft)' }}>
            透明页框图形严格锁定在 A4 四周 2.5cm 留白区外缘，不侵占正文版心；所有三线表与 Python 统计插图将同步采用上方三色轴（主色 / 辅色 / 强调色）。
          </div>
        </aside>
      </div>

      {showDrawnStudio && (
        <div style={{ paddingTop: 14, borderTop: '1px solid var(--line)' }}>
          <ReportFramePanel
            frame={report.reportFrame}
            visualStyle={visualStyle}
            reviewer={reviewerName}
            onApply={frame => {
              try {
                onUpdateReport(applyReportFrame(report, frame), '已更新自定义矢量绘制页框');
              } catch {
                // Keep existing frame on validation error
              }
            }}
            onPalette={style => {
              try {
                onUpdateReport(parseEditorContent({ ...report, version: 3, visualStyle: style }));
              } catch {
                onUpdateReport({ ...report, version: 3, visualStyle: style });
              }
            }}
          />
        </div>
      )}
    </div>
  );
}
