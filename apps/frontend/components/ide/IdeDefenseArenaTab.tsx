'use client';

import { useCallback, useEffect, useState } from 'react';
import type { EditorContent } from '@/lib/editor-model';
import type { Questionnaire } from '@/lib/questionnaire';

interface KillerQuestionCard {
  id: string;
  tag: string;
  severity: 'high' | 'medium' | string;
  question: string;
  anchorEvidence: string;
  defenseScript: string;
  sectionId?: string | null;
}

interface RoadshowCueItem {
  slideIndex: number;
  title: string;
  allocatedSeconds: number;
  cueNotes: string;
}

interface DefenseArenaResponse {
  schema: 'DefenseArenaPack/v1';
  totalSeconds: number;
  vulnerabilityCount: number;
  killerQuestions: KillerQuestionCard[];
  roadshowCues: RoadshowCueItem[];
  pacingRule: string;
}

type Props = {
  report: EditorContent;
  questionnaire: Questionnaire | null;
  onOpenSection: (sectionId: string) => void;
};

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function splitScriptSteps(raw: string): string[] {
  const txt = String(raw || '').trim();
  if (!txt) return [];
  const parts = txt
    .split(/(?=(?:①|②|③|1[、.．]|2[、.．]|3[、.．]|第一步|第二步|第三步))/u)
    .map(p => p.trim())
    .filter(Boolean);
  return parts.length >= 2 ? parts : [txt];
}

export default function IdeDefenseArenaTab({
  report,
  questionnaire,
  onOpenSection,
}: Props) {
  const [pack, setPack] = useState<DefenseArenaResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedNote, setCopiedNote] = useState<string | null>(null);

  // 8-minute (480s) interactive roadshow timer
  const [totalSec, setTotalSec] = useState(480);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);

  const loadArena = useCallback(async () => {
    setLoading(true);
    try {
      const {
        coverImage: _c,
        frameImage: _f,
        illustrations: _ill,
        latex: _tex,
        ...compactReport
      } = report;
      void _c; void _f; void _ill; void _tex;
      const res = await fetch('/api/reports/defense-arena', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          report: compactReport,
          ...(questionnaire ? { questionnaire } : {}),
          totalSeconds: totalSec,
        }),
      });
      if (!res.ok) return;
      const raw = (await res.json()) as Record<string, unknown>;
      if (raw?.schema !== 'DefenseArenaPack/v1') return;

      const rawQs = Array.isArray(raw.killerQuestions)
        ? raw.killerQuestions
        : Array.isArray(raw.questions)
          ? raw.questions
          : [];
      const killerQuestions: KillerQuestionCard[] = rawQs
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item, idx) => ({
          id: String(item.id || `q-${idx + 1}`),
          tag: String(item.tag || item.category || '评委深度追问'),
          severity: String(item.severity || 'medium'),
          question: String(item.question || ''),
          anchorEvidence: String(item.anchorEvidence || item.triggerEvidence || '全书实证统计链'),
          defenseScript: String(
            item.defenseScript ||
              [item.scriptStep1Acknowledge, item.scriptStep2Evidence, item.scriptStep3Upgrade]
                .filter(Boolean)
                .join(' '),
          ),
          sectionId: typeof item.sectionId === 'string' ? item.sectionId : typeof item.targetSectionId === 'string' ? item.targetSectionId : null,
        }))
        .filter(q => q.question.trim().length > 0);

      const rawCues = Array.isArray(raw.roadshowCues)
        ? raw.roadshowCues
        : Array.isArray(raw.slidePacing)
          ? raw.slidePacing
          : [];
      const roadshowCues: RoadshowCueItem[] = rawCues
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item, idx) => ({
          slideIndex: Number(item.slideIndex ?? item.index ?? idx + 1),
          title: String(item.title || `第 ${idx + 1} 页`),
          allocatedSeconds: Number(item.allocatedSeconds ?? 45),
          cueNotes: String(item.cueNotes ?? item.cue ?? ''),
        }));

      const normalized: DefenseArenaResponse = {
        schema: 'DefenseArenaPack/v1',
        totalSeconds: Number(raw.totalSeconds ?? totalSec),
        vulnerabilityCount: Number(raw.vulnerabilityCount ?? killerQuestions.length),
        killerQuestions,
        roadshowCues,
        pacingRule: String(raw.pacingRule || '黄金 18% 破题 / 14% 抽样质控 / 48% 实证机理 / 20% 四要素施策'),
      };
      setPack(normalized);
      if (killerQuestions[0]?.id) setExpandedId(killerQuestions[0].id);
    } finally {
      setLoading(false);
    }
  }, [report, questionnaire, totalSec]);

  useEffect(() => {
    void loadArena();
  }, [loadArena]);

  useEffect(() => {
    if (!timerRunning) return;
    const handle = window.setInterval(() => {
      setElapsedSec(prev => {
        if (prev + 1 >= totalSec) {
          setTimerRunning(false);
          return totalSec;
        }
        return prev + 1;
      });
    }, 1000);
    return () => window.clearInterval(handle);
  }, [timerRunning, totalSec]);

  const remaining = Math.max(0, totalSec - elapsedSec);
  const pct = Math.min(100, Math.round((elapsedSec / Math.max(1, totalSec)) * 100));

  const pacing = pack?.roadshowCues ?? [];
  const questions = pack?.killerQuestions ?? [];
  const vulnTags = Array.from(new Set(questions.map(q => q.tag).filter(Boolean))).slice(0, 6);

  let acc = 0;
  let activeSlideIdx = 0;
  for (let i = 0; i < pacing.length; i += 1) {
    acc += pacing[i].allocatedSeconds;
    if (elapsedSec < acc) {
      activeSlideIdx = i;
      break;
    }
    activeSlideIdx = i;
  }

  const activeSlide = pacing[activeSlideIdx] ?? null;

  const handleCopyHandcard = async () => {
    if (!questions.length) return;
    const md = [
      `# ${report.title || '研究报告'} · 总决赛靶向追问防守手卡`,
      '',
      ...questions.flatMap((q, idx) => [
        `## Q${idx + 1} [${q.tag}] ${q.question}`,
        `- **触发证据**：${q.anchorEvidence}`,
        `- **防守应答话术**：${q.defenseScript}`,
        '',
      ]),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(md);
      setCopiedNote('已复制全套靶向追问防守手卡（Markdown）到剪贴板。');
    } catch {
      setCopiedNote('浏览器未授权剪贴板写入，可直接展开下方卡片背诵。');
    }
  };

  return (
    <section
      data-testid="evix-defense-arena-panel"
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
      <header style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div>
          <div style={{ fontSize: 11, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--ink-soft)' }}>
            NATIONAL FINALS ADVERSARIAL DEFENSE ARENA
          </div>
          <h3 style={{ margin: '3px 0 0', fontSize: 17, fontWeight: 700, color: 'var(--ink)' }}>
            总决赛靶向追问攻防竞技场与 8 分钟路演提词台
          </h3>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={loading || questions.length === 0}
            onClick={() => void handleCopyHandcard()}
            style={{
              padding: '6px 12px',
              borderRadius: 8,
              border: '1px solid var(--line-strong)',
              background: 'transparent',
              color: 'var(--ink)',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            复制防守手卡
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadArena()}
            style={{
              padding: '6px 13px',
              borderRadius: 8,
              border: 'none',
              background: '#0F766E',
              color: '#FFFFFF',
              fontSize: 12,
              fontWeight: 600,
              cursor: loading ? 'wait' : 'pointer',
            }}
          >
            {loading ? '正在扫描模型脆弱点…' : '重新扫描实证漏洞并出题'}
          </button>
        </div>
      </header>

      {copiedNote && (
        <div role="status" style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(15,118,110,0.1)', fontSize: 12 }}>
          {copiedNote}
        </div>
      )}

      {/* Live 8-Minute Roadshow Teleprompter */}
      <div
        style={{
          padding: 14,
          borderRadius: 12,
          background: 'var(--paper)',
          border: '1px solid var(--line)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
            <span
              data-testid="evix-defense-clock"
              style={{
                fontSize: 26,
                fontWeight: 800,
                fontFamily: 'monospace',
                color: remaining <= 60 ? '#B91C1C' : 'var(--ink)',
              }}
            >
              {fmtClock(remaining)}
            </span>
            <span style={{ fontSize: 12, color: 'var(--ink-soft)' }}>
              已讲 {fmtClock(elapsedSec)} / 总限 {fmtClock(totalSec)}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 7, alignItems: 'center', flexWrap: 'wrap' }}>
            {[300, 480, 600].map(sec => (
              <button
                key={sec}
                type="button"
                onClick={() => {
                  setTotalSec(sec);
                  setElapsedSec(0);
                  setTimerRunning(false);
                }}
                style={{
                  padding: '3px 8px',
                  borderRadius: 6,
                  border: totalSec === sec ? '1px solid var(--accent)' : '1px solid var(--line)',
                  background: totalSec === sec ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent',
                  fontSize: 11.5,
                  color: 'var(--ink)',
                  cursor: 'pointer',
                }}
              >
                {sec / 60}分钟
              </button>
            ))}
            <button
              type="button"
              data-testid="evix-defense-timer-toggle"
              onClick={() => setTimerRunning(v => !v)}
              style={{
                padding: '5px 13px',
                borderRadius: 7,
                border: 'none',
                background: timerRunning ? '#B45309' : '#0F766E',
                color: '#FFFFFF',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {timerRunning ? '暂停计时' : elapsedSec > 0 ? '继续路演' : '开始 8 分钟倒计时'}
            </button>
            <button
              type="button"
              onClick={() => {
                setTimerRunning(false);
                setElapsedSec(0);
              }}
              style={{
                padding: '5px 10px',
                borderRadius: 7,
                border: '1px solid var(--line)',
                background: 'transparent',
                color: 'var(--ink-soft)',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              归零
            </button>
          </div>
        </div>

        <div style={{ height: 6, borderRadius: 99, background: 'var(--surface)', overflow: 'hidden' }}>
          <div
            style={{
              height: '100%',
              width: `${pct}%`,
              background: remaining <= 60 ? '#B91C1C' : '#0F766E',
              transition: 'width 0.35s linear',
            }}
          />
        </div>

        {pack?.pacingRule && (
          <div style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>节奏黄金律：{pack.pacingRule}</div>
        )}

        {pacing.length > 0 && (
          <>
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
              {pacing.slice(0, 10).map((sl, idx) => (
                <div
                  key={sl.slideIndex}
                  style={{
                    flex: '0 0 auto',
                    minWidth: 128,
                    padding: '6px 9px',
                    borderRadius: 8,
                    border: idx === activeSlideIdx ? '1.5px solid #0F766E' : '1px solid var(--line)',
                    background: idx === activeSlideIdx ? 'rgba(15,118,110,0.08)' : 'transparent',
                    fontSize: 11.5,
                  }}
                >
                  <div style={{ fontWeight: 700, color: 'var(--ink)' }}>
                    P{sl.slideIndex} · {sl.allocatedSeconds}s
                  </div>
                  <div
                    style={{
                      color: 'var(--ink-soft)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      maxWidth: 145,
                    }}
                  >
                    {sl.title}
                  </div>
                </div>
              ))}
            </div>
            {activeSlide?.cueNotes && (
              <div style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--ink)', padding: '8px 10px', borderRadius: 8, background: 'var(--surface)' }}>
                <strong>当前页口播提词（P{activeSlide.slideIndex}）：</strong>
                {activeSlide.cueNotes}
              </div>
            )}
          </>
        )}
      </div>

      {/* Detected Empirical Vulnerabilities */}
      {vulnTags.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-soft)' }}>
            本报告实证靶向考点（{pack?.vulnerabilityCount ?? questions.length} 题）：
          </span>
          {vulnTags.map((tag, idx) => (
            <span
              key={idx}
              style={{
                padding: '3px 9px',
                borderRadius: 99,
                background: 'rgba(180, 83, 9, 0.12)',
                color: '#B45309',
                fontSize: 11.5,
                fontWeight: 600,
              }}
            >
              ⚡ {tag}
            </span>
          ))}
        </div>
      )}

      {/* Targeted Killer Question Cards */}
      {questions.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {questions.map((q, idx) => {
            const open = expandedId === q.id;
            const steps = splitScriptSteps(q.defenseScript);
            return (
              <div
                key={q.id}
                style={{
                  borderRadius: 11,
                  background: 'var(--paper)',
                  border: '1px solid var(--line)',
                  overflow: 'hidden',
                }}
              >
                <button
                  type="button"
                  onClick={() => setExpandedId(open ? null : q.id)}
                  style={{
                    width: '100%',
                    padding: '12px 14px',
                    background: 'transparent',
                    border: 'none',
                    textAlign: 'left',
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          padding: '1px 7px',
                          borderRadius: 99,
                          fontSize: 10.5,
                          fontWeight: 700,
                          background: q.severity === 'high' ? 'rgba(185,28,28,0.12)' : 'rgba(15,118,110,0.12)',
                          color: q.severity === 'high' ? '#B91C1C' : '#0F766E',
                        }}
                      >
                        Q{idx + 1} · {q.tag}
                      </span>
                      <span style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                        实证锚点：{q.anchorEvidence}
                      </span>
                    </div>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ink)', lineHeight: 1.45 }}>
                      “{q.question}”
                    </div>
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--accent)', flexShrink: 0 }}>
                    {open ? '收起应答 ▴' : '展开防守话术 ▾'}
                  </span>
                </button>

                {open && (
                  <div
                    style={{
                      padding: '10px 14px 14px',
                      borderTop: '1px solid var(--line)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7,
                      fontSize: 12.5,
                      lineHeight: 1.65,
                      color: 'var(--ink)',
                    }}
                  >
                    {steps.map((st, si) => (
                      <div key={si}>{st}</div>
                    ))}
                    {q.sectionId && (
                      <div>
                        <button
                          type="button"
                          onClick={() => onOpenSection(q.sectionId!)}
                          style={{
                            padding: '3px 10px',
                            borderRadius: 6,
                            border: '1px solid var(--line-strong)',
                            background: 'transparent',
                            color: 'var(--accent)',
                            fontSize: 11.5,
                            cursor: 'pointer',
                          }}
                        >
                          跳转正文核对对应实证段落 ↗
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>
          {loading ? '正在深度扫描全书统计指标并生成定制杀手级追问…' : '暂无追问卡片，请点击上方按钮重新扫描。'}
        </div>
      )}
    </section>
  );
}
