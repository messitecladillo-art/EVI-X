'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import type { EditorContent } from '@/lib/editor-model';
import { currentSectionIllustration, sectionIllustrationDataUrl } from '@/lib/page-art-schema';
import type { ResultSnapshot } from '@/lib/research-quality';
import styles from './IdeModelsLedgerTab.module.css';

const IdePeriodicModelsTable = dynamic(() => import('./IdePeriodicModelsTable'), {
  ssr: false,
});

type CategoryId = 'all' | 'qc' | 'desc' | 'psych' | 'model' | 'diag' | 'nlp';

const CATEGORIES: ReadonlyArray<{ id: CategoryId; label: string }> = [
  { id: 'all', label: '全部模型' },
  { id: 'qc', label: '质控与抽样' },
  { id: 'desc', label: '描述与差异' },
  { id: 'psych', label: '信效度核验' },
  { id: 'model', label: '回归与传导' },
  { id: 'diag', label: '诊断与分群' },
  { id: 'nlp', label: '文本与图示' },
];

const METHOD_BADGES: Readonly<Record<string, { label: string; cat: CategoryId }>> = {
  'quality-control': { label: '四阶质控', cat: 'qc' },
  'sampling-frame': { label: '抽样加权', cat: 'qc' },
  'pilot-pretest': { label: '预调查', cat: 'qc' },
  'pilot-purification': { label: '量表净化', cat: 'qc' },
  'denominator-reconciliation': { label: '分母对账', cat: 'qc' },
  'runs-test': { label: '游程检验', cat: 'qc' },
  frequency: { label: '频数分布', cat: 'desc' },
  crosstab: { label: '列联卡方', cat: 'desc' },
  numeric: { label: '连续描述', cat: 'desc' },
  descriptive: { label: '综合描述', cat: 'desc' },
  likert: { label: '量表发散', cat: 'desc' },
  groups: { label: '组间差异', cat: 'desc' },
  profile: { label: '群组轮廓', cat: 'desc' },
  spearman: { label: '秩相关', cat: 'desc' },
  correlation: { label: '相关矩阵', cat: 'desc' },
  alpha: { label: '信度 α', cat: 'psych' },
  adequacy: { label: 'KMO/CMB', cat: 'psych' },
  efa: { label: '探索因子', cat: 'psych' },
  validity: { label: '碎石图', cat: 'psych' },
  regression: { label: 'OLS 回归', cat: 'model' },
  'ols-hc3': { label: 'HC3 稳健', cat: 'model' },
  logistic: { label: 'Logistic', cat: 'model' },
  mediation: { label: '传导路径', cat: 'model' },
  'sem-fit': { label: 'SEM 拟合', cat: 'model' },
  'sem-paths': { label: 'SEM 路径', cat: 'model' },
  'model-pk': { label: '多模型 ROC', cat: 'model' },
  'oster-bounds': { label: 'Oster 边界', cat: 'model' },
  'winsorize-robustness': { label: '缩尾稳健', cat: 'model' },
  'mediation-bootstrap': { label: 'Bootstrap 中介', cat: 'model' },
  'fdr-multiplicity': { label: 'BH-FDR 控制', cat: 'model' },
  'subgroup-forest': { label: '亚组森林', cat: 'model' },
  'psm-balance': { label: '倾向得分 PSM', cat: 'model' },
  'moderation-slopes': { label: '调节斜率', cat: 'model' },
  'fornell-larcker': { label: 'HTMT 效度', cat: 'psych' },
  fsqca: { label: 'fsQCA 组态', cat: 'model' },
  'aipw-evalue': { label: 'AIPW · E值', cat: 'model' },
  'fourway-decomp': { label: '四向分解', cat: 'model' },
  'uplift-qini': { label: 'Uplift Qini', cat: 'diag' },
  'latent-profile': { label: '潜在剖面 LPA', cat: 'diag' },
  ipa: { label: 'IPA 象限', cat: 'diag' },
  pareto: { label: '帕累托', cat: 'diag' },
  kano: { label: 'KANO 模型', cat: 'diag' },
  kmeans: { label: 'K-means', cat: 'diag' },
  cluster: { label: '聚类画像', cat: 'diag' },
  'cluster-radar': { label: '雷达轮廓', cat: 'diag' },
  'cluster-tfidf': { label: '分群语义', cat: 'diag' },
  'policy-matrix': { label: '四要素对策', cat: 'diag' },
  'pilot-decision-matrix': { label: '试点决策', cat: 'diag' },
  wordcloud: { label: '词云挖掘', cat: 'nlp' },
  cooccurrence: { label: '共现网络', cat: 'nlp' },
  'text-mining': { label: '文本挖掘', cat: 'nlp' },
  'grounded-coding': { label: '扎根编码', cat: 'nlp' },
  framework: { label: '技术路线', cat: 'nlp' },
  diagram: { label: '结构图示', cat: 'nlp' },
  'macro-trend': { label: '宏观趋势', cat: 'nlp' },
  'summary-card': { label: '摘要卡片', cat: 'nlp' },
  infographic: { label: '信息图谱', cat: 'nlp' },
};

const CHART_METHODS = new Set([
  'frequency',
  'crosstab',
  'numeric',
  'likert',
  'groups',
  'profile',
  'correlation',
  'validity',
  'regression',
  'logistic',
  'ipa',
  'pareto',
  'kmeans',
  'cluster',
  'cluster-radar',
  'wordcloud',
  'cooccurrence',
  'framework',
  'diagram',
  'macro-trend',
  'summary-card',
  'infographic',
  'kano',
]);

function metaOf(method: string): { label: string; cat: CategoryId } {
  return METHOD_BADGES[method] ?? { label: method, cat: 'desc' };
}

function defaultChartColumn(r: ResultSnapshot): number {
  if (r.method === 'frequency') return /%|％/u.test(r.headers[2] ?? '') ? 2 : 1;
  if (r.method === 'crosstab') return 3;
  if (r.method === 'groups') return 2;
  return 1;
}

type Props = {
  report: EditorContent;
  analysisStudio: ReactNode;
  initialResultId?: string | null;
  onJumpToSection?: (sectionId: string) => void;
  onDispatchPrompt?: (prompt: string) => void;
  onRunSingleOperator?: (operatorId: string, label: string) => Promise<void> | void;
};

export default function IdeModelsLedgerTab({
  report,
  analysisStudio,
  initialResultId = null,
  onJumpToSection,
  onDispatchPrompt,
  onRunSingleOperator,
}: Props) {
  const results = useMemo(() => report.quality?.results ?? [], [report.quality?.results]);
  const [subView, setSubView] = useState<'ledger' | 'periodic' | 'studio'>(() =>
    results.length > 0 ? 'ledger' : 'periodic',
  );
  const [cat, setCat] = useState<CategoryId>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(() => initialResultId ?? '');
  const [svgDataUrl, setSvgDataUrl] = useState<string | null>(null);
  const [svgLoading, setSvgLoading] = useState(false);

  useEffect(() => {
    if (initialResultId) {
      setSelectedId(initialResultId);
      setSubView('ledger');
    }
  }, [initialResultId]);

  // Map each resultId to the report section that embeds it
  const sectionByResultId = useMemo(() => {
    const map = new Map<string, { sectionId: string; sectionTitle: string }>();
    for (const sec of report.report) {
      for (const blk of sec.blocks ?? []) {
        if ((blk.kind === 'chart' || blk.kind === 'table') && blk.evidenceId && !map.has(blk.evidenceId)) {
          map.set(blk.evidenceId, { sectionId: sec.id, sectionTitle: sec.title });
        }
      }
    }
    return map;
  }, [report.report]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return results.filter(r => {
      const m = metaOf(r.method);
      if (cat !== 'all' && m.cat !== cat) return false;
      if (!q) return true;
      return `${r.title} ${r.method} ${m.label} ${(r.variables ?? []).join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [results, cat, query]);

  const activeResult: ResultSnapshot | null = useMemo(() => {
    if (!filtered.length) return null;
    return filtered.find(r => r.id === selectedId) ?? filtered[0];
  }, [filtered, selectedId]);

  const effectiveView = results.length === 0 && subView === 'ledger' ? 'periodic' : subView;

  useEffect(() => {
    let cancelled = false;
    if (effectiveView !== 'ledger' || !activeResult || !CHART_METHODS.has(activeResult.method)) {
      setSvgDataUrl(null);
      setSvgLoading(false);
      return;
    }
    setSvgLoading(true);
    setSvgDataUrl(null);
    (async () => {
      try {
        const [{ figureSVG }, { canChart }] = await Promise.all([
          import('@/lib/report-figures'),
          import('@/lib/method-figures'),
        ]);
        if (!canChart(activeResult)) {
          if (!cancelled) {
            setSvgDataUrl(null);
            setSvgLoading(false);
          }
          return;
        }
        const svg = await figureSVG(activeResult, defaultChartColumn(activeResult), '#00796F');
        if (!cancelled) {
          if (svg && svg.includes('<svg')) {
            setSvgDataUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
          } else {
            setSvgDataUrl(null);
          }
          setSvgLoading(false);
        }
      } catch {
        if (!cancelled) {
          setSvgDataUrl(null);
          setSvgLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeResult, effectiveView]);

  const summaryMetrics = useMemo(() => {
    if (!activeResult) return [];
    return activeResult.metrics
      .filter(m => m.value !== null && !m.label.includes('｜'))
      .slice(0, 6);
  }, [activeResult]);

  const displayHeaders = useMemo(() => {
    if (!activeResult) return [];
    // Hide raw JSON layout/topology columns from clean three-line table view
    return activeResult.headers.filter(h => !/版式与坐标|版式参数|拓扑结构/u.test(h));
  }, [activeResult]);

  const displayColCount = displayHeaders.length;
  const activePlacement = activeResult ? sectionByResultId.get(activeResult.id) : undefined;

  return (
    <div className={styles.wrap} data-testid="ide-models-ledger-wrap">
      <div className={styles.topBar}>
        <div className={styles.topMeta}>
          <span className={styles.topBadge}>
            <span className={styles.topDot} aria-hidden="true" />
            <span>SHA-256 锁定台账 · {results.length} 项统计模型</span>
          </span>
          <span className={styles.topSub}>
            所有数值均由原始清洗底表直接计算签发，支持逐项核验三线表、矢量图与正文锚点
          </span>
        </div>
        <div className={styles.modeSwitch} role="tablist" aria-label="模型视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={effectiveView === 'ledger'}
            disabled={results.length === 0}
            className={effectiveView === 'ledger' ? styles.modeBtnActive : styles.modeBtn}
            onClick={() => setSubView('ledger')}
          >
            已锁定模型台账 ({results.length})
          </button>
          <button
            type="button"
            role="tab"
            data-testid="models-tab-periodic"
            aria-selected={effectiveView === 'periodic'}
            className={effectiveView === 'periodic' ? styles.modeBtnActive : styles.modeBtn}
            onClick={() => setSubView('periodic')}
          >
            48 阶周期表
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveView === 'studio'}
            className={effectiveView === 'studio' ? styles.modeBtnActive : styles.modeBtn}
            onClick={() => setSubView('studio')}
          >
            自由统计分析工坊
          </button>
        </div>
      </div>

      {effectiveView === 'studio' ? (
        <div className={styles.studioHost}>{analysisStudio}</div>
      ) : effectiveView === 'periodic' ? (
        <div className={styles.studioHost}>
          <IdePeriodicModelsTable
            results={results}
            onInspectModel={id => {
              setSelectedId(id);
              setSubView('ledger');
            }}
            onDispatchPrompt={onDispatchPrompt}
            onRunSingleOperator={onRunSingleOperator}
          />
        </div>
      ) : (
        <div className={styles.deck}>
          <aside className={styles.rail} aria-label="已锁定统计模型清单">
            <div className={styles.railFilters}>
              <input
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="筛选模型名称、方法或变量…"
                className={styles.railSearch}
                aria-label="筛选已锁定模型"
              />
              <div className={styles.catChips}>
                {CATEGORIES.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={cat === c.id}
                    className={cat === c.id ? styles.catChipActive : styles.catChip}
                    onClick={() => setCat(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>

            <div className={styles.list}>
              {filtered.map((item, idx) => {
                const m = metaOf(item.method);
                const selected = activeResult?.id === item.id;
                const hasPlot =
                  CHART_METHODS.has(item.method) ||
                  Boolean(currentSectionIllustration(report.illustrations, item));
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid="models-ledger-item"
                    aria-pressed={selected}
                    className={selected ? styles.itemActive : styles.item}
                    onClick={() => setSelectedId(item.id)}
                  >
                    <div className={styles.itemHead}>
                      <span className={styles.itemIdx}>{String(idx + 1).padStart(2, '0')}</span>
                      <span className={styles.itemMethod}>{m.label}</span>
                      <span className={styles.itemType}>{hasPlot ? '图 + 表' : '三线表'}</span>
                    </div>
                    <strong className={styles.itemTitle}>{item.title}</strong>
                    <div className={styles.itemFoot}>
                      <span>n = {item.n}</span>
                      <span className={styles.itemHash}>#{item.resultHash.slice(0, 8)}</span>
                    </div>
                  </button>
                );
              })}
              {filtered.length === 0 && (
                <div className={styles.emptyRail}>当前筛选条件下无匹配模型</div>
              )}
            </div>
          </aside>

          <section className={styles.detail} aria-label="模型统计详情与矢量预览">
            {activeResult ? (
              <>
                <header className={styles.detailHead}>
                  <div>
                    <div className={styles.detailTags}>
                      <span className={styles.detailMethodPill}>{metaOf(activeResult.method).label}</span>
                      <span className={styles.detailMetaPill}>有效样本 n = {activeResult.n}</span>
                      <span className={styles.detailHashPill}>
                        SHA-256 · {activeResult.resultHash.slice(0, 12)}
                      </span>
                    </div>
                    <h2 className={styles.detailTitle}>{activeResult.title}</h2>
                  </div>
                  {activePlacement && onJumpToSection && (
                    <button
                      type="button"
                      className={styles.jumpBtn}
                      onClick={() => onJumpToSection(activePlacement.sectionId)}
                    >
                      定位到报告章节 ↗
                    </button>
                  )}
                </header>

                {summaryMetrics.length > 0 && (
                  <div className={styles.metricGrid}>
                    {summaryMetrics.map(m => (
                      <div key={m.label} className={styles.metricCard}>
                        <span>{m.label}</span>
                        <strong>{typeof m.value === 'number' ? Number(m.value.toFixed(4)) : '—'}</strong>
                      </div>
                    ))}
                  </div>
                )}

                {(() => {
                  const activeIllustration = currentSectionIllustration(report.illustrations, activeResult);
                  if (activeIllustration) {
                    return (
                      <div className={styles.figureBox}>
                        <div className={styles.boxLabel}>Python 出版级统计插图预览（180 DPI）</div>
                        {/* eslint-disable-next-line @next/next/no-img-element -- Self-contained verified PNG data URI from Python plot_sandbox. */}
                        <img
                          src={sectionIllustrationDataUrl(activeIllustration)}
                          alt={activeResult.title}
                          className={styles.svgImg}
                        />
                      </div>
                    );
                  }
                  if (!CHART_METHODS.has(activeResult.method)) return null;
                  return (
                    <div className={styles.figureBox}>
                      <div className={styles.boxLabel}>出版级矢量图实时渲染预览</div>
                      {svgLoading ? (
                        <div className={styles.svgLoading}>正在渲染高清矢量图表…</div>
                      ) : svgDataUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element -- Self-contained SVG data URI rendered safely without innerHTML.
                        <img
                          src={svgDataUrl}
                          alt={activeResult.title}
                          className={styles.svgImg}
                        />
                      ) : (
                        <div className={styles.svgLoading}>该模型以规范三线表呈报完整参数</div>
                      )}
                    </div>
                  );
                })()}

                {displayColCount > 0 && activeResult.rows.length > 0 && (
                  <div className={styles.tableBox}>
                    <div className={styles.boxLabel}>
                      规范三线表数据明细（共 {activeResult.rows.length} 行
                      {activePlacement ? ` · 已锚定至 ${activePlacement.sectionTitle}` : ''}）
                    </div>
                    <div className={styles.tableScroll}>
                      <table className={styles.booktabs}>
                        <thead>
                          <tr>
                            {displayHeaders.map((h, i) => (
                              <th key={`${h}-${i}`}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {activeResult.rows.slice(0, 25).map((row, rIdx) => (
                            <tr key={rIdx}>
                              {row.slice(0, displayColCount).map((cell, cIdx) => (
                                <td
                                  key={cIdx}
                                  className={typeof cell === 'number' ? styles.numCell : undefined}
                                >
                                  {cell === null || cell === '' ? '—' : String(cell)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {(activeResult.receipt?.interpretation || activeResult.warnings.length > 0) && (
                  <div className={styles.notesBox}>
                    {activeResult.receipt?.interpretation && (
                      <p className={styles.interpText}>{activeResult.receipt.interpretation}</p>
                    )}
                    {activeResult.warnings.length > 0 && (
                      <ul className={styles.warnList}>
                        {activeResult.warnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className={styles.emptyDetail}>请在左侧选择任意锁定模型查看三线表与矢量图</div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
