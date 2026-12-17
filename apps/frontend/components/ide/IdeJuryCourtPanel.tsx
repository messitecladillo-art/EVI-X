'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { EditorContent } from '@/lib/editor-model';
import {
  buildAutoHealReportCandidate,
  fetchBackendJuryCourtAudit,
  type JuryCourtAuditResponse,
  type JuryCourtIssue,
  type JuryRadarDimension,
} from '@/lib/ide/report-auto-healer';
import type { Questionnaire } from '@/lib/questionnaire';

type Props = {
  report: EditorContent;
  questionnaire: Questionnaire | null;
  estimatedPages: number;
  onOpenSection: (sectionId: string) => void;
  onStageAutoHeal: (nextReport: EditorContent, labels: string[]) => void;
};

function PentagonRadarSvg({ dims }: { dims: readonly JuryRadarDimension[] }) {
  const safeDims = dims.slice(0, 5);
  if (safeDims.length < 3) return null;
  const cx = 130;
  const cy = 116;
  const rMax = 76;
  const count = safeDims.length;

  const pointAt = (idx: number, ratio: number): [number, number] => {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / count;
    return [cx + Math.cos(angle) * rMax * ratio, cy + Math.sin(angle) * rMax * ratio];
  };

  const rings = [0.25, 0.5, 0.75, 1.0].map(ratio =>
    safeDims.map((_, idx) => pointAt(idx, ratio).map(v => v.toFixed(1)).join(',')).join(' '),
  );

  const dataPoly = safeDims
    .map((d, idx) => pointAt(idx, Math.max(0.12, Math.min(1, d.pct / 100))).map(v => v.toFixed(1)).join(','))
    .join(' ');

  return (
    <svg
      viewBox="-44 -18 348 268"
      width="100%"
      aria-label="五维国赛评审雷达图"
      style={{ display: 'block', margin: '0 auto', maxWidth: 320, height: 'auto', overflow: 'visible' }}
    >
      {rings.map((pts, i) => (
        <polygon
          key={i}
          points={pts}
          fill={i === rings.length - 1 ? 'rgba(15,118,110,0.04)' : 'none'}
          stroke="rgba(100,116,139,0.22)"
          strokeWidth={i === rings.length - 1 ? 1.1 : 0.8}
        />
      ))}
      {safeDims.map((_, idx) => {
        const [x, y] = pointAt(idx, 1);
        return (
          <line
            key={idx}
            x1={cx}
            y1={cy}
            x2={x}
            y2={y}
            stroke="rgba(100,116,139,0.2)"
            strokeWidth={0.8}
          />
        );
      })}
      <polygon
        points={dataPoly}
        fill="rgba(15, 118, 110, 0.22)"
        stroke="#0F766E"
        strokeWidth={2}
        strokeLinejoin="round"
      />
      {safeDims.map((d, idx) => {
        const ratio = Math.max(0.12, Math.min(1, d.pct / 100));
        const [px, py] = pointAt(idx, ratio);
        const [lx, ly] = pointAt(idx, 1.24);
        return (
          <g key={d.id}>
            <circle cx={px} cy={py} r={3.6} fill="#0F766E" stroke="#FFFFFF" strokeWidth={1.3} />
            <text
              x={lx}
              y={ly}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize="10.5"
              fontWeight="600"
              fill="currentColor"
            >
              {d.label}
            </text>
            <text
              x={lx}
              y={ly + 12}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize="9.5"
              fill="#0F766E"
              fontFamily="monospace"
            >
              {Math.round(d.pct)}%
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export default function IdeJuryCourtPanel({
  report,
  questionnaire,
  estimatedPages,
  onOpenSection,
  onStageAutoHeal,
}: Props) {
  const [audit, setAudit] = useState<JuryCourtAuditResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<'all' | 'error' | 'warn'>('all');
  const [healNote, setHealNote] = useState<string | null>(null);

  const runAudit = useCallback(async () => {
    setLoading(true);
    setHealNote(null);
    try {
      const res = await fetchBackendJuryCourtAudit({
        report,
        questionnaire,
        estimatedPages,
      });
      if (res) setAudit(res);
    } finally {
      setLoading(false);
    }
  }, [report, questionnaire, estimatedPages]);

  useEffect(() => {
    void runAudit();
  }, [runAudit]);

  const filteredIssues = useMemo(() => {
    if (!audit) return [];
    if (filter === 'all') return audit.issues;
    return audit.issues.filter(i => i.severity === filter);
  }, [audit, filter]);

  const handleAutoHeal = () => {
    const healed = buildAutoHealReportCandidate(report, audit?.issues);
    if (healed.healedCount === 0) {
      setHealNote('当前正文已无机械可修红线（零 AI 套话、零 p=0.000、零盲审校名泄漏，摘要字数达标）。');
      return;
    }
    onStageAutoHeal(healed.nextReport, healed.healedLabels);
    setHealNote(
      `已生成红队自愈补丁（共修复 ${healed.healedCount} 处：${healed.healedLabels.slice(0, 4).join('、')}），请在 Diff 审阅面板点击接受即可生效。`,
    );
  };

  const severityColor = (sev: JuryCourtIssue['severity']) =>
    sev === 'error' ? '#B91C1C' : sev === 'warn' ? '#B45309' : '#0F766E';

  return (
    <section
      data-testid="evix-jury-court-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
        padding: 18,
        marginBottom: 18,
        borderRadius: 14,
        background: 'color-mix(in srgb, var(--surface) 82%, transparent)',
        border: '1px solid var(--line)',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div>
          <div style={{ fontSize: 11, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--ink-soft)' }}>
            RED-TEAM JURY COURT · 650 KB NATIONAL AWARD AUDITOR
          </div>
          <h3 style={{ margin: '3px 0 0', fontSize: 17, fontWeight: 700, color: 'var(--ink)' }}>
            国赛红队盲审法庭与一键自愈引擎
          </h3>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button
            type="button"
            disabled={loading}
            onClick={() => void runAudit()}
            style={{
              padding: '6px 13px',
              borderRadius: 8,
              border: '1px solid var(--line-strong)',
              background: 'transparent',
              color: 'var(--ink)',
              fontSize: 12,
              fontWeight: 600,
              cursor: loading ? 'wait' : 'pointer',
            }}
          >
            {loading ? '审稿核算中…' : '重新红队评审'}
          </button>
          <button
            type="button"
            data-testid="evix-jury-auto-heal"
            onClick={handleAutoHeal}
            style={{
              padding: '6px 14px',
              borderRadius: 8,
              border: 'none',
              background: '#0F766E',
              color: '#FFFFFF',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            一键自愈可修项（生成 Diff）
          </button>
        </div>
      </div>

      {healNote && (
        <div
          role="status"
          style={{
            padding: '9px 12px',
            borderRadius: 9,
            background: 'rgba(15,118,110,0.1)',
            color: 'var(--ink)',
            fontSize: 12.5,
          }}
        >
          {healNote}
        </div>
      )}

      {audit ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))',
            gap: 18,
            alignItems: 'start',
          }}
        >
          {/* Left: Radar + KPI summary */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                padding: '10px 14px',
                borderRadius: 10,
                background: 'var(--paper)',
                border: '1px solid var(--line)',
              }}
            >
              <div>
                <div style={{ fontSize: 11, color: 'var(--ink-soft)' }}>模拟国赛评级</div>
                <div style={{ fontSize: 15, fontWeight: 700, color: '#0F766E', marginTop: 2 }}>
                  {audit.awardTier}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <span style={{ fontSize: 28, fontWeight: 800, fontFamily: 'monospace', color: 'var(--ink)' }}>
                  {Math.round(audit.overallScore)}
                </span>
                <span style={{ fontSize: 12, color: 'var(--ink-soft)' }}> / 100</span>
              </div>
            </div>

            <PentagonRadarSvg dims={audit.radarDimensions} />

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, fontSize: 11.5 }}>
              <div style={{ padding: '7px 8px', borderRadius: 8, background: 'var(--paper)', border: '1px solid var(--line)' }}>
                <div style={{ color: 'var(--ink-soft)' }}>硬红线</div>
                <div style={{ fontWeight: 700, fontFamily: 'monospace', color: audit.summary.errors > 0 ? '#B91C1C' : '#0F766E' }}>
                  {audit.summary.errors} 项
                </div>
              </div>
              <div style={{ padding: '7px 8px', borderRadius: 8, background: 'var(--paper)', border: '1px solid var(--line)' }}>
                <div style={{ color: 'var(--ink-soft)' }}>跨章口径</div>
                <div style={{ fontWeight: 700, color: audit.consistencySummary.passed ? '#0F766E' : '#B45309' }}>
                  {audit.consistencySummary.passed ? '一致' : '待核对'}
                </div>
              </div>
              <div style={{ padding: '7px 8px', borderRadius: 8, background: 'var(--paper)', border: '1px solid var(--line)' }}>
                <div style={{ color: 'var(--ink-soft)' }}>65 页预算</div>
                <div style={{ fontWeight: 700, fontFamily: 'monospace', color: audit.pageBudgetSummary.withinCap ? '#0F766E' : '#B91C1C' }}>
                  {audit.summary.estimatedPages}/{audit.summary.pageLimit}p
                </div>
              </div>
            </div>
          </div>

          {/* Right: Issue list */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', gap: 6 }}>
                {(
                  [
                    ['all', `全部 (${audit.issues.length})`],
                    ['error', `红线 (${audit.summary.errors})`],
                    ['warn', `警告 (${audit.summary.warnings})`],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setFilter(k)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 99,
                      border: filter === k ? '1px solid var(--accent)' : '1px solid var(--line)',
                      background: filter === k ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent',
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: 'var(--ink)',
                      cursor: 'pointer',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                可自动修复：{audit.summary.autoFixableCount} 项
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 7, maxHeight: 270, overflowY: 'auto', paddingRight: 4 }}>
              {filteredIssues.length === 0 ? (
                <div style={{ padding: 14, borderRadius: 9, background: 'var(--paper)', fontSize: 12.5, color: '#0F766E' }}>
                  当前筛选下零问题，已通过国赛红队硬约束检验。
                </div>
              ) : (
                filteredIssues.slice(0, 24).map(issue => (
                  <div
                    key={issue.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      gap: 10,
                      padding: '9px 11px',
                      borderRadius: 9,
                      background: 'var(--paper)',
                      borderLeft: `3px solid ${severityColor(issue.severity)}`,
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            color: severityColor(issue.severity),
                            textTransform: 'uppercase',
                          }}
                        >
                          {issue.severity === 'error' ? '红线' : issue.severity === 'warn' ? '警示' : '提示'}
                        </span>
                        <span style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--ink-soft)' }}>
                          {issue.code}
                        </span>
                        {issue.autoFixable && (
                          <span
                            style={{
                              fontSize: 10.5,
                              padding: '1px 6px',
                              borderRadius: 99,
                              background: 'rgba(15,118,110,0.12)',
                              color: '#0F766E',
                              fontWeight: 600,
                            }}
                          >
                            可自愈
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 12.5, lineHeight: 1.45, color: 'var(--ink)' }}>{issue.message}</div>
                    </div>
                    {issue.sectionId && (
                      <button
                        type="button"
                        onClick={() => onOpenSection(issue.sectionId!)}
                        style={{
                          flexShrink: 0,
                          padding: '3px 9px',
                          borderRadius: 6,
                          border: '1px solid var(--line-strong)',
                          background: 'transparent',
                          fontSize: 11,
                          color: 'var(--accent)',
                          cursor: 'pointer',
                        }}
                      >
                        定位章节
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      ) : (
        <div style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>
          {loading ? '正在调用 650 KB 后端国赛红队评审内核…' : '点击「重新红队评审」运行五维评分与跨章一致性审计。'}
        </div>
      )}
    </section>
  );
}
