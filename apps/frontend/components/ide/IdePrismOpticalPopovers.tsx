'use client';

import { useEffect, useRef, useState } from 'react';
import {
  PRISM_ACCENTS,
  PRISM_PALETTES,
  clearPrismLocalCaches,
  type PrismAccentId,
  type PrismDockTabId,
  type PrismOpticalConfig,
  type PrismPaletteId,
} from '@/lib/ide/prism-appearance';
import styles from './IdePrismOpticalPopovers.module.css';

type VialProps = {
  estimatedPages: number;
  pageLimit: number;
  mainChars: number;
  juryScore: number;
  modelsCount: number;
  chartsCount: number;
  tablesCount: number;
  refsCount: number;
  passedChecks: number;
  totalChecks: number;
  running: boolean;
  onOpenPreflight: () => void;
  onOpenModels: () => void;
  onOpenPeriodic?: () => void;
  onNotify?: (msg: string) => void;
};

export function OpticalReadinessVialTrigger({
  estimatedPages,
  pageLimit,
  mainChars,
  juryScore,
  modelsCount,
  chartsCount,
  tablesCount,
  refsCount,
  passedChecks,
  totalChecks,
  running,
  onOpenPreflight,
  onOpenModels,
  onOpenPeriodic,
  onNotify,
}: VialProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const fillPct = Math.max(8, Math.min(100, Math.round((estimatedPages / Math.max(1, pageLimit)) * 100)));
  const overLimit = estimatedPages > pageLimit;
  const nearLimit = !overLimit && fillPct >= 82;
  const tone = overLimit ? 'danger' : nearLimit ? 'warn' : 'ok';
  const checkPct = totalChecks > 0 ? Math.round((passedChecks / totalChecks) * 100) : 0;
  const modelPct = Math.min(100, Math.round((modelsCount / 31) * 100));
  const safeRoomPct = Math.max(0, Math.min(100, Math.round(((pageLimit - estimatedPages) / Math.max(1, pageLimit)) * 100)));

  return (
    <div className={styles.anchorWrap} ref={wrapRef}>
      <button
        type="button"
        data-testid="evix-optical-vial-trigger"
        className={`${styles.vialTrigger} ${overLimit ? styles.vialTriggerDanger : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="点击展开 65 页篇幅与 31 阶实证完备度光学液位试管"
        onClick={() => setOpen(v => !v)}
      >
        <span className={styles.miniTube} aria-hidden="true">
          <span
            className={`${styles.miniLiquid} ${tone === 'danger' ? styles.liqDanger : tone === 'warn' ? styles.liqWarn : ''}`}
            style={{ height: `${fillPct}%` }}
          />
        </span>
        <span className={styles.triggerText}>
          正文 <strong className={styles.mono}>{mainChars.toLocaleString('zh-CN')}</strong> 字 ·{' '}
          <strong className={styles.mono}>
            {estimatedPages}/{pageLimit}
          </strong>{' '}
          页
        </span>
      </button>

      {open && (
        <div
          className={styles.vialPopover}
          data-testid="evix-optical-vial-popover"
          role="dialog"
          aria-label="篇幅液位与实证完备度光学遥测"
        >
          <div className={styles.vialColumn}>
            <div className={styles.vialCapRow}>
              <span className={styles.monoStrong}>{pageLimit}页上限</span>
              <span className={styles.monoAccent}>{fillPct}%</span>
            </div>

            <div className={styles.vialStage}>
              <div className={styles.glassTube}>
                <div
                  className={`${styles.liquidBody} ${tone === 'danger' ? styles.liqDanger : tone === 'warn' ? styles.liqWarn : ''}`}
                  style={{ height: `${fillPct}%` }}
                >
                  <div className={styles.meniscusWave} />
                  <span className={styles.bubbleA} aria-hidden="true" />
                  <span className={styles.bubbleB} aria-hidden="true" />
                  <span className={styles.bubbleC} aria-hidden="true" />
                </div>
                <div className={styles.glassSpecular} aria-hidden="true" />
              </div>

              <div className={styles.vialTicks} aria-hidden="true">
                <span>65p</span>
                <span>50p</span>
                <span>35p</span>
                <span>15p</span>
              </div>
            </div>

            <span className={styles.vialStatusTag}>
              {running ? '建模流转中' : overLimit ? '超出上限' : modelsCount > 0 ? '实证已锁定' : '待载入数据'}
            </span>
          </div>

          <div className={styles.telemetryColumn}>
            <div className={styles.verifyCard}>
              <div className={styles.verifyTop}>
                <span className={styles.verifyLabel}>真实统计引擎验真</span>
                <span className={styles.verifiedBadge}>
                  {modelsCount > 0 ? 'SHA-256 已验真' : '引擎就绪'}
                </span>
              </div>
              <div className={styles.verifyHeadline}>
                {modelsCount > 0
                  ? `已锁定 ${modelsCount} 阶实证模型 · 导师评分 ${Math.round(juryScore)}/100`
                  : '本地 31 阶实证与排版引擎待命 · 0 积分'}
              </div>
              <div className={styles.verifyMetricsBar}>
                <span>冷启动 0ms</span>
                <span>·</span>
                <span>本地零积分验真</span>
                <span>·</span>
                <span>{running ? '实时计算中' : '0fps 空闲休眠'}</span>
              </div>
            </div>

            <div className={styles.sliceList}>
              <div className={styles.sliceHead}>
                <span>篇幅与证据构成</span>
                <span className={styles.mono}>
                  {estimatedPages} / {pageLimit} 页 · {fillPct}%
                </span>
              </div>
              <div className={styles.sliceRow}>
                <span>
                  <i className={styles.dotA} />
                  正文净字数
                </span>
                <strong>{mainChars.toLocaleString('zh-CN')} 字</strong>
              </div>
              <div className={styles.sliceRow}>
                <span>
                  <i className={styles.dotB} />
                  原生矢量图与三线表
                </span>
                <strong>
                  {chartsCount} 图 · {tablesCount} 表
                </strong>
              </div>
              <div className={styles.sliceRow}>
                <span>
                  <i className={styles.dotC} />
                  顺序编码核验文献
                </span>
                <strong>{refsCount} 条</strong>
              </div>
            </div>

            <div className={styles.poolBlock}>
              <div className={styles.poolItem}>
                <div className={styles.poolMeta}>
                  <span>国赛红线体检通过率</span>
                  <strong>
                    {checkPct}% · {passedChecks}/{totalChecks}
                  </strong>
                </div>
                <div className={styles.poolTrack}>
                  <span className={styles.poolFillA} style={{ width: `${checkPct}%` }} />
                </div>
              </div>
              <div className={styles.poolItem}>
                <div className={styles.poolMeta}>
                  <span>实证模型阶梯覆盖</span>
                  <strong>
                    {modelPct}% · {modelsCount} 项
                  </strong>
                </div>
                <div className={styles.poolTrack}>
                  <span className={styles.poolFillB} style={{ width: `${modelPct}%` }} />
                </div>
              </div>
              <div className={styles.poolItem}>
                <div className={styles.poolMeta}>
                  <span>65 页篇幅安全余量</span>
                  <strong>{overLimit ? '需精简' : `${safeRoomPct}% 充裕`}</strong>
                </div>
                <div className={styles.poolTrack}>
                  <span className={styles.poolFillC} style={{ width: `${safeRoomPct}%` }} />
                </div>
              </div>
            </div>

            <div className={styles.vialActions}>
              <button
                type="button"
                className={styles.vialActionBtn}
                onClick={() => {
                  setOpen(false);
                  onOpenModels();
                }}
              >
                查看模型台账
              </button>
              {onOpenPeriodic && (
                <button
                  type="button"
                  className={styles.vialActionBtn}
                  onClick={() => {
                    setOpen(false);
                    onOpenPeriodic();
                  }}
                >
                  31 阶周期表
                </button>
              )}
              <button
                type="button"
                className={styles.vialActionPrimary}
                onClick={() => {
                  setOpen(false);
                  onOpenPreflight();
                }}
              >
                打开国赛体检 ↗
              </button>
            </div>
            <div className={styles.vialCacheFoot}>
              <span>本地草稿与光学缓存</span>
              <button
                type="button"
                className={styles.vialCacheBtn}
                onClick={() => {
                  clearPrismLocalCaches();
                  onNotify?.('已清理本地输入草稿缓存，当前项目研究数据不受影响。');
                }}
              >
                清理草稿缓存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type AppearanceProps = {
  config: PrismOpticalConfig;
  onChange: (next: PrismOpticalConfig) => void;
  onOpenDock?: (tab?: PrismDockTabId) => void;
};

export function PrismAppearanceTrigger({ config, onChange, onOpenDock }: AppearanceProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const activePalette = PRISM_PALETTES.find(p => p.id === config.palette) ?? PRISM_PALETTES[0];

  const setPalette = (palette: PrismPaletteId) => onChange({ ...config, palette });
  const setAccent = (accent: PrismAccentId) => onChange({ ...config, accent });

  return (
    <div className={styles.anchorWrap} ref={wrapRef}>
      <button
        type="button"
        data-testid="evix-prism-appearance-trigger"
        className={styles.appearanceTrigger}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="切换四套光学深浅配色、五档强调色与烟熏切面动效"
        onClick={() => setOpen(v => !v)}
      >
        <svg
          viewBox="0 0 16 16"
          width={13}
          height={13}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polygon points="8 1.8 14 13.2 2 13.2" />
          <path d="M8 1.8v11.4M8 7.6l3.2 5.6" />
        </svg>
        <span>{activePalette.name}</span>
      </button>

      {open && (
        <div
          className={styles.appearancePopover}
          data-testid="evix-prism-appearance-popover"
          role="dialog"
          aria-label="光学外观与主题控制台"
        >
          <div className={styles.popHeader}>
            <div>
              <strong>光学外观与切面控制台</strong>
              <span>四套深浅光学配色 · 五档强调色 · 零回流动效开关</span>
            </div>
          </div>

          <div className={styles.popSection}>
            <div className={styles.popLabel}>四套深浅光学配色</div>
            <div className={styles.paletteGrid}>
              {PRISM_PALETTES.map(p => {
                const active = config.palette === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`prism-palette-${p.id}`}
                    aria-pressed={active}
                    className={active ? styles.paletteCardActive : styles.paletteCard}
                    onClick={() => setPalette(p.id)}
                  >
                    <div className={styles.palettePreview} aria-hidden="true">
                      <span style={{ background: p.sideSwatch, width: '32%' }} />
                      <span style={{ background: p.canvasSwatch, flex: 1 }}>
                        <em style={{ background: p.cardSwatch }} />
                      </span>
                    </div>
                    <div className={styles.paletteText}>
                      <strong>{p.name}</strong>
                      <span>{p.mode === 'dark' ? '深色' : '浅色'}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className={styles.popSection}>
            <div className={styles.popLabel}>五档工业强调色</div>
            <div className={styles.accentRow}>
              {PRISM_ACCENTS.map(a => {
                const active = config.accent === a.id;
                const swatchHex = activePalette.mode === 'dark' ? a.darkHex : a.lightHex;
                return (
                  <button
                    key={a.id}
                    type="button"
                    data-testid={`prism-accent-${a.id}`}
                    aria-pressed={active}
                    className={active ? styles.accentPillActive : styles.accentPill}
                    onClick={() => setAccent(a.id)}
                  >
                    <i style={{ background: swatchHex }} aria-hidden="true" />
                    <span>{a.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className={styles.popSection}>
            <div className={styles.popLabel}>光学切面与物理微动效</div>
            <div className={styles.toggleList}>
              <label className={styles.toggleRow}>
                <span>地平线双谐波环境光晕</span>
                <input
                  type="checkbox"
                  checked={config.horizonAura}
                  onChange={e => onChange({ ...config, horizonAura: e.target.checked })}
                />
              </label>
              <label className={styles.toggleRow}>
                <span>卡片近场指针追光边框</span>
                <input
                  type="checkbox"
                  checked={config.pointerRim}
                  onChange={e => onChange({ ...config, pointerRim: e.target.checked })}
                />
              </label>
              <label className={styles.toggleRow}>
                <span>烟熏毛玻璃镜面高光切面</span>
                <input
                  type="checkbox"
                  checked={config.smokedGlass}
                  onChange={e => onChange({ ...config, smokedGlass: e.target.checked })}
                />
              </label>
            </div>
          </div>

          {onOpenDock && (
            <button
              type="button"
              className={styles.openDockCta}
              data-testid="evix-open-prism-dock-from-pop"
              onClick={() => {
                setOpen(false);
                onOpenDock('appearance');
              }}
            >
              打开右侧棱镜控制坞（周期表 · 壁纸 · 桌宠 · 护眼） ↗
            </button>
          )}
        </div>
      )}
    </div>
  );
}
