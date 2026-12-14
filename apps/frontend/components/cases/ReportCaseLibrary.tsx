'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { REPORT_CASES, type ReportCase } from '@/lib/report-case-catalog';
import { useWorkbenchTheme } from '@/components/WorkbenchShell';
import styles from './ReportCaseLibrary.module.css';

type StorylineStep = { stage: string; focus: string };

type ArchiveStructureRecord = {
  id: string;
  title: string;
  hook?: string;
  subtitle?: string;
  year: number | null;
  edition?: string;
  award?: string;
  domain: string;
  keywords: string[];
  pages: number;
  archetypeId: string;
  archetypeLabel: string;
  coverUrl: string | null;
  outline: string[];
  methods: string[];
  storyline: StorylineStep[];
  isFlagship?: boolean;
  summary?: string;
  region?: string[];
};

const FLAGSHIP_COVER_IDS = new Set([
  'report-camping-chongqing',
  'report-mugwort-chongqing',
  'report-solitude-chongqing',
  'report-frozen-food-nanjing',
  'report-2024-parent-education',
]);

function flagshipToArchiveRecord(c: ReportCase): ArchiveStructureRecord {
  const domain = c.topic[0] ?? '消费与新零售';
  return {
    id: c.id,
    title: c.title,
    subtitle: c.subtitle,
    year: c.year ?? 2023,
    edition: c.edition ?? '精选结构标杆',
    award: '精选深度拆解',
    domain,
    keywords: [...c.topic, ...c.region].slice(0, 5),
    pages: c.pages,
    archetypeId: 'consumption-journey',
    archetypeLabel: '精选全案标杆',
    coverUrl: FLAGSHIP_COVER_IDS.has(c.id) ? `/award-covers/${c.id}.webp` : null,
    outline: c.readingGuide.map((g, i) => `${String(i + 1).padStart(2, '0')} · ${g.label}（约 p.${g.page}）`),
    methods: c.methods,
    storyline: c.readingGuide.slice(0, 5).map((g, idx) => ({
      stage: `0${idx + 1} ${g.label}`,
      focus: g.note,
    })),
    isFlagship: true,
    summary: c.summary,
    region: c.region,
  };
}

const FLAGSHIP_RECORDS: readonly ArchiveStructureRecord[] = REPORT_CASES.map(flagshipToArchiveRecord);
const PAGE_SIZE = 24;

export default function ReportCaseLibrary() {
  const theme = useWorkbenchTheme();
  const [scope, setScope] = useState<'all' | 'flagship'>('all');
  const [archiveItems, setArchiveItems] = useState<ArchiveStructureRecord[]>([]);
  const [archiveLoaded, setArchiveLoaded] = useState(false);
  const [query, setQuery] = useState('');
  const [domain, setDomain] = useState('');
  const [method, setMethod] = useState('');
  const [year, setYear] = useState('');
  const [pageIdx, setPageIdx] = useState(1);
  const [selected, setSelected] = useState<ArchiveStructureRecord | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [brokenCovers, setBrokenCovers] = useState<Record<string, boolean>>({});
  const closeButton = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let active = true;
    void fetch('/award-covers/archive-index.json')
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (!active || !data || !Array.isArray(data.items)) return;
        setArchiveItems(data.items as ArchiveStructureRecord[]);
        setArchiveLoaded(true);
      })
      .catch(() => {
        if (active) setArchiveLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const catalog = useMemo<readonly ArchiveStructureRecord[]>(() => {
    if (scope === 'flagship') return FLAGSHIP_RECORDS;
    if (archiveItems.length > 0) return archiveItems;
    return FLAGSHIP_RECORDS;
  }, [scope, archiveItems]);

  const domains = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of catalog) map.set(item.domain, (map.get(item.domain) ?? 0) + 1);
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [catalog]);

  const methods = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of catalog) {
      for (const m of item.methods) map.set(m, (map.get(m) ?? 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [catalog]);

  const years = useMemo(() => {
    const map = new Map<number, number>();
    for (const item of catalog) {
      if (item.year) map.set(item.year, (map.get(item.year) ?? 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[0] - a[0]);
  }, [catalog]);

  const visible = useMemo(() => {
    const terms = query
      .normalize('NFKC')
      .toLocaleLowerCase('zh-CN')
      .trim()
      .split(/\s+/u)
      .filter(Boolean);
    return catalog.filter(item => {
      if (domain && item.domain !== domain) return false;
      if (method && !item.methods.includes(method)) return false;
      if (year && String(item.year ?? '') !== year) return false;
      if (terms.length === 0) return true;
      const haystack = [
        item.title,
        item.subtitle ?? '',
        item.domain,
        item.award ?? '',
        item.archetypeLabel,
        ...item.keywords,
        ...item.methods,
        ...item.outline,
      ]
        .join(' ')
        .normalize('NFKC')
        .toLocaleLowerCase('zh-CN');
      return terms.every(t => haystack.includes(t));
    });
  }, [catalog, query, domain, method, year]);

  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const safePage = Math.min(pageIdx, totalPages);
  const pageItems = useMemo(
    () => visible.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [visible, safePage],
  );
  const filtered = Boolean(query || domain || method || year);
  const open = selected !== null || compareOpen;
  const close = useCallback(() => {
    setSelected(null);
    setCompareOpen(false);
  }, []);

  const allKnownById = useMemo(() => {
    const map = new Map<string, ArchiveStructureRecord>();
    for (const item of FLAGSHIP_RECORDS) map.set(item.id, item);
    for (const item of archiveItems) map.set(item.id, item);
    return map;
  }, [archiveItems]);

  const compareItems = useMemo(
    () =>
      compareIds
        .map(id => allKnownById.get(id))
        .filter((x): x is ArchiveStructureRecord => Boolean(x)),
    [compareIds, allKnownById],
  );

  const compareMethodMatrix = useMemo(() => {
    const freq = new Map<string, number>();
    for (const item of compareItems) {
      for (const m of item.methods) freq.set(m, (freq.get(m) ?? 0) + 1);
    }
    return [...freq.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .map(([name, count]) => ({
        name,
        count,
        sharedAll: compareItems.length >= 2 && count === compareItems.length,
      }));
  }, [compareItems]);

  function toggleCompare(id: string) {
    setCompareIds(prev => {
      if (prev.includes(id)) return prev.filter(x => x !== id);
      if (prev.length >= 3) return [...prev.slice(1), id];
      return [...prev, id];
    });
  }

  function applyMergedCompareToIde() {
    if (compareItems.length < 2) return;
    const mergedMethods = compareMethodMatrix.map(m => m.name).slice(0, 6);
    const mergedTitles = compareItems.map(c => c.title.slice(0, 16)).join('、');
    window.dispatchEvent(
      new CustomEvent('evix:apply-case-skeleton', {
        detail: {
          title: `${mergedTitles}等 ${compareItems.length} 篇标杆对比融合方案`,
          archetypeLabel: compareItems[0].archetypeLabel,
          methods: mergedMethods,
          outline: compareItems[0].outline,
        },
      }),
    );
    setCompareOpen(false);
  }

  function openStructure(item: ArchiveStructureRecord, el: HTMLElement) {
    trigger.current = el;
    setSelected(item);
  }

  function applySkeletonToIde(item: ArchiveStructureRecord) {
    window.dispatchEvent(
      new CustomEvent('evix:apply-case-skeleton', {
        detail: {
          title: item.title,
          archetypeLabel: item.archetypeLabel,
          methods: item.methods,
          outline: item.outline,
        },
      }),
    );
    close();
  }

  useEffect(() => {
    if (!open) return;
    const regions = [...document.querySelectorAll<HTMLElement>('[data-dialog-background]')].map(element => ({
      element,
      inert: element.inert,
      aria: element.getAttribute('aria-hidden'),
    }));
    const overflow = document.body.style.overflow;
    regions.forEach(({ element }) => {
      element.inert = true;
      element.setAttribute('aria-hidden', 'true');
    });
    document.body.style.overflow = 'hidden';
    closeButton.current?.focus();
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      close();
    };
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('keydown', escape);
      regions.forEach(({ element, inert, aria }) => {
        element.inert = inert;
        if (aria === null) element.removeAttribute('aria-hidden');
        else element.setAttribute('aria-hidden', aria);
      });
      document.body.style.overflow = overflow;
      if (trigger.current?.isConnected && !trigger.current.closest('[hidden]')) trigger.current.focus();
    };
  }, [open, close]);

  function handleKey(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  }

  const coversCount = archiveItems.filter(i => Boolean(i.coverUrl)).length;

  return (
    <section id="cases" className={styles.library} aria-label="历届获奖范文封面与脉络档案馆">
      <div className={styles.intro}>
        <div>
          <h2>历届国奖范文封面与脉络档案馆</h2>
          <p>
            已收录 {archiveItems.length || REPORT_CASES.length} 篇历届获奖报告真实封面（{coversCount || 5} 幅真封面就绪） · 严格隐藏正文细节与原始数据，仅开放封面美学、论证脉络、章节骨架与统计方法阶梯拆解。
          </p>
        </div>
        <div className={styles.archiveControls}>
          <span className={styles.protectionPill}>
            <svg viewBox="0 0 16 16" width={13} height={13} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
              <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
            </svg>
            <span>仅展封面与脉络 · 正文细节隐藏</span>
          </span>
          <div className={styles.scopeTabs} role="group" aria-label="藏馆视图切换">
            <button
              type="button"
              aria-pressed={scope === 'all'}
              className={scope === 'all' ? styles.scopeTabActive : styles.scopeTab}
              onClick={() => {
                setScope('all');
                setPageIdx(1);
              }}
            >
              全部藏馆 ({archiveItems.length || REPORT_CASES.length})
            </button>
            <button
              type="button"
              aria-pressed={scope === 'flagship'}
              className={scope === 'flagship' ? styles.scopeTabActive : styles.scopeTab}
              onClick={() => {
                setScope('flagship');
                setPageIdx(1);
              }}
            >
              精选标杆 ({FLAGSHIP_RECORDS.length})
            </button>
          </div>
        </div>
      </div>

      <div className={styles.searchTools}>
        <div className={styles.filtersWide} role="search" aria-label="检索获奖范文">
          <label className={styles.search}>
            <span aria-hidden="true" className={styles.searchIconWrap}>
              <svg viewBox="0 0 20 20" width={16} height={16} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="9" cy="9" r="5.5" />
                <path d="m13.5 13.5 3.8 3.8" />
              </svg>
            </span>
            <span className="sr-only">搜索范文</span>
            <input
              value={query}
              onChange={event => {
                setQuery(event.target.value);
                setPageIdx(1);
              }}
              placeholder="搜选题关键词、章节骨架、统计方法（如 露营 / SEM / IPA / 银发）…"
            />
          </label>
          <label>
            <span className="sr-only">研究赛道</span>
            <select
              value={domain}
              onChange={event => {
                setDomain(event.target.value);
                setPageIdx(1);
              }}
            >
              <option value="">全部赛道</option>
              {domains.map(([val, cnt]) => (
                <option key={val} value={val}>
                  {val} · {cnt}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="sr-only">研究方法</span>
            <select
              value={method}
              onChange={event => {
                setMethod(event.target.value);
                setPageIdx(1);
              }}
            >
              <option value="">全部方法</option>
              {methods.map(([val, cnt]) => (
                <option key={val} value={val}>
                  {val} · {cnt}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="sr-only">获奖年份</span>
            <select
              value={year}
              onChange={event => {
                setYear(event.target.value);
                setPageIdx(1);
              }}
            >
              <option value="">全部年份</option>
              {years.map(([val, cnt]) => (
                <option key={val} value={String(val)}>
                  {val} 年 · {cnt}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className={styles.results}>
          <div className={styles.appliedFilters}>
            <span aria-live="polite">
              {!archiveLoaded && scope === 'all'
                ? '正在载入 204 篇历届封面与结构脉络…'
                : `共 ${visible.length} 篇范文 · 当前第 ${safePage}/${totalPages} 页`}
            </span>
            {domain && (
              <button type="button" className={styles.filterChip} onClick={() => setDomain('')}>
                {domain}
                <span aria-hidden="true">×</span>
              </button>
            )}
            {method && (
              <button type="button" className={styles.filterChip} onClick={() => setMethod('')}>
                {method}
                <span aria-hidden="true">×</span>
              </button>
            )}
            {year && (
              <button type="button" className={styles.filterChip} onClick={() => setYear('')}>
                {year} 年
                <span aria-hidden="true">×</span>
              </button>
            )}
          </div>
          {filtered && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setDomain('');
                setMethod('');
                setYear('');
                setPageIdx(1);
              }}
            >
              清除筛选
            </button>
          )}
        </div>
      </div>

      {!visible.length ? (
        <div className={styles.empty}>
          <h3>暂时没有匹配的范文结构</h3>
          <p>试试调整赛道、方法或清空关键词。</p>
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setDomain('');
              setMethod('');
              setYear('');
              setPageIdx(1);
            }}
          >
            查看全部范文
          </button>
        </div>
      ) : (
        <>
          <div className={styles.grid}>
            {pageItems.map((item, idx) => {
              const globalNo = (safePage - 1) * PAGE_SIZE + idx + 1;
              const showImg = Boolean(item.coverUrl && !brokenCovers[item.id]);
              return (
                <article className={styles.card} key={item.id} data-testid="case-library-card">
                  <button
                    type="button"
                    className={styles.coverButton}
                    data-testid="case-library-cover-btn"
                    aria-label={`查看脉络与结构：${item.title}`}
                    onClick={event => openStructure(item, event.currentTarget)}
                  >
                    {showImg ? (
                      // eslint-disable-next-line @next/next/no-img-element -- Static local WebP cover thumbnail only.
                      <img
                        src={item.coverUrl!}
                        alt={`${item.title} 封面`}
                        loading="lazy"
                        className={styles.realCoverImg}
                        onError={() =>
                          setBrokenCovers(prev => ({ ...prev, [item.id]: true }))
                        }
                      />
                    ) : (
                      <div className={styles.atelierCoverFallback}>
                        <span className={styles.atelierCoverEyebrow}>
                          {item.edition || '正大杯历届获奖档案'}
                        </span>
                        <strong>{item.title}</strong>
                        <span className={styles.atelierCoverMeta}>
                          {item.domain} · {item.archetypeLabel}
                        </span>
                      </div>
                    )}
                    <span className={styles.awardBadge}>
                      {item.year ? `${item.year} · ` : ''}
                      {item.award || '获奖范文'}
                    </span>
                    <span className={styles.pageBadge}>
                      {item.pages ? `${item.pages} 页 · ` : ''}仅脉络
                    </span>
                  </button>

                  <div className={styles.cardBody}>
                    <div className={styles.tags}>
                      <span>{item.domain}</span>
                      <span>{item.archetypeLabel}</span>
                    </div>
                    <h3>{item.title}</h3>
                    <div className={styles.outlinePreview}>
                      {item.outline.slice(0, 3).map((line, i) => (
                        <span key={i}>{line}</span>
                      ))}
                    </div>
                    <div className={styles.methods}>
                      {item.methods.slice(0, 3).map(m => (
                        <button
                          type="button"
                          key={m}
                          aria-pressed={method === m}
                          onClick={() => {
                            setMethod(cur => (cur === m ? '' : m));
                            setPageIdx(1);
                          }}
                        >
                          {m}
                        </button>
                      ))}
                      {item.methods.length > 3 && (
                        <span title={item.methods.slice(3).join('、')}>
                          +{item.methods.length - 3}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className={styles.readButton}
                      onClick={event => openStructure(item, event.currentTarget)}
                    >
                      <span>透视论证脉络与章节结构</span>
                      <span className={styles.readDestination}>
                        <em>正文已隐藏</em>
                        <span aria-hidden="true">↗</span>
                      </span>
                    </button>
                  </div>
                  <span className={styles.number} aria-hidden="true">
                    {String(globalNo).padStart(2, '0')}
                  </span>
                  <button
                    type="button"
                    data-testid="case-compare-toggle"
                    aria-pressed={compareIds.includes(item.id)}
                    className={
                      compareIds.includes(item.id)
                        ? styles.compareToggleActive
                        : styles.compareToggle
                    }
                    onClick={event => {
                      event.stopPropagation();
                      toggleCompare(item.id);
                    }}
                  >
                    {compareIds.includes(item.id) ? '✓ 已选对比' : '+ 加入对比'}
                  </button>
                </article>
              );
            })}
          </div>

          {totalPages > 1 && (
            <nav className={styles.pager} aria-label="范文翻页">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPageIdx(p => Math.max(1, p - 1))}
              >
                ← 上一页
              </button>
              <span>
                第 {safePage} / {totalPages} 页（共 {visible.length} 篇）
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPageIdx(p => Math.min(totalPages, p + 1))}
              >
                下一页 →
              </button>
            </nav>
          )}

          {compareItems.length > 0 && (
            <div className={styles.compareDock} data-testid="case-compare-dock" role="region" aria-label="多篇范文结构对比栏">
              <div className={styles.compareDockChips}>
                <span className={styles.compareDockLabel}>
                  脉络横向对比 ({compareItems.length}/3)
                </span>
                {compareItems.map(item => (
                  <span key={item.id} className={styles.compareDockChip}>
                    <span>{item.title.slice(0, 14)}</span>
                    <button
                      type="button"
                      aria-label={`移出对比：${item.title}`}
                      onClick={() => toggleCompare(item.id)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <div className={styles.compareDockActions}>
                <button
                  type="button"
                  className={styles.compareDockClear}
                  onClick={() => setCompareIds([])}
                >
                  清空
                </button>
                <button
                  type="button"
                  data-testid="case-compare-open-btn"
                  disabled={compareItems.length < 2}
                  className={styles.compareDockPrimary}
                  onClick={() => setCompareOpen(true)}
                >
                  {compareItems.length < 2
                    ? '请再选 1 篇开始对比'
                    : `横向拆解对比 (${compareItems.length} 篇) →`}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {selected &&
        createPortal(
          <div
            className={styles.overlay}
            data-theme={theme}
            onMouseDown={event => {
              if (event.target === event.currentTarget) close();
            }}
          >
            <section
              className={styles.structureDialog}
              role="dialog"
              aria-modal="true"
              aria-labelledby="report-structure-title"
              onKeyDown={handleKey}
            >
              <header className={styles.dialogHeader}>
                <div>
                  <span>
                    {selected.year ? `${selected.year} 年 · ` : ''}
                    {selected.edition ? `${selected.edition} · ` : ''}
                    {selected.award || '获奖范文'} · 封面与结构脉络透视（正文细节已隐藏）
                  </span>
                  <h2 id="report-structure-title">{selected.title}</h2>
                </div>
                <button
                  ref={closeButton}
                  type="button"
                  aria-label="关闭结构透视"
                  onClick={close}
                >
                  ×
                </button>
              </header>

              <div className={styles.structureLayout}>
                <aside className={styles.structureLeft}>
                  <div className={styles.structureCoverFrame}>
                    {selected.coverUrl && !brokenCovers[selected.id] ? (
                      // eslint-disable-next-line @next/next/no-img-element -- Cover page only.
                      <img src={selected.coverUrl} alt={`${selected.title} 封面`} />
                    ) : (
                      <div className={styles.atelierCoverFallback}>
                        <span className={styles.atelierCoverEyebrow}>
                          {selected.edition || '获奖结构档案'}
                        </span>
                        <strong>{selected.title}</strong>
                      </div>
                    )}
                  </div>

                  <div className={styles.structureMetaGrid}>
                    <div>
                      <span>所属赛道</span>
                      <strong>{selected.domain}</strong>
                    </div>
                    <div>
                      <span>论证母型</span>
                      <strong>{selected.archetypeLabel}</strong>
                    </div>
                    <div>
                      <span>原稿篇幅</span>
                      <strong>{selected.pages ? `${selected.pages} 页` : '标准篇幅'}</strong>
                    </div>
                    <div>
                      <span>内容策略</span>
                      <strong>仅脉络 · 隐细节</strong>
                    </div>
                  </div>

                  <button
                    type="button"
                    className={styles.applySkeletonBtn}
                    onClick={() => applySkeletonToIde(selected)}
                  >
                    套用同款论证骨架到当前课题 ↗
                  </button>

                  <p className={styles.copyrightNotice}>
                    依据学术原创保护与大赛合规规范，本藏馆仅展示封面设计、章节结构骨架、五阶论证脉络与统计方法阶梯，不公开原文正文细节与受访者明细数据。
                  </p>
                </aside>

                <div className={styles.structureRight}>
                  <section className={styles.structureBlock}>
                    <h3>一、五阶核心论证脉络（Storyline Arc）</h3>
                    <ol className={styles.storylineList}>
                      {selected.storyline.map((step, i) => (
                        <li key={i}>
                          <strong>{step.stage}</strong>
                          <p>{step.focus}</p>
                        </li>
                      ))}
                    </ol>
                  </section>

                  <section className={styles.structureBlock}>
                    <div className={styles.blockHeadRow}>
                      <h3>二、章节结构大纲（Outline Skeleton）</h3>
                      <span className={styles.hiddenDetailBadge}>正文细节与具体数值已隐藏</span>
                    </div>
                    <ul className={styles.outlineTree}>
                      {selected.outline.map((heading, i) => (
                        <li key={i}>
                          <span className={styles.outlineIdx}>{String(i + 1).padStart(2, '0')}</span>
                          <span className={styles.outlineHeading}>{heading}</span>
                          <span className={styles.outlineMask}>[ 正文细节已隐藏 ]</span>
                        </li>
                      ))}
                    </ul>
                  </section>

                  <section className={styles.structureBlock}>
                    <h3>三、核心统计方法阶梯（Method Ladder）</h3>
                    <div className={styles.methodLadder}>
                      {selected.methods.map((m, i) => (
                        <span key={m} className={styles.methodStepPill}>
                          <em>{String(i + 1).padStart(2, '0')}</em>
                          <span>{m}</span>
                        </span>
                      ))}
                    </div>
                  </section>
                </div>
              </div>
            </section>
          </div>,
          document.body,
        )}

      {compareOpen &&
        compareItems.length >= 2 &&
        createPortal(
          <div
            className={styles.overlay}
            data-theme={theme}
            onMouseDown={event => {
              if (event.target === event.currentTarget) setCompareOpen(false);
            }}
          >
            <section
              className={styles.compareDialog}
              data-testid="case-compare-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="case-compare-title"
              onKeyDown={handleKey}
            >
              <header className={styles.dialogHeader}>
                <div>
                  <span>
                    多篇获奖范文横向结构拆解 · 共有标配 vs 差异化加分方法（正文细节严格隐藏）
                  </span>
                  <h2 id="case-compare-title">
                    {compareItems.length} 篇获奖范文封面、方法阶梯与章节骨架并行对照
                  </h2>
                </div>
                <button
                  ref={closeButton}
                  type="button"
                  aria-label="关闭横向对比"
                  onClick={() => setCompareOpen(false)}
                >
                  ×
                </button>
              </header>

              <div className={styles.compareBody}>
                <div
                  className={styles.compareCoversRow}
                  style={{ gridTemplateColumns: `repeat(${compareItems.length}, minmax(0, 1fr))` }}
                >
                  {compareItems.map(item => (
                    <div key={item.id} className={styles.compareColCard}>
                      <div className={styles.compareCoverThumb}>
                        {item.coverUrl && !brokenCovers[item.id] ? (
                          // eslint-disable-next-line @next/next/no-img-element -- Cover page only.
                          <img src={item.coverUrl} alt={`${item.title} 封面`} />
                        ) : (
                          <div className={styles.atelierCoverFallback}>
                            <span className={styles.atelierCoverEyebrow}>
                              {item.edition || '获奖结构档案'}
                            </span>
                            <strong>{item.title}</strong>
                          </div>
                        )}
                      </div>
                      <h4>{item.title}</h4>
                      <div className={styles.compareMetaLine}>
                        <span>{item.domain}</span>
                        <span>{item.archetypeLabel}</span>
                        <span>{item.pages ? `${item.pages} 页` : '标准篇幅'}</span>
                      </div>
                    </div>
                  ))}
                </div>

                <section className={styles.structureBlock}>
                  <div className={styles.blockHeadRow}>
                    <h3>一、统计方法阶梯覆盖对比矩阵</h3>
                    <span className={styles.hiddenDetailBadge}>
                      共识别 {compareMethodMatrix.length} 项核心方法 · 绿色为全员共有标配
                    </span>
                  </div>
                  <div className={styles.compareTableWrap}>
                    <table className={styles.compareMatrix}>
                      <thead>
                        <tr>
                          <th>统计与研究方法</th>
                          <th>类型标注</th>
                          {compareItems.map(item => (
                            <th key={item.id}>{item.title.slice(0, 14)}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {compareMethodMatrix.map(row => (
                          <tr key={row.name}>
                            <td>
                              <strong>{row.name}</strong>
                            </td>
                            <td>
                              <span
                                className={
                                  row.sharedAll
                                    ? styles.sharedMethodBadge
                                    : styles.diffMethodBadge
                                }
                              >
                                {row.sharedAll ? '共有标配' : '差异化加分'}
                              </span>
                            </td>
                            {compareItems.map(item => {
                              const hit = item.methods.includes(row.name);
                              return (
                                <td key={item.id} className={hit ? styles.cellHit : styles.cellMiss}>
                                  {hit ? '● 采用' : '—'}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className={styles.structureBlock}>
                  <div className={styles.blockHeadRow}>
                    <h3>二、章节结构大纲并行对照</h3>
                    <span className={styles.hiddenDetailBadge}>仅开放目录脉络 · 正文细节已隐藏</span>
                  </div>
                  <div
                    className={styles.compareOutlinesGrid}
                    style={{ gridTemplateColumns: `repeat(${compareItems.length}, minmax(0, 1fr))` }}
                  >
                    {compareItems.map(item => (
                      <div key={item.id} className={styles.compareOutlineCol}>
                        <h5>{item.title.slice(0, 20)}</h5>
                        <ul>
                          {item.outline.slice(0, 10).map((heading, idx) => (
                            <li key={idx}>
                              <span>{String(idx + 1).padStart(2, '0')}</span>
                              <strong>{heading}</strong>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </section>
              </div>

              <footer className={styles.compareFooter}>
                <span className={styles.compareFooterNote}>
                  融合多篇标杆的差异化方法阶梯，在严守学术原创边界前提下为当前课题重组实证框架
                </span>
                <button
                  type="button"
                  className={styles.compareMergeBtn}
                  onClick={applyMergedCompareToIde}
                >
                  融合这 {compareItems.length} 篇高分方法阶梯套用到当前课题 ↗
                </button>
              </footer>
            </section>
          </div>,
          document.body,
        )}
    </section>
  );
}
