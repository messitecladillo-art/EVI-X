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
}: Props) {
  const [familyFilter, setFamilyFilter] = useState<'all' | PeriodicFamilyId>('all');
  const [selectedNum, setSelectedNum] = useState<number>(16);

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
    }
  };

  return (
    <div
      className={`${styles.root} ${compact ? styles.rootCompact : ''}`}
      data-testid="evix-periodic-models-table"
    >
      <div className={styles.headRow}>
        <div>
          <h3 className={styles.title}>31 阶实证模型元素周期表</h3>
          <p className={styles.sub}>
            七大统计族系 · 当前已锁定 <strong>{lockedCount}/31</strong> 项真实模型快照
          </p>
        </div>
        <span className={styles.coveragePill}>
          {Math.round((lockedCount / 31) * 100)}% 点亮
        </span>
      </div>

      <div className={styles.legendRow} role="tablist" aria-label="按统计族系筛选">
        <button
          type="button"
          role="tab"
          aria-selected={familyFilter === 'all'}
          className={familyFilter === 'all' ? styles.legendPillActive : styles.legendPill}
          onClick={() => setFamilyFilter('all')}
        >
          全部 31 阶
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

      <div className={compact ? styles.gridCompact : styles.gridFull}>
        {enriched.map(({ el, matched }) => {
          const dimmed = familyFilter !== 'all' && el.family !== familyFilter;
          const selected = el.atomicNumber === activeItem.el.atomicNumber;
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
              <span className={styles.tileTop}>
                <span className={styles.atomicNum}>{String(el.atomicNumber).padStart(2, '0')}</span>
                <span
                  className={matched ? styles.lockLedOn : styles.lockLedOff}
                  aria-hidden="true"
                />
              </span>
              <span className={styles.symbol}>{el.symbol}</span>
              <span className={styles.tileName}>{el.name}</span>
            </button>
          );
        })}
      </div>

      <div className={styles.inspector} data-testid="periodic-active-inspector">
        <div className={styles.inspectorHead}>
          <div className={styles.inspectorIdentity}>
            <span className={`${styles.inspectorBadge} ${familyClass(activeItem.el.family)}`}>
              {String(activeItem.el.atomicNumber).padStart(2, '0')} · {activeItem.el.symbol}
            </span>
            <div>
              <strong className={styles.inspectorTitle}>{activeItem.el.name}</strong>
              <p className={styles.inspectorSummary}>{activeItem.el.summary}</p>
            </div>
          </div>
          <span
            className={activeItem.matched ? styles.statusLocked : styles.statusIdle}
          >
            {activeItem.matched
              ? `已锁定 · n=${activeItem.matched.n}`
              : '待数据触发'}
          </span>
        </div>

        {activeItem.matched && (
          <div className={styles.metricStrip}>
            <span className={styles.metricItem}>
              快照指纹 #{activeItem.matched.resultHash.slice(0, 8)}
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
          {onDispatchPrompt && (
            <button
              type="button"
              className={activeItem.matched ? styles.actionSecondary : styles.actionPrimary}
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
