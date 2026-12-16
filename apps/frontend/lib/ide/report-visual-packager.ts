/**
 * Domain-matched editorial visual packager for EviX IDE reports.
 *
 * Automatically pairs every generated report with:
 * - a zero-text A4 editorial art cover (`CoverImage/v1`, title cleanly overlaid by Preview/Word/XeLaTeX),
 * - a transparent perimeter A4 page frame (`FrameImage/v1`, zero text-area intrusion),
 * - a unified book-level `FigurePalette/v1` + `ProjectVisualStyle/v1` + accent token,
 * - and the matching Python matplotlib publication palette array.
 */
import type { EditorContent } from '../editor-model.ts';
import type { FigurePalette } from '../figure-palette.ts';
import {
  imageSize,
  parseCoverImage,
  parseFrameImage,
  type CoverImage,
  type FrameImage,
  type FrameInk,
} from '../page-art-schema.ts';
import type { ProjectVisualStyle } from '../report-figure-schema.ts';

export interface DomainVisualPreset {
  id: 'burgundy-editorial' | 'blue-editorial' | 'teal-editorial';
  label: string;
  accent: EditorContent['accent'];
  paletteId: ProjectVisualStyle['paletteId'];
  coverPath: string;
  coverNote: string;
  framePath: string;
  frameNote: string;
  ink: FrameInk;
  pythonPalette: string[];
}

export const DOMAIN_VISUAL_PRESETS: Record<DomainVisualPreset['id'], DomainVisualPreset> = {
  'burgundy-editorial': {
    id: 'burgundy-editorial',
    label: '朱砂绛红大刊装帧',
    accent: 'burgundy',
    paletteId: 'plum',
    coverPath: '/art/cover-burgundy-editorial.png',
    coverNote: '编辑大刊无字底图封面 · 朱砂绛红青年就业与社会文化主题（标题由排版系统自动叠加）',
    framePath: '/art/candidates/frame-cand-b.png',
    frameNote: '透明 A4 双线四角云纹花边页框（外边距留白区独立排布，不侵入正文版心）',
    ink: { primary: '#8A3449', secondary: '#1F4E78', opposite: '#B5802A' },
    pythonPalette: ['#8A3449', '#1F4E78', '#B5802A', '#0F766E', '#4A7EBB', '#64748B'],
  },
  'blue-editorial': {
    id: 'blue-editorial',
    label: '群青典藏大刊装帧',
    accent: 'blue',
    paletteId: 'blue',
    coverPath: '/art/cover-blue-editorial.png',
    coverNote: '编辑大刊无字底图封面 · 群青几何城市与新能源数智主题（标题由排版系统自动叠加）',
    framePath: '/art/frame-blue-geometric-a4.png',
    frameNote: '透明 A4 群青鎏金几何角饰页框（外边距留白区独立排布，不侵入正文版心）',
    ink: { primary: '#1F4E78', secondary: '#0F766E', opposite: '#B5802A' },
    pythonPalette: ['#1F4E78', '#0F766E', '#B5802A', '#8A3449', '#4A7EBB', '#64748B'],
  },
  'teal-editorial': {
    id: 'teal-editorial',
    label: '黛青人文大刊装帧',
    accent: 'teal',
    paletteId: 'teal',
    coverPath: '/art/cover-teal-editorial.png',
    coverNote: '编辑大刊无字底图封面 · 黛青剪纸民生康养与绿色社区主题（标题由排版系统自动叠加）',
    framePath: '/art/candidates/frame-cand-a.png',
    frameNote: '透明 A4 黛青丝带角饰花边页框（外边距留白区独立排布，不侵入正文版心）',
    ink: { primary: '#0F766E', secondary: '#1F4E78', opposite: '#B5802A' },
    pythonPalette: ['#0F766E', '#1F4E78', '#B5802A', '#8A3449', '#4A7EBB', '#64748B'],
  },
};

export function selectDomainVisualPreset(domainKey: string, topic = ''): DomainVisualPreset {
  if (domainKey === 'youth-blue-collar' || domainKey === 'cultural-tourism' || domainKey === 'night-sports-economy') {
    return DOMAIN_VISUAL_PRESETS['burgundy-editorial'];
  }
  if (domainKey === 'ev-charging' || domainKey === 'digital-ai') {
    return DOMAIN_VISUAL_PRESETS['blue-editorial'];
  }
  if (domainKey === 'silver-care' || domainKey === 'health-education') {
    return DOMAIN_VISUAL_PRESETS['teal-editorial'];
  }
  if (/新能源|充电|光伏|智能|数字|算法|AI|电商|平台|算力|低空|交通|出行/i.test(topic)) {
    return DOMAIN_VISUAL_PRESETS['blue-editorial'];
  }
  if (/文旅|非遗|青年|大学生|就业|蓝领|职业|消费|体育|夜市|国潮/i.test(topic)) {
    return DOMAIN_VISUAL_PRESETS['burgundy-editorial'];
  }
  return DOMAIN_VISUAL_PRESETS['teal-editorial'];
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const assetCache = new Map<string, Uint8Array>();

async function loadPublicArtBytes(publicPath: string): Promise<Uint8Array | null> {
  const cached = assetCache.get(publicPath);
  if (cached) return cached;

  // Browser runtime: fetch from Next.js /public/art/*
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    try {
      const resp = await fetch(publicPath, { cache: 'force-cache' });
      if (!resp.ok) return null;
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (bytes.length > 0) assetCache.set(publicPath, bytes);
      return bytes;
    } catch {
      return null;
    }
  }

  // Node runtime (unit tests / offline XeLaTeX compilation harness)
  try {
    const fsMod = (await import(/* webpackIgnore: true */ 'node:fs/promises')) as typeof import('node:fs/promises');
    const pathMod = (await import(/* webpackIgnore: true */ 'node:path')) as typeof import('node:path');
    const urlMod = (await import(/* webpackIgnore: true */ 'node:url')) as typeof import('node:url');
    const rel = publicPath.replace(/^\/+/, '');
    const here = pathMod.dirname(urlMod.fileURLToPath(import.meta.url));
    const candidates = [
      pathMod.resolve(here, '..', '..', 'public', rel),
      pathMod.resolve(process.cwd(), 'public', rel),
      pathMod.resolve(process.cwd(), 'apps', 'frontend', 'public', rel),
    ];
    for (const candidate of candidates) {
      try {
        const buf = await fsMod.readFile(candidate);
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        if (bytes.length > 0) {
          assetCache.set(publicPath, bytes);
          return bytes;
        }
      } catch {
        // try next candidate
      }
    }
  } catch {
    return null;
  }
  return null;
}

export interface AppliedVisualPackage {
  preset: DomainVisualPreset;
  coverAttached: boolean;
  frameAttached: boolean;
  content: EditorContent;
}

/**
 * Attaches domain-matched zero-text editorial cover art, transparent A4 page frame,
 * and unified book-level palette to an EditorContent draft without clobbering user-uploaded art.
 */
export async function applyReportVisualPackage(
  content: EditorContent,
  domainKey: string,
  topic = '',
): Promise<AppliedVisualPackage> {
  const preset = selectDomainVisualPreset(domainKey, topic || content.title);

  const figurePalette: FigurePalette = {
    schema: 'FigurePalette/v1',
    primary: preset.ink.primary,
    secondary: preset.ink.secondary,
    opposite: preset.ink.opposite,
    source: 'cover',
  };
  const visualStyle: ProjectVisualStyle = {
    schema: 'ProjectVisualStyle/v1',
    paletteId: preset.paletteId,
    version: 1,
  };

  let coverImage: CoverImage | undefined = content.coverImage;
  let coverAttached = Boolean(coverImage);
  if (!coverImage) {
    const coverBytes = await loadPublicArtBytes(preset.coverPath);
    if (coverBytes) {
      const size = imageSize(coverBytes, 'image/png');
      if (size) {
        try {
          coverImage = parseCoverImage({
            schema: 'CoverImage/v1',
            mime: 'image/png',
            data: bytesToBase64(coverBytes),
            widthPx: size.width,
            heightPx: size.height,
            note: preset.coverNote,
          });
          coverAttached = true;
        } catch {
          coverAttached = false;
        }
      }
    }
  }

  let frameImage: FrameImage | undefined = content.frameImage;
  let frameAttached = Boolean(frameImage);
  // EditorContent allows either a raster FrameImage OR a drawn ReportFrameStyle, never both.
  if (!frameImage && !content.reportFrame) {
    const frameBytes = await loadPublicArtBytes(preset.framePath);
    if (frameBytes) {
      const size = imageSize(frameBytes, 'image/png');
      if (size) {
        try {
          frameImage = parseFrameImage({
            schema: 'FrameImage/v1',
            mime: 'image/png',
            data: bytesToBase64(frameBytes),
            widthPx: size.width,
            heightPx: size.height,
            note: preset.frameNote,
            palette: preset.ink,
          });
          frameAttached = true;
        } catch {
          frameAttached = false;
        }
      }
    }
  }

  const next: EditorContent = {
    ...content,
    version: 3,
    accent: content.reportFrame ? content.accent : preset.accent,
    visualStyle: content.reportFrame && content.visualStyle ? content.visualStyle : visualStyle,
    figurePalette: content.reportFrame && content.figurePalette ? content.figurePalette : figurePalette,
    ...(coverImage ? { coverImage } : {}),
    ...(frameImage && !content.reportFrame ? { frameImage } : {}),
  };

  return {
    preset,
    coverAttached,
    frameAttached,
    content: next,
  };
}
