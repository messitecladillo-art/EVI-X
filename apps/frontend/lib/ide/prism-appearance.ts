/**
 * Clean-room optical appearance configuration for the EviX Research IDE:
 * 4 curated optical studio palettes (2 light, 2 dark), 5 industrial accent swatches,
 * and 3 GPU-composited optical surface toggles with zero runtime dependencies.
 */

export type PrismPaletteId = 'alabaster' | 'crystal' | 'obsidian' | 'warm';
export type PrismAccentId = 'emerald' | 'cobalt' | 'iris' | 'amber' | 'mono';

export type PrismOpticalConfig = {
  palette: PrismPaletteId;
  accent: PrismAccentId;
  horizonAura: boolean;
  pointerRim: boolean;
  smokedGlass: boolean;
};

export const DEFAULT_PRISM_CONFIG: PrismOpticalConfig = {
  palette: 'alabaster',
  accent: 'emerald',
  horizonAura: true,
  pointerRim: true,
  smokedGlass: true,
};

export const PRISM_PALETTES: ReadonlyArray<{
  id: PrismPaletteId;
  name: string;
  mode: 'light' | 'dark';
  desc: string;
  sideSwatch: string;
  canvasSwatch: string;
  cardSwatch: string;
}> = [
  {
    id: 'alabaster',
    name: '暖白画册',
    mode: 'light',
    desc: '暖瓷宣纸质感 · 长文精读首选',
    sideSwatch: '#EBE6DC',
    canvasSwatch: '#F6F4EE',
    cardSwatch: '#FFFFFF',
  },
  {
    id: 'crystal',
    name: '白昼冷晶',
    mode: 'light',
    desc: '清透冷灰蓝 · 高对比图表检视',
    sideSwatch: '#E8EEF6',
    canvasSwatch: '#F4F7FB',
    cardSwatch: '#FFFFFF',
  },
  {
    id: 'obsidian',
    name: '深空黑曜',
    mode: 'dark',
    desc: '冷调烟熏黑曜 · 夜间沉浸建模',
    sideSwatch: '#09090B',
    canvasSwatch: '#0E0E11',
    cardSwatch: '#15151A',
  },
  {
    id: 'warm',
    name: '暖炭玄岩',
    mode: 'dark',
    desc: '低蓝光暖玄岩 · 柔和深夜写作',
    sideSwatch: '#10100F',
    canvasSwatch: '#141413',
    cardSwatch: '#1C1B19',
  },
];

export const PRISM_ACCENTS: ReadonlyArray<{
  id: PrismAccentId;
  name: string;
  lightHex: string;
  darkHex: string;
}> = [
  { id: 'emerald', name: '翡翠青', lightHex: '#0D6E68', darkHex: '#2DD4BF' },
  { id: 'cobalt', name: '钴蓝', lightHex: '#1D5FD6', darkHex: '#60A5FA' },
  { id: 'iris', name: '鸢尾紫', lightHex: '#6D4AFF', darkHex: '#A78BFA' },
  { id: 'amber', name: '琥珀金', lightHex: '#B4690E', darkHex: '#F59E0B' },
  { id: 'mono', name: '钛银单色', lightHex: '#334155', darkHex: '#CBD5E1' },
];

const STORAGE_KEY = 'evix.prism.optical.v1';

export function paletteModeOf(id: PrismPaletteId): 'light' | 'dark' {
  return id === 'obsidian' || id === 'warm' ? 'dark' : 'light';
}

export function loadPrismOpticalConfig(fallbackTheme: 'light' | 'dark'): PrismOpticalConfig {
  if (typeof window === 'undefined') {
    return {
      ...DEFAULT_PRISM_CONFIG,
      palette: fallbackTheme === 'dark' ? 'obsidian' : 'alabaster',
    };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        ...DEFAULT_PRISM_CONFIG,
        palette: fallbackTheme === 'dark' ? 'obsidian' : 'alabaster',
      };
    }
    const parsed = JSON.parse(raw) as Partial<PrismOpticalConfig>;
    const palette: PrismPaletteId =
      parsed.palette && ['alabaster', 'crystal', 'obsidian', 'warm'].includes(parsed.palette)
        ? parsed.palette
        : fallbackTheme === 'dark'
          ? 'obsidian'
          : 'alabaster';
    const accent: PrismAccentId =
      parsed.accent && ['emerald', 'cobalt', 'iris', 'amber', 'mono'].includes(parsed.accent)
        ? parsed.accent
        : 'emerald';
    return {
      palette,
      accent,
      horizonAura: typeof parsed.horizonAura === 'boolean' ? parsed.horizonAura : true,
      pointerRim: typeof parsed.pointerRim === 'boolean' ? parsed.pointerRim : true,
      smokedGlass: typeof parsed.smokedGlass === 'boolean' ? parsed.smokedGlass : true,
    };
  } catch {
    return {
      ...DEFAULT_PRISM_CONFIG,
      palette: fallbackTheme === 'dark' ? 'obsidian' : 'alabaster',
    };
  }
}

export function savePrismOpticalConfig(config: PrismOpticalConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    /* Ignore storage quota restrictions */
  }
}
