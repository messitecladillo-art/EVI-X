'use client';

import { useMemo, useState } from 'react';
import type { ResultSnapshot } from '@/lib/research-quality';
import {
  PERIODIC_EMPIRICAL_MODELS,
  PERIODIC_FAMILIES,
  type PeriodicFamilyId,
  type PeriodicModelElement,
} from '@/lib/ide/prism-appearance';
import styles from './IdePeriodicModelsTable.module.css';

type Props = {
  results: readonly ResultSnapshot[];
  compact?: boolean;
  onInspectModel?: (resultId: string) => void;
  onDispatchPrompt?: (prompt: string) => void;
  onRunSingleOperator?: (operatorId: string, label: string) => Promise<void> | void;
};

/** Crisp 4–5 char Chinese keycap legends so zero tiles ever truncate with ellipsis */
const KEYCAP_SHORT_LABEL: Readonly<Record<number, string>> = {
  1: '四阶质控',
  2: '事后加权',
  3: '频数分布',
  4: '列联卡方',
  5: '连续分布',
  6: '描述矩阵',
  7: '李克特图',
  8: '组间差异',
  9: '群体轮廓',
  10: '相关矩阵',
  11: '秩相关',
  12: '信度 α',
  13: 'KMO效度',
  14: '探索因子',
  15: '碎石效度',
  16: 'OLS回归',
  17: 'HC3稳健',
  18: 'Logit转化',
  19: '中介传导',
  20: '异质检验',
  21: '隐性IPA',
  22: '聚类分群',
  23: '雷达轮廓',
  24: '外生检验',
  25: '帕累托',
  26: '文本词云',
  27: '共现网络',
  28: '分群语义',
  29: '技术路线',
  30: '问卷结构',
  31: '施策矩阵',
  32: '5折ROC',
  33: 'Oster边界',
  34: '缩尾稳健',
  35: '重型中介',
  36: '潜剖LPA',
  37: 'BH-FDR',
  38: '亚组森林',
  39: 'PSM匹配',
  40: '调节斜率',
  41: 'HTMT热图',
  42: 'fsQCA',
  43: 'AIPW·E值',
  44: '四向分解',
  45: 'Uplift树',
  46: 'KANO象限',
  47: '剪影词云',
  48: '红队盲审',
};

function matchResultForElement(
  el: PeriodicModelElement,
  results: readonly ResultSnapshot[],
): ResultSnapshot | null {
  const byId = results.find(r => r.id === el.resultIdHint || r.id.startsWith(el.resultIdHint));
  if (byId) return byId;
  return results.find(r => el.methods.includes(r.method)) ?? null;
}

export default function IdePeriodicModelsTable({
  results,
  compact = false,
  onInspectModel,
  onDispatchPrompt,
  onRunSingleOperator,
}: Props) {
  const [familyFilter, setFamilyFilter] = useState<'all' | PeriodicFamilyId>('all');
  const [selectedNum, setSelectedNum] = useState<number>(32);
  const [runningOpId, setRunningOpId] = useState<string | null>(null);

  const enriched = useMemo(
    () =>
      PERIODIC_EMPIRICAL_MODELS.map(el => ({
        el,
        matched: matchResultForElement(el, results),
      })),
    [results],
  );

  const lockedCount = useMemo(
    () => enriched.filter(item => Boolean(item.matched)).length,
    [enriched],
  );

  const activeItem =
    enriched.find(item => item.el.atomicNumber === selectedNum) ?? enriched[0];

  const familyClass = (family: PeriodicFamilyId): string => {
    switch (family) {
      case 'qc':
        return styles.famQc;
      case 'desc':
        return styles.famDesc;
      case 'psych':
        return styles.famPsych;
      case 'reg':
        return styles.famReg;
      case 'seg':
        return styles.famSeg;
      case 'nlp':
        return styles.famNlp;
      case 'exhibit':
        return styles.famExhibit;
      case 'robust':
        return styles.famRobust;
      case 'causal':
        return styles.famCausal;
    }
  };

  const totalModels = PERIODIC_EMPIRICAL_MODELS.length;
  const activeFamilyMeta = PERIODIC_FAMILIES.find(f => f.id === activeItem.el.family);

  return (
    <div
      className={`${styles.root} ${compact ? styles.rootCompact : ''}`}
      data-testid="evix-periodic-models-table"
    >
      <div className={styles.headRow}>
        <div>
          <h3 className={styles.title}>{totalModels} 阶自适应实证模型元素周期表</h3>
          <p className={styles.sub}>
            九大统计族系键帽阵列（31 阶本地 + 17 阶 Python 出版级重算子）· 当前已锁定{' '}
            <strong>
              {lockedCount}/{totalModels}
            </strong>{' '}
            项实证快照
          </p>
        </div>
        <div className={styles.coverageBox}>
          <span className={styles.coveragePill}>
            {Math.round((lockedCount / totalModels) * 100)}% 点亮
          </span>
          <div className={styles.coverageBar} aria-hidden="true">
            <span style={{ width: `${Math.round((lockedCount / totalModels) * 100)}%` }} />
          </div>
        </div>
      </div>

      <div className={styles.legendRow} role="tablist" aria-label="按统计族系筛选">
        <button
          type="button"
          role="tab"
          aria-selected={familyFilter === 'all'}
          className={familyFilter === 'all' ? styles.legendPillActive : styles.legendPill}
          onClick={() => setFamilyFilter('all')}
        >
          全部 {totalModels} 阶
        </button>
        {PERIODIC_FAMILIES.map(f => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={familyFilter === f.id}
            className={`${familyFilter === f.id ? styles.legendPillActive : styles.legendPill} ${familyClass(f.id)}`}
            onClick={() => setFamilyFilter(f.id)}
          >
            <i className={styles.legendDot} aria-hidden="true" />
            <span>{f.short}</span>
          </button>
        ))}
      </div>

      <div className={styles.keycapDeck}>
        <div className={compact ? styles.gridCompact : styles.gridFull}>
          {enriched.map(({ el, matched }) => {
            const dimmed = familyFilter !== 'all' && el.family !== familyFilter;
            const selected = el.atomicNumber === activeItem.el.atomicNumber;
            const shortName = KEYCAP_SHORT_LABEL[el.atomicNumber] ?? el.name;
            return (
              <button
                key={el.atomicNumber}
                type="button"
                data-testid={`periodic-tile-${el.atomicNumber}`}
                aria-pressed={selected}
                className={`${styles.tile} ${familyClass(el.family)} ${matched ? styles.tileLocked : ''} ${selected ? styles.tileSelected : ''} ${dimmed ? styles.tileDimmed : ''}`}
                title={`${String(el.atomicNumber).padStart(2, '0')} ${el.name} · ${el.summary}`}
                onClick={() => setSelectedNum(el.atomicNumber)}
                onMouseEnter={() => setSelectedNum(el.atomicNumber)}
              >
                <span className={styles.tileLaserBar} aria-hidden="true" />
                <span className={styles.tileTop}>
                  <span className={styles.atomicNum}>{String(el.atomicNumber).padStart(2, '0')}</span>
                  <span
                    className={matched ? styles.lockLedOn : styles.lockLedOff}
                    aria-hidden="true"
                  />
                </span>
                <span className={styles.symbol}>{el.symbol}</span>
                <span className={styles.tileName}>{shortName}</span>
              </button>
            );
          })}

          {/* Slot 32: Tactile Illuminated Launch Keycap completes a flush 8×4 / 4×8 keyboard deck */}
          <button
            type="button"
            data-testid="periodic-tile-run-all"
            className={`${styles.tile} ${styles.tileRunAll} ${familyFilter !== 'all' ? styles.tileDimmed : ''}`}
            title={`一键执行全套 ${totalModels} 阶自适应实证计量与国赛规范成稿`}
            onClick={() =>
              onDispatchPrompt?.(
                `@全流程成稿 请基于当前问卷数据依次执行全套 ${totalModels} 阶实证计量建模、Python 出版级矢量图绘制与规范成稿`,
              )
            }
          >
            <span className={styles.tileTop}>
              <span className={styles.runAllCode}>ALL</span>
              <span className={styles.runAllSpark} aria-hidden="true">✦</span>
            </span>
            <span className={styles.runAllSymbol}>{totalModels}阶</span>
            <span className={styles.runAllLabel}>一键全跑</span>
          </button>
        </div>
      </div>

      <div
        className={`${styles.inspector} ${familyClass(activeItem.el.family)}`}
        data-testid="periodic-active-inspector"
      >
        <div className={styles.inspectorHead}>
          <div className={styles.inspectorIdentity}>
            <span className={styles.inspectorBadge}>
              <small>{String(activeItem.el.atomicNumber).padStart(2, '0')}</small>
              <strong>{activeItem.el.symbol}</strong>
            </span>
            <div>
              <div className={styles.inspectorTitleRow}>
                <strong className={styles.inspectorTitle}>{activeItem.el.name}</strong>
                {activeFamilyMeta && (
                  <span className={styles.inspectorFamilyTag}>{activeFamilyMeta.label}</span>
                )}
              </div>
              <p className={styles.inspectorSummary}>{activeItem.el.summary}</p>
            </div>
          </div>
          <span className={activeItem.matched ? styles.statusLocked : styles.statusIdle}>
            {activeItem.matched ? `已锁定 · n=${activeItem.matched.n}` : '待数据触发'}
          </span>
        </div>

        {activeItem.matched && (
          <div className={styles.metricStrip}>
            <span className={styles.metricItem}>
              SHA-256 #{activeItem.matched.resultHash.slice(0, 8)}
            </span>
            {activeItem.matched.metrics
              .filter(m => m.value !== null && !m.label.includes('｜'))
              .slice(0, 3)
              .map(m => (
                <span key={m.label} className={styles.metricItem}>
                  {m.label}：{String(m.value)}
                </span>
              ))}
          </div>
        )}

        <div className={styles.inspectorActions}>
          {activeItem.matched && onInspectModel && (
            <button
              type="button"
              className={styles.actionPrimary}
              onClick={() => onInspectModel(activeItem.matched!.id)}
            >
              查看该模型矢量图与三线表 ↗
            </button>
          )}
          {activeItem.el.pythonOperatorId && onRunSingleOperator && (
            <button
              type="button"
              data-testid={`periodic-run-single-${activeItem.el.pythonOperatorId}`}
              disabled={runningOpId !== null}
              className={activeItem.matched ? styles.actionSecondary : styles.actionPrimary}
              onClick={async () => {
                const opId = activeItem.el.pythonOperatorId!;
                setRunningOpId(opId);
                try {
                  await onRunSingleOperator(opId, activeItem.el.name);
                } finally {
                  setRunningOpId(null);
                }
              }}
            >
              {runningOpId === activeItem.el.pythonOperatorId
                ? '正在运行 Python 单算子…'
                : '⚡ 单算子重跑并热织入报告'}
            </button>
          )}
          {onDispatchPrompt && (
            <button
              type="button"
              className={styles.actionSecondary}
              onClick={() => onDispatchPrompt(activeItem.el.promptHint)}
            >
              向助手下达此阶分析指令
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
