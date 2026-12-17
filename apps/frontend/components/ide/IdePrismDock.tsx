'use client';

import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { ResultSnapshot } from '@/lib/research-quality';
import {
  DEFAULT_PRISM_CONFIG,
  PRISM_ACCENTS,
  PRISM_COMPANIONS,
  PRISM_PALETTES,
  PRISM_RADIUS_TIERS,
  PRISM_WALLPAPER_PRESETS,
  exportSanitizedPrismConfig,
  importPrismConfigJson,
  paletteModeOf,
  type PrismCompanionId,
  type PrismDockTabId,
  type PrismOpticalConfig,
} from '@/lib/ide/prism-appearance';
import IdePeriodicModelsTable from './IdePeriodicModelsTable';
import styles from './IdePrismDock.module.css';

type Props = {
  open: boolean;
  initialTab?: PrismDockTabId;
  config: PrismOpticalConfig;
  results: readonly ResultSnapshot[];
  onClose: () => void;
  onChange: (next: PrismOpticalConfig) => void;
  onInspectModel: (resultId: string) => void;
  onDispatchPrompt: (prompt: string) => void;
  onRunSingleOperator?: (operatorId: string, label: string) => Promise<void> | void;
  onNotify?: (msg: string) => void;
};

const DOCK_TABS: ReadonlyArray<{ id: PrismDockTabId; label: string; keyHint: string }> = [
  { id: 'appearance', label: '外观', keyHint: '1' },
  { id: 'periodic', label: '周期表', keyHint: '2' },
  { id: 'wallpaper', label: '壁纸', keyHint: '3' },
  { id: 'companions', label: '桌宠', keyHint: '4' },
  { id: 'workspace', label: '工作区', keyHint: '5' },
];

export default function IdePrismDock({
  open,
  initialTab = 'appearance',
  config,
  results,
  onClose,
  onChange,
  onInspectModel,
  onDispatchPrompt,
  onRunSingleOperator,
  onNotify,
}: Props) {
  const [tab, setTab] = useState<PrismDockTabId>(initialTab);
  const [widthPx, setWidthPx] = useState(418);
  const [importDraft, setImportDraft] = useState('');
  const [showImportBox, setShowImportBox] = useState(false);
  const wallpaperInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < DOCK_TABS.length && !e.ctrlKey && !e.metaKey && !e.altKey) {
        setTab(DOCK_TABS[idx].id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const isDark = paletteModeOf(config.palette) === 'dark';

  const startResize = (startX: number) => {
    const startW = widthPx;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(360, Math.min(540, startW + (startX - ev.clientX)));
      setWidthPx(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const toggleCompanion = (id: PrismCompanionId) => {
    const has = config.companionsRoster.includes(id);
    const next = has
      ? config.companionsRoster.filter(c => c !== id)
      : [...config.companionsRoster, id];
    if (next.length === 0) {
      onChange({ ...config, companionsEnabled: false });
      return;
    }
    onChange({ ...config, companionsEnabled: true, companionsRoster: next });
  };

  const handleLocalWallpaper = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 1_800_000) {
      onNotify?.('为保障 300Hz 流畅渲染，本机壁纸图片请控制在 1.8 MB 以内。');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : null;
      if (dataUrl && /^data:image\//i.test(dataUrl)) {
        onChange({
          ...config,
          wallpaperPreset: 'custom',
          customWallpaperDataUrl: dataUrl,
        });
        onNotify?.(`已载入本机只读壁纸“${file.name}”（纯本地渲染，不上传云端）。`);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleExportJson = () => {
    const payload = exportSanitizedPrismConfig(config);
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'evix-prism-optical-config.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    onNotify?.('已导出脱敏光学配置文件 (evix-prism-optical-config.json)。');
  };

  const handleApplyImport = () => {
    const parsed = importPrismConfigJson(importDraft, isDark ? 'dark' : 'light');
    if (!parsed) {
      onNotify?.('配置 JSON 格式无效，请检查后重试。');
      return;
    }
    onChange(parsed);
    setShowImportBox(false);
    setImportDraft('');
    onNotify?.('已导入并即时应用光学主题与工作区预设。');
  };

  return (
    <aside
      className={styles.dock}
      style={{ width: `${widthPx}px` }}
      role="dialog"
      aria-label="棱镜光学控制坞"
      data-testid="evix-prism-dock"
    >
      <div
        className={styles.resizeEdge}
        role="separator"
        aria-orientation="vertical"
        aria-label="拖拽调整棱镜控制坞宽度"
        onMouseDown={e => startResize(e.clientX)}
      />

      <header className={styles.header}>
        <div className={styles.brandGroup}>
          <span className={styles.prismGem} aria-hidden="true">
            <svg viewBox="0 0 18 18" width={15} height={15} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
              <polygon points="9 2 16 15 2 15" />
              <path d="M9 2v13M9 8.5 12.6 15" />
            </svg>
          </span>
          <div>
            <strong className={styles.title}>棱镜光学控制坞</strong>
            <span className={styles.sub}>Alt+Shift+P 呼出 · 1–5 切页 · 零回流热生效</span>
          </div>
        </div>
        <button
          type="button"
          className={styles.closeBtn}
          aria-label="关闭棱镜光学控制坞"
          data-testid="evix-prism-dock-close"
          onClick={onClose}
        >
          ×
        </button>
      </header>

      <nav className={styles.tabBar} role="tablist" aria-label="控制坞功能分栏">
        {DOCK_TABS.map(item => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`prism-dock-tab-${item.id}`}
              className={active ? styles.tabBtnActive : styles.tabBtn}
              onClick={() => setTab(item.id)}
            >
              <span>{item.label}</span>
              <kbd className={styles.tabKey}>{item.keyHint}</kbd>
            </button>
          );
        })}
      </nav>

      <div className={styles.body}>
        {tab === 'appearance' && (
          <div className={styles.stack}>
            <section className={styles.card}>
              <div className={styles.sectionLabel}>四套深浅光学配色</div>
              <div className={styles.paletteGrid}>
                {PRISM_PALETTES.map(p => {
                  const active = config.palette === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      data-testid={`dock-palette-${p.id}`}
                      aria-pressed={active}
                      className={active ? styles.paletteCardActive : styles.paletteCard}
                      onClick={() => onChange({ ...config, palette: p.id })}
                    >
                      <div className={styles.paletteMini} aria-hidden="true">
                        <span style={{ background: p.sideSwatch, width: '32%' }} />
                        <span style={{ background: p.canvasSwatch, flex: 1 }}>
                          <em style={{ background: p.cardSwatch }} />
                        </span>
                      </div>
                      <div className={styles.paletteMeta}>
                        <strong>{p.name}</strong>
                        <span>{p.desc}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className={styles.card}>
              <div className={styles.sectionLabel}>五档工业强调色</div>
              <div className={styles.accentRow}>
                {PRISM_ACCENTS.map(a => {
                  const active = config.accent === a.id;
                  const swatch = isDark ? a.darkHex : a.lightHex;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      data-testid={`dock-accent-${a.id}`}
                      aria-pressed={active}
                      className={active ? styles.pillActive : styles.pill}
                      onClick={() => onChange({ ...config, accent: a.id })}
                    >
                      <i style={{ background: swatch }} aria-hidden="true" />
                      <span>{a.name}</span>
                    </button>
                  );
                })}
              </div>

              <div className={styles.subDivider} />
              <div className={styles.sectionLabel}>三档全局切角圆度</div>
              <div className={styles.segmentRow}>
                {PRISM_RADIUS_TIERS.map(r => (
                  <button
                    key={r.id}
                    type="button"
                    aria-pressed={config.radiusTier === r.id}
                    className={config.radiusTier === r.id ? styles.segActive : styles.segBtn}
                    onClick={() => onChange({ ...config, radiusTier: r.id })}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </section>

            <section className={styles.card}>
              <div className={styles.sliderHead}>
                <span className={styles.sectionLabel}>环境光与字符波纹浓度</span>
                <strong className={styles.monoVal}>{config.auraIntensity}%</strong>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={2}
                value={config.auraIntensity}
                aria-label="环境光与字符波纹浓度"
                className={styles.rangeInput}
                onChange={e => onChange({ ...config, auraIntensity: Number(e.target.value) })}
              />

              <div className={styles.toggleList}>
                <label className={styles.toggleRow}>
                  <span>首页实证符号矩阵波纹画布</span>
                  <input
                    type="checkbox"
                    checked={config.rippleMatrix}
                    onChange={e => onChange({ ...config, rippleMatrix: e.target.checked })}
                  />
                </label>
                <label className={styles.toggleRow}>
                  <span>地平线双谐波环境极光</span>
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
                <label className={styles.toggleRow}>
                  <span>
                    暗色主题 A4 稿纸夜间护眼模式
                    <small className={styles.rowHint}>仅屏幕舒适阅读，导出 Word/PDF 仍为白底出版稿</small>
                  </span>
                  <input
                    type="checkbox"
                    data-testid="dock-dark-paper-toggle"
                    checked={config.darkPaperComfort}
                    onChange={e => onChange({ ...config, darkPaperComfort: e.target.checked })}
                  />
                </label>
              </div>
            </section>
          </div>
        )}

        {tab === 'periodic' && (
          <IdePeriodicModelsTable
            compact
            results={results}
            onInspectModel={id => {
              onInspectModel(id);
              onClose();
            }}
            onDispatchPrompt={prompt => {
              onDispatchPrompt(prompt);
              onClose();
            }}
            onRunSingleOperator={onRunSingleOperator}
          />
        )}

        {tab === 'wallpaper' && (
          <div className={styles.stack}>
            <section className={styles.card}>
              <div className={styles.sectionLabel}>内置光学氛围世界</div>
              <div className={styles.wallpaperGrid}>
                {PRISM_WALLPAPER_PRESETS.map(wp => {
                  const active = config.wallpaperPreset === wp.id;
                  return (
                    <button
                      key={wp.id}
                      type="button"
                      data-testid={`dock-wallpaper-${wp.id}`}
                      aria-pressed={active}
                      className={active ? styles.wpCardActive : styles.wpCard}
                      onClick={() => onChange({ ...config, wallpaperPreset: wp.id })}
                    >
                      <span
                        className={styles.wpSwatch}
                        style={{ background: wp.previewGradient }}
                        aria-hidden="true"
                      />
                      <strong>{wp.name}</strong>
                      <span>{wp.desc}</span>
                    </button>
                  );
                })}
              </div>

              <div className={styles.uploadRow}>
                <button
                  type="button"
                  className={styles.actionBtn}
                  onClick={() => wallpaperInputRef.current?.click()}
                >
                  载入本机图片壁纸 (JPG/PNG/WebP)
                </button>
                {config.customWallpaperDataUrl && (
                  <button
                    type="button"
                    className={styles.ghostBtn}
                    onClick={() =>
                      onChange({
                        ...config,
                        wallpaperPreset: 'none',
                        customWallpaperDataUrl: null,
                      })
                    }
                  >
                    清除本机图
                  </button>
                )}
                <input
                  ref={wallpaperInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  hidden
                  onChange={handleLocalWallpaper}
                />
              </div>
            </section>

            <section className={styles.card}>
              <div className={styles.sectionLabel}>光学景深与对比度护眼调谐</div>
              <div className={styles.sliderBlock}>
                <div className={styles.sliderHead}>
                  <span>壁纸可见度</span>
                  <strong className={styles.monoVal}>{config.wallpaperOpacity}%</strong>
                </div>
                <input
                  type="range"
                  min={8}
                  max={85}
                  value={config.wallpaperOpacity}
                  className={styles.rangeInput}
                  onChange={e => onChange({ ...config, wallpaperOpacity: Number(e.target.value) })}
                />
              </div>
              <div className={styles.sliderBlock}>
                <div className={styles.sliderHead}>
                  <span>高斯景深模糊</span>
                  <strong className={styles.monoVal}>{config.wallpaperBlur} px</strong>
                </div>
                <input
                  type="range"
                  min={0}
                  max={24}
                  value={config.wallpaperBlur}
                  className={styles.rangeInput}
                  onChange={e => onChange({ ...config, wallpaperBlur: Number(e.target.value) })}
                />
              </div>
              <div className={styles.sliderBlock}>
                <div className={styles.sliderHead}>
                  <span>对话与稿纸遮罩保护 (convOverlay)</span>
                  <strong className={styles.monoVal}>{config.convOverlay}%</strong>
                </div>
                <input
                  type="range"
                  min={0}
                  max={92}
                  value={config.convOverlay}
                  className={styles.rangeInput}
                  onChange={e => onChange({ ...config, convOverlay: Number(e.target.value) })}
                />
              </div>
            </section>
          </div>
        )}

        {tab === 'companions' && (
          <div className={styles.stack}>
            <section className={styles.card}>
              <div className={styles.toggleList}>
                <label className={styles.toggleRow}>
                  <span>
                    启用输入框像素科研伙伴
                    <small className={styles.rowHint}>蹲守输入框顶缘，打字节拍跳动，闲置自动 0fps 休眠</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={config.companionsEnabled}
                    onChange={e => onChange({ ...config, companionsEnabled: e.target.checked })}
                  />
                </label>
                <label className={styles.toggleRow}>
                  <span>
                    叠叠乐垂直堆叠阵型
                    <small className={styles.rowHint}>也可双击任意像素伙伴实时切换叠塔</small>
                  </span>
                  <input
                    type="checkbox"
                    data-testid="dock-companions-stack-toggle"
                    checked={config.companionsStacked}
                    onChange={e => onChange({ ...config, companionsStacked: e.target.checked })}
                  />
                </label>
              </div>
            </section>

            <section className={styles.card}>
              <div className={styles.sectionLabel}>伙伴阵容与互动图鉴</div>
              <div className={styles.companionList}>
                {PRISM_COMPANIONS.map(pet => {
                  const active = config.companionsRoster.includes(pet.id);
                  return (
                    <button
                      key={pet.id}
                      type="button"
                      aria-pressed={active}
                      className={active ? styles.petCardActive : styles.petCard}
                      onClick={() => toggleCompanion(pet.id)}
                    >
                      <div>
                        <strong>{pet.name}</strong>
                        <span className={styles.petRole}>{pet.role}</span>
                        <p className={styles.petTag}>{pet.tagline}</p>
                      </div>
                      <span className={styles.petCheck}>{active ? '在岗' : '休息'}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        )}

        {tab === 'workspace' && (
          <div className={styles.stack}>
            <section className={styles.card}>
              <div className={styles.sectionLabel}>工作台生产力通道</div>
              <div className={styles.toggleList}>
                <label className={styles.toggleRow}>
                  <span>
                    会话右侧微缩大纲导轨与 Alt+↑/↓ 跳转
                    <small className={styles.rowHint}>多轮对话时一键定位历次提问节点</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={config.outlineRailEnabled}
                    onChange={e => onChange({ ...config, outlineRailEnabled: e.target.checked })}
                  />
                </label>
                <label className={styles.toggleRow}>
                  <span>
                    跨刷新输入草稿自动保护
                    <small className={styles.rowHint}>未发送指令实时缓存在本机，防误关丢失</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={config.draftGuardEnabled}
                    onChange={e => onChange({ ...config, draftGuardEnabled: e.target.checked })}
                  />
                </label>
                <label className={styles.toggleRow}>
                  <span>
                    学术指令一键增强魔杖
                    <small className={styles.rowHint}>将口语需求秒级扩写为国赛实证指令</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={config.promptEnhancerEnabled}
                    onChange={e => onChange({ ...config, promptEnhancerEnabled: e.target.checked })}
                  />
                </label>
              </div>
            </section>

            <section className={styles.card}>
              <div className={styles.sectionLabel}>快捷指令与键盘导轨</div>
              <div className={styles.hotkeyList}>
                <div><span>呼出 / 收起棱镜光学控制坞</span><kbd>Alt+Shift+P</kbd></div>
                <div><span>在对话轮次间上下丝滑跳转</span><kbd>Alt+↑ / Alt+↓</kbd></div>
                <div><span>侧边瞬问统计学与国赛规范</span><kbd>/btw 问题</kbd></div>
                <div><span>打开全局命令面板</span><kbd>Ctrl+Shift+P</kbd></div>
              </div>
            </section>

            <section className={styles.card}>
              <div className={styles.sectionLabel}>脱敏配置导出 / 导入 / 还原</div>
              <div className={styles.uploadRow}>
                <button type="button" className={styles.actionBtn} onClick={handleExportJson}>
                  导出配置 JSON
                </button>
                <button
                  type="button"
                  className={styles.ghostBtn}
                  onClick={() => setShowImportBox(v => !v)}
                >
                  {showImportBox ? '收起导入' : '粘贴导入'}
                </button>
                <button
                  type="button"
                  className={styles.ghostBtn}
                  onClick={() => {
                    onChange(DEFAULT_PRISM_CONFIG);
                    onNotify?.('已还原默认暖白画册光学预设。');
                  }}
                >
                  还原默认
                </button>
              </div>
              {showImportBox && (
                <div className={styles.importBox}>
                  <textarea
                    rows={4}
                    value={importDraft}
                    placeholder="在此粘贴已导出的 evix-prism-optical-config.json 内容…"
                    className={styles.importTextarea}
                    onChange={e => setImportDraft(e.target.value)}
                  />
                  <button type="button" className={styles.actionBtn} onClick={handleApplyImport}>
                    校验并立即应用
                  </button>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </aside>
  );
}
