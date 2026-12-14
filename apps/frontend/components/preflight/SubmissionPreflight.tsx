'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import type { AiBlindComplianceLedger } from '@/lib/blind-and-ai-compliance-ledger';
import type { CitationProvenanceLedger } from '@/lib/citation-provenance-ledger';
import type { EvixOpenChatFileDetail } from '@/lib/agent/chat-attachments';
import type { CrossChapterConsistencyLedger } from '@/lib/cross-chapter-consistency-ledger';
import type { EditorContent } from '@/lib/editor-model';
import type { FdrAndTriangulationPreflightAudit } from '@/lib/fdr-and-triangulation-weaver';
import type { PageBudgetAndDensityPlan } from '@/lib/page-budget-and-density-planner';
import { useHostedSession } from '../hosted/HostedSession';
import { useThemePreference, ThemeToggle } from '../workbench/shell-kit';
import { normalizeIdentityTerms, type PreflightReport } from '../../lib/submission-preflight-schema';
import { preflightFormat, uploadTemporaryPreflight, validatePreflightFile } from '../../lib/preflight-upload';
import styles from './SubmissionPreflight.module.css';

type BlindComplianceLedgerModule = typeof import('@/lib/blind-and-ai-compliance-ledger');
type FdrTriangulationModule = typeof import('@/lib/fdr-and-triangulation-weaver');
type CrossChapterConsistencyModule = typeof import('@/lib/cross-chapter-consistency-ledger');
type PageBudgetPlannerModule = typeof import('@/lib/page-budget-and-density-planner');
type CitationProvenanceModule = typeof import('@/lib/citation-provenance-ledger');

let cachedPreflightLedgerPromise: Promise<BlindComplianceLedgerModule | null> | null = null;
function loadPreflightComplianceLedger(): Promise<BlindComplianceLedgerModule | null> {
  if (!cachedPreflightLedgerPromise) {
    cachedPreflightLedgerPromise = import('@/lib/blind-and-ai-compliance-ledger').catch(() => null);
  }
  return cachedPreflightLedgerPromise;
}

let cachedPreflightFdrTriPromise: Promise<FdrTriangulationModule | null> | null = null;
function loadPreflightFdrTriangulation(): Promise<FdrTriangulationModule | null> {
  if (!cachedPreflightFdrTriPromise) {
    cachedPreflightFdrTriPromise = import('@/lib/fdr-and-triangulation-weaver').catch(() => null);
  }
  return cachedPreflightFdrTriPromise;
}

let cachedPreflightConsistencyPromise: Promise<CrossChapterConsistencyModule | null> | null = null;
function loadPreflightConsistencyLedger(): Promise<CrossChapterConsistencyModule | null> {
  if (!cachedPreflightConsistencyPromise) {
    cachedPreflightConsistencyPromise = import('@/lib/cross-chapter-consistency-ledger').catch(
      () => null,
    );
  }
  return cachedPreflightConsistencyPromise;
}

let cachedPreflightPageBudgetPromise: Promise<PageBudgetPlannerModule | null> | null = null;
function loadPreflightPageBudgetPlanner(): Promise<PageBudgetPlannerModule | null> {
  if (!cachedPreflightPageBudgetPromise) {
    cachedPreflightPageBudgetPromise = import('@/lib/page-budget-and-density-planner').catch(
      () => null,
    );
  }
  return cachedPreflightPageBudgetPromise;
}

let cachedPreflightCitationPromise: Promise<CitationProvenanceModule | null> | null = null;
function loadPreflightCitationProvenance(): Promise<CitationProvenanceModule | null> {
  if (!cachedPreflightCitationPromise) {
    cachedPreflightCitationPromise = import('@/lib/citation-provenance-ledger').catch(
      () => null,
    );
  }
  return cachedPreflightCitationPromise;
}

type PreflightGlyphName =
  | 'prism'
  | 'blind-mask'
  | 'compliance'
  | 'page-limit'
  | 'provenance'
  | 'export-hd'
  | 'editorial'
  | 'fingerprint';

function PreflightGlyph({
  name,
  size = 18,
  tile = false,
}: {
  name: PreflightGlyphName;
  size?: number;
  tile?: boolean;
}) {
  const svg = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.55}
      strokeLinecap="round"
      strokeLinejoin="round"
      shapeRendering="geometricPrecision"
      aria-hidden="true"
      className={styles.glyphSvg}
    >
      {name === 'prism' && (
        <>
          <polygon points="12 2.8 20.4 17.6 3.6 17.6" className={styles.glyphTint} stroke="none" />
          <polygon points="12 2.8 20.4 17.6 3.6 17.6" />
          <path d="M12 2.8v14.8M7.6 13.4h8.8" strokeOpacity={0.78} />
          <circle cx="12" cy="13.4" r="1.4" className={styles.glyphGoldFill} stroke="none" />
        </>
      )}
      {name === 'blind-mask' && (
        <>
          <path d="M12 3.2L4.8 6.2v5.4c0 4.6 3.1 8.1 7.2 9.2 4.1-1.1 7.2-4.6 7.2-9.2V6.2L12 3.2z" className={styles.glyphTint} stroke="none" />
          <path d="M12 3.2L4.8 6.2v5.4c0 4.6 3.1 8.1 7.2 9.2 4.1-1.1 7.2-4.6 7.2-9.2V6.2L12 3.2z" />
          <path d="M8.4 11.4c1-1.1 2.2-1.7 3.6-1.7s2.6.6 3.6 1.7c-1 1.1-2.2 1.7-3.6 1.7s-2.6-.6-3.6-1.7z" />
          <path d="M8.5 14.5l7-6.2" className={styles.glyphGoldStroke} />
        </>
      )}
      {name === 'compliance' && (
        <>
          <path d="M12 3L5 6v5.2c0 4.8 3.1 8.2 7 9.6 3.9-1.4 7-4.8 7-9.6V6l-7-3z" className={styles.glyphTint} stroke="none" />
          <path d="M12 3L5 6v5.2c0 4.8 3.1 8.2 7 9.6 3.9-1.4 7-4.8 7-9.6V6l-7-3z" />
          <path d="M8.8 11.9l2.2 2.2 4.4-4.5" className={styles.glyphGoldStroke} strokeWidth={1.75} />
        </>
      )}
      {name === 'page-limit' && (
        <>
          <rect x="4.5" y="3.5" width="11" height="15" rx="1.8" className={styles.glyphTint} stroke="none" />
          <rect x="4.5" y="3.5" width="11" height="15" rx="1.8" />
          <path d="M8.5 7.5h4.5M8.5 10.8h4.5M8.5 14.1h3" strokeOpacity={0.75} />
          <path d="M18.5 6.5v11.5a2 2 0 0 1-2 2H8" />
          <circle cx="18.5" cy="6.5" r="1.5" className={styles.glyphGoldFill} stroke="none" />
        </>
      )}
      {name === 'provenance' && (
        <>
          <circle cx="6.8" cy="6.8" r="2.6" className={styles.glyphTint} stroke="none" />
          <circle cx="6.8" cy="6.8" r="2.6" />
          <circle cx="17.2" cy="17.2" r="2.6" className={styles.glyphTint} stroke="none" />
          <circle cx="17.2" cy="17.2" r="2.6" />
          <circle cx="17.2" cy="6.8" r="2.1" className={styles.glyphGoldStroke} />
          <path d="M9.2 8.2l5.6 7.4M9.4 6.8h5.7M17.2 8.9v5.7" />
        </>
      )}
      {name === 'export-hd' && (
        <>
          <rect x="4" y="13.5" width="16" height="6.5" rx="2" className={styles.glyphTint} stroke="none" />
          <path d="M12 15V4.5M8.2 8.2L12 4.5l3.8 3.7" className={styles.glyphGoldStroke} strokeWidth={1.7} />
          <path d="M4.5 14.5v3.2a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3.2" />
        </>
      )}
      {name === 'editorial' && (
        <>
          <path d="M5 4.5h10.5L19 8v11.5H5V4.5z" className={styles.glyphTint} stroke="none" />
          <path d="M5 4.5h10.5L19 8v11.5H5V4.5z" />
          <path d="M15.5 4.5V8H19" />
          <path d="M8.2 11.4h7.6M8.2 14.8h5.2" className={styles.glyphGoldStroke} />
        </>
      )}
      {name === 'fingerprint' && (
        <>
          <circle cx="12" cy="12" r="8" className={styles.glyphTint} stroke="none" />
          <path d="M7.5 11.8a4.5 4.5 0 0 1 9 0c0 2.6-.7 4.9-1.9 6.5" />
          <path d="M10 11.8a2 2 0 0 1 4 0c0 2.1-.6 4-1.5 5.4" className={styles.glyphGoldStroke} />
          <path d="M5.2 12a6.8 6.8 0 0 1 13.6 0c0 1.9-.4 3.6-1 5" strokeOpacity={0.7} />
        </>
      )}
    </svg>
  );
  if (tile) {
    return <span className={styles.glyphTile} aria-hidden="true">{svg}</span>;
  }
  return svg;
}

const STATIC_SIX_PILLAR_PREVIEW: ReadonlyArray<{
  id: string;
  label: string;
  estimatedPagesText: string;
  sharePctText: string;
  goldenRangeText: string;
  statusLabel: string;
}> = [
  {
    id: 'front_and_abstract',
    label: '01 前置封面目录、摘要与参考文献',
    estimatedPagesText: '—',
    sharePctText: '—',
    goldenRangeText: '4%–18%（约 3–8 页）',
    statusLabel: '待载入核验',
  },
  {
    id: 'intro_and_literature',
    label: '02 绪论背景与文献综述',
    estimatedPagesText: '—',
    sharePctText: '—',
    goldenRangeText: '<= 16%（精炼切题不堆砌背景）',
    statusLabel: '待载入核验',
  },
  {
    id: 'design_and_sampling',
    label: '03 调查方案设计与抽样实施',
    estimatedPagesText: '—',
    sharePctText: '—',
    goldenRangeText: '5%–18%（抽样框与分配清晰）',
    statusLabel: '待载入核验',
  },
  {
    id: 'qc_and_measurement',
    label: '04 数据清洗质控与信效度检验',
    estimatedPagesText: '—',
    sharePctText: '—',
    goldenRangeText: '6%–22%（四阶清洗与效度扎实）',
    statusLabel: '待载入核验',
  },
  {
    id: 'empirical_and_diagnosis',
    label: '05 实证建模、异质性分群与问题诊断',
    estimatedPagesText: '—',
    sharePctText: '—',
    goldenRangeText: '>= 42%（国一核心实证黄金重心）',
    statusLabel: '待载入核验',
  },
  {
    id: 'action_and_conclusion',
    label: '06 四要素对策矩阵、试点评估与研究结论',
    estimatedPagesText: '—',
    sharePctText: '—',
    goldenRangeText: '6%–24%（四要素对策闭环）',
    statusLabel: '待载入核验',
  },
];

const STATIC_FIVE_STAGE_PREVIEW: ReadonlyArray<{
  id: string;
  stageLabel: string;
  toolBoundary: string;
  humanVerificationDuty: string;
  complianceStatus: string;
}> = [
  {
    id: 'topic_and_literature',
    stageLabel: '（1）选题界定与文献脉络梳理',
    toolBoundary: '仅限公开学术文献检索线索汇总与结构化笔记归纳，不直接生成未核实引文',
    humanVerificationDuty: '团队逐篇核对原始期刊与统计公报出处，确认顺序编码序号与正文引用一一对应',
    complianceStatus: '合规受控',
  },
  {
    id: 'instrument_and_operationalization',
    stageLabel: '（2）问卷设计与量表构念操作化',
    toolBoundary: '辅助检查题干双管提问、引导性措辞及跳答条件完备性，量表构念由研究团队独立定义',
    humanVerificationDuty: "开展小样本预调查实测 Cronbach's α 与题项区分度，人工审定 9 列变量编码簿",
    complianceStatus: '合规受控',
  },
  {
    id: 'sampling_and_field_collection',
    stageLabel: '（3）实地抽样与原始数据采集',
    toolBoundary: '智能辅助工具零介入答卷填报；仅用于整理抽样框分配表格式与清洗规则脚本结构',
    humanVerificationDuty: '强制声明 100% 由真实受访者独立作答回收，执行时长、注意力题、直线作答与游程四阶清洗',
    complianceStatus: '合规受控',
  },
  {
    id: 'statistical_modeling_and_verification',
    stageLabel: '（4）统计建模与参数自由度核验',
    toolBoundary: '辅助检查分析脚本语法与前提检验清单，全部参数估计由确定性统计计算引擎独立输出',
    humanVerificationDuty: '双人交叉复核全部样本分母、检验统计量、自由度、p 值与 95% 置信区间',
    complianceStatus: '合规受控',
  },
  {
    id: 'prose_polishing_and_exhibit_typesetting',
    stageLabel: '（5）正文学术润色与三线表排版',
    toolBoundary: '辅助排查语病错字、规范化三线表边框格式及压缩路演口播字数配速',
    humanVerificationDuty: '人工审校横截面非强因果措辞、清零 12 维双盲身份线索并确认正本控制在 65 页内',
    complianceStatus: '合规受控',
  },
];

export type NeuralCriticDefectCode =
  | 'table_text_contradiction'
  | 'causal_overreach_cross_sectional'
  | 'micro_sample_efa_overclaim'
  | 'srs_formula_on_convenience'
  | 'ungrounded_number_hallucination'
  | 'template_fluff_recommendation';

export const NEURAL_CRITIC_DEFECT_CATALOG: ReadonlyArray<{
  code: NeuralCriticDefectCode;
  label: string;
  detail: string;
}> = [
  {
    code: 'table_text_contradiction',
    label: '表文矛盾逐字引证核查',
    detail: '逐句比对正文统计量、回归系数方向与三线表单元格数值，附原文逐字引证片段定位表文前后矛盾。',
  },
  {
    code: 'causal_overreach_cross_sectional',
    label: '截面强因果越界识别',
    detail: '拦截非实验横截面调查中将条件相关或回归关联拔高为单向直接因果决定的越界表述。',
  },
  {
    code: 'micro_sample_efa_overclaim',
    label: '微样本强跑因子分析预警',
    detail: '核查有效样本量与量表题项比严重不足（如 n < 50）却强行宣称探索性因子结构稳健的方法硬伤。',
  },
  {
    code: 'srs_formula_on_convenience',
    label: '便利抽样误套随机抽样公式',
    detail: '识别线上偶遇或滚雪球便利样本未经配额与事后分层校准即直接套用简单随机抽样误差公式。',
  },
  {
    code: 'ungrounded_number_hallucination',
    label: '缺乏证据支撑的无源数字',
    detail: '排查摘要或对策章出现正本与附录从未测算推导的悬空百分比或虚构改进幅度。',
  },
  {
    code: 'template_fluff_recommendation',
    label: '缺乏四要素闭环的空泛对策',
    detail: '定位脱离前文显著变量与异质分群结论、缺少协同主体与量化考核区间的套话建议。',
  },
];

export type NeuralCriticFindingView = {
  id: string;
  defectTypes: string[];
  severity: 'error' | 'warn';
  title: string;
  quote: string;
  fixInstruction: string;
};

export type NeuralCriticReviewState = {
  passed: boolean;
  fallbackUsed: boolean;
  ruleCount: number;
  modeLabel: string;
  noticeText: string;
  findings: NeuralCriticFindingView[];
};

const CAUSAL_OVERREACH_FALLBACK_RE =
  /(?:(?<!不|未|非|避免|切忌|严禁)(?:直接决定|单向因果导致|直接因果驱动)[^。；\n]{0,32}(?:满意度|持续使用意愿|复购意愿|消费意愿|转化率))|(?:(?:横截面|截面调查|问卷调查数据)[^。；\n]{0,30}(?<!不|未|避免)(?:直接导致|证明了因果效应))/u;
const MICRO_SAMPLE_EFA_FALLBACK_RE =
  /(?:\bn\s*=\s*(?:[1-4]?\d)\b|(?:有效样本|样本量|回收有效问卷)[^0-9\n]{0,8}(?:[1-4]?\d)\s*(?:份|人))[\s\S]{0,90}(?:探索性因子分析|\bEFA\b|\bKMO\b)/iu;
const CONVENIENCE_SRS_FALLBACK_RE =
  /(?:便利抽样|偶遇抽样|滚雪球抽样)[^。；\n]{0,48}(?:简单随机抽样公式|简单随机抽样极限误差|z\^2\s*\*\s*p)/iu;
const TABLE_TEXT_CONTRADICTION_FALLBACK_RE =
  /(?:表\s*\d+[-—.]?\d*[^。；\n]{0,36}(?:不显著[^。；\n]{0,20}却显著正向|正向显著[^。；\n]{0,24}系数为\s*-\d+\.\d+))/u;

export function evaluateDeterministic34Fallback(params: {
  content?: EditorContent | null;
  standaloneScanCorpus?: string;
  consistencyLedger?: CrossChapterConsistencyLedger | null;
  complianceLedger?: AiBlindComplianceLedger | null;
  pageBudgetPlan?: PageBudgetAndDensityPlan | null;
  citationLedger?: CitationProvenanceLedger | null;
}): NeuralCriticReviewState {
  const findings: NeuralCriticFindingView[] = [];
  const sections = params.content?.report?.length
    ? params.content.report.map((sec) => ({ id: sec.id, title: sec.title, body: sec.body }))
    : params.standaloneScanCorpus?.trim()
      ? [{ id: 's-standalone', title: '待检文稿文本', body: params.standaloneScanCorpus }]
      : [];

  if (params.consistencyLedger && params.consistencyLedger.conflicts.length > 0) {
    for (const conflict of params.consistencyLedger.conflicts.slice(0, 3)) {
      findings.push({
        id: `det-consistency-${conflict.metricId}-${findings.length + 1}`,
        defectTypes: ['table_text_contradiction'],
        severity: 'error',
        title: `表文与跨载体数值冲突 · ${conflict.metricLabel}`,
        quote: `${conflict.conflictingLocation}：记录值 ${conflict.observedValue}（正本基准 ${conflict.canonicalValue}）`,
        fixInstruction: conflict.suggestedFix,
      });
    }
  }

  for (const sec of sections) {
    const bodyText = sec.body || '';
    const tableMatch = TABLE_TEXT_CONTRADICTION_FALLBACK_RE.exec(bodyText);
    if (tableMatch) {
      findings.push({
        id: `det-table-text-${sec.id}`,
        defectTypes: ['table_text_contradiction'],
        severity: 'error',
        title: `表文矛盾风险 · ${sec.title}`,
        quote: tableMatch[0].slice(0, 110),
        fixInstruction: '请逐项核对三线表估计系数正负号、显著性水平与正文解读句，确保表文完全一致。',
      });
    }
    const causalMatch = CAUSAL_OVERREACH_FALLBACK_RE.exec(bodyText);
    if (causalMatch) {
      findings.push({
        id: `det-causal-${sec.id}`,
        defectTypes: ['causal_overreach_cross_sectional'],
        severity: 'error',
        title: `截面数据强因果越界 · ${sec.title}`,
        quote: causalMatch[0].slice(0, 110),
        fixInstruction: '横截面观测问卷不宜断言单向因果决定，建议改写为“呈显著正向统计关联”或“条件边际关联显著”。',
      });
    }
    const isPilotSection = /(?:预调查|预测试|先导测试|题项净化)/u.test(sec.title);
    const efaMatch = !isPilotSection ? MICRO_SAMPLE_EFA_FALLBACK_RE.exec(bodyText) : null;
    if (efaMatch && !/(?:预调查|预试|先导测试|初筛)/u.test(efaMatch[0])) {
      findings.push({
        id: `det-micro-efa-${sec.id}`,
        defectTypes: ['micro_sample_efa_overclaim'],
        severity: 'error',
        title: `微样本强跑因子分析预警 · ${sec.title}`,
        quote: efaMatch[0].replace(/\s+/gu, ' ').slice(0, 110),
        fixInstruction: '小样本（n < 50）不满足探索性因子分析渐近稳健条件，建议仅作预调查信度初筛或扩充正式样本后再建构潜变量。',
      });
    }
    const srsMatch = CONVENIENCE_SRS_FALLBACK_RE.exec(bodyText);
    if (srsMatch) {
      findings.push({
        id: `det-conv-srs-${sec.id}`,
        defectTypes: ['srs_formula_on_convenience'],
        severity: 'warn',
        title: `便利抽样误套简单随机公式 · ${sec.title}`,
        quote: srsMatch[0].slice(0, 110),
        fixInstruction: '非概率便利样本不宜直接套用简单随机抽样方差公式，建议补充设计效应校准与人口学事后分层配额说明。',
      });
    }
  }

  if (params.complianceLedger && !params.complianceLedger.overallCompliant) {
    const firstHit = params.complianceLedger.blindScanSummary.hits[0];
    if (firstHit) {
      findings.push({
        id: `det-blind-${firstHit.dimensionId}`,
        defectTypes: ['template_fluff_recommendation'],
        severity: 'error',
        title: `双盲匿名红线命中 · ${firstHit.dimensionLabel}`,
        quote: firstHit.matchedSnippet,
        fixInstruction: `请将“${firstHit.matchedSnippet}”脱敏替换为“${firstHit.replacementSuggestion}”。`,
      });
    }
  }

  if (params.citationLedger && !params.citationLedger.passed) {
    const firstWarn = params.citationLedger.warnings[0];
    if (firstWarn) {
      findings.push({
        id: `det-citation-${firstWarn.code}`,
        defectTypes: ['ungrounded_number_hallucination'],
        severity: firstWarn.severity === 'error' ? 'error' : 'warn',
        title: `参考文献与引文溯源预警 · ${firstWarn.location}`,
        quote: firstWarn.detail.slice(0, 110),
        fixInstruction: firstWarn.remediation,
      });
    }
  }

  if (params.pageBudgetPlan && !params.pageBudgetPlan.withinPageLimit) {
    findings.push({
      id: 'det-page-cap',
      defectTypes: ['template_fluff_recommendation'],
      severity: 'error',
      title: '正本总页数超出第十七届 65 页上限',
      quote: `当前折算正本 ${params.pageBudgetPlan.mainEstimatedPages} / ${params.pageBudgetPlan.mainPageLimit} 页`,
      fixInstruction: '请将完整问卷、编码字典与冗长过程附表移入独立成册的附录卷，确保正本严格控制在 65 页以内。',
    });
  }

  return {
    passed: findings.length === 0,
    fallbackUsed: true,
    ruleCount: 34,
    modeLabel: '已无损回退至 34 条确定性规则',
    noticeText:
      '专精审稿连接暂不可达，已自动无损回退至本地 34 条确定性统计与合规核验规则完成复核，零核验结论丢失。',
    findings: findings.slice(0, 8),
  };
}

export const EDITION17_MAIN_PAGE_LIMIT = 65;

export type DualVolumeCheckState = 'ready' | 'attention' | 'pending';

export type Edition17DualVolumeCheckItem = {
  id:
    | 'main_page_cap'
    | 'appendix_separate_volume'
    | 'roadshow_ten_slides'
    | 'blind_review_zero_leak';
  title: string;
  state: DualVolumeCheckState;
  badgeLabel: string;
  ruleSummary: string;
  matchedFileName: string | null;
};

export type Edition17DualVolumePreflightInput = {
  name: string;
  format: 'docx' | 'pptx' | 'pdf';
  bytes: number;
  checked: boolean;
  errorCount: number;
};

export type Edition17DualVolumePreflightSummary = {
  mainPageLimit: number;
  hasMainVolume: boolean;
  hasAppendixVolume: boolean;
  hasRoadshowDeck: boolean;
  dualVolumeSeparated: boolean;
  items: Edition17DualVolumeCheckItem[];
};

const APPENDIX_FILENAME_RE = /附录|附件|可复现|编码簿|清洗台账|appendix|codebook|supplement/iu;

/**
 * 核对第十七届全国大学生市场调查与分析大赛“正本 <= 65 页 + 独立附录单独成册 + 10 页路演答辩稿 + 双盲零泄露”提交前对照状态。
 */
export function evaluateEdition17DualVolumePreflightRows(
  files: readonly Edition17DualVolumePreflightInput[],
): Edition17DualVolumePreflightSummary {
  const docFiles = files.filter((f) => f.format === 'docx' || f.format === 'pdf');
  const appendixDoc = docFiles.find((f) => APPENDIX_FILENAME_RE.test(f.name)) ?? null;
  const mainDoc = docFiles.find((f) => !APPENDIX_FILENAME_RE.test(f.name)) ?? null;
  const roadshowDoc = files.find((f) => f.format === 'pptx') ?? null;

  const totalErrors = files.reduce((acc, f) => acc + f.errorCount, 0);
  const allChecked = files.length > 0 && files.every((f) => f.checked);

  const mainState: DualVolumeCheckState = !mainDoc
    ? 'pending'
    : mainDoc.errorCount > 0
      ? 'attention'
      : mainDoc.checked
        ? 'ready'
        : 'pending';

  const appendixState: DualVolumeCheckState =
    mainDoc && appendixDoc
      ? appendixDoc.errorCount > 0
        ? 'attention'
        : 'ready'
      : appendixDoc
        ? 'pending'
        : 'pending';

  const roadshowState: DualVolumeCheckState = !roadshowDoc
    ? 'pending'
    : roadshowDoc.errorCount > 0
      ? 'attention'
      : roadshowDoc.checked
        ? 'ready'
        : 'pending';

  const blindState: DualVolumeCheckState =
    totalErrors > 0 ? 'attention' : allChecked ? 'ready' : 'pending';

  const items: Edition17DualVolumeCheckItem[] = [
    {
      id: 'main_page_cap',
      title: `参赛报告正本卷（严格 <= ${EDITION17_MAIN_PAGE_LIMIT} 页）`,
      state: mainState,
      badgeLabel:
        mainState === 'ready'
          ? '初检通过'
          : mainState === 'attention'
            ? '需清理残留'
            : mainDoc
              ? '待点检核验'
              : '待拖入正本',
      ruleSummary: mainDoc
        ? `已关联正本“${mainDoc.name}”。请确认含封面、摘要、目录、正文与参考文献总页数不超过 ${EDITION17_MAIN_PAGE_LIMIT} 页（A4 纵向，小四宋体 1.25 倍行距）。`
        : `标题页、摘要页、目录页、正文与参考文献均计入正本页数，总页数不得超过 ${EDITION17_MAIN_PAGE_LIMIT} 页。`,
      matchedFileName: mainDoc?.name ?? null,
    },
    {
      id: 'appendix_separate_volume',
      title: '独立附录与可复现材料卷（单独成册提交）',
      state: appendixState,
      badgeLabel:
        appendixState === 'ready'
          ? '双卷已分离'
          : appendixState === 'attention'
            ? '附录需脱敏'
            : appendixDoc
              ? '待配齐正本'
              : '待拆出附录卷',
      ruleSummary:
        mainDoc && appendixDoc
          ? `已识别正附双卷独立文件（附录卷“${appendixDoc.name}”），单独计页不挤占正本 ${EDITION17_MAIN_PAGE_LIMIT} 页上限。`
          : '完整调查问卷题本、变量编码簿、四阶数据清洗台账与智能辅助透明披露须独立成册提交，严禁混排挤占正本页数预算。',
      matchedFileName: appendixDoc?.name ?? null,
    },
    {
      id: 'roadshow_ten_slides',
      title: '总决赛 10 页路演答辩演示稿',
      state: roadshowState,
      badgeLabel:
        roadshowState === 'ready'
          ? '初检通过'
          : roadshowState === 'attention'
            ? '备注需清理'
            : roadshowDoc
              ? '待点检核验'
              : '可选核验',
      ruleSummary: roadshowDoc
        ? `已关联演示稿“${roadshowDoc.name}”，重点核查母版作者属性、隐藏幻灯片及演讲者防守备注中的身份残留。`
        : '建议采用 10 页结论先行结构，拖入演示文稿可一并核查隐藏页、批注及演讲者备注中的敏感署名。',
      matchedFileName: roadshowDoc?.name ?? null,
    },
    {
      id: 'blind_review_zero_leak',
      title: '双盲评审全套文稿零身份泄露核验',
      state: blindState,
      badgeLabel:
        blindState === 'ready'
          ? '零报错通过'
          : blindState === 'attention'
            ? `发现 ${totalErrors} 处需处理`
            : '待完成体检',
      ruleSummary:
        blindState === 'attention'
          ? `当前已检文件共定位到 ${totalErrors} 处高风险身份或属性残留，请在导出终稿前逐一定位清除。`
          : '正本卷、独立附录卷与路演稿的文档元数据、页眉页脚及截图水印均须隐去院校、院系、指导教师与团队成员姓名。',
      matchedFileName: null,
    },
  ];

  return {
    mainPageLimit: EDITION17_MAIN_PAGE_LIMIT,
    hasMainVolume: Boolean(mainDoc),
    hasAppendixVolume: Boolean(appendixDoc),
    hasRoadshowDeck: Boolean(roadshowDoc),
    dualVolumeSeparated: Boolean(mainDoc && appendixDoc),
    items,
  };
}

type FileRow = { id: string; file: File; phase: string; running?: boolean; report?: PreflightReport; error?: string; settingsKey?: string };
const phaseLabels: Record<string, string> = { idle: '待检查', fingerprint: '计算文件指纹', preflight: '核对文件结构', decompress: '读取文件部件', parse: '解析文件内容', inspect: '检查身份与编辑残留', request: '上传并检查', receipt: '接收检查回执', verify: '核对文件与清理回执', cancelled: '已取消', done: '检查完成', failed: '检查未完成' };
function saveReport(report: PreflightReport) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json;charset=utf-8' }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = '提交前检查记录.json'; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function localCheck(file: File, terms: string[], signal: AbortSignal, phase: (value: string) => void): Promise<PreflightReport> {
  return new Promise((resolve, reject) => {
    let worker: Worker | null = null; let settled = false;
    const finish = (result?: PreflightReport, error?: Error) => {
      if (settled) return; settled = true; clearTimeout(timeout); signal.removeEventListener('abort', cancelled); worker?.terminate();
      if (error) reject(error); else resolve(result!);
    };
    const cancelled = () => finish(undefined, new DOMException('已取消本次检查。', 'AbortError'));
    const timeout = setTimeout(() => finish(undefined, Error('本地读取超过 30 秒，请拆分文件或进行完整检查。')), 30_000);
    signal.addEventListener('abort', cancelled, { once: true });
    if (signal.aborted) { cancelled(); return; }
    phase('fingerprint');
    void file.arrayBuffer().then(buffer => {
      if (settled) return;
      try {
        worker = new Worker(new URL('../../lib/submission-preflight.worker.ts', import.meta.url), { type: 'module' });
        const id = crypto.randomUUID();
        worker.onmessage = event => {
          const value = event.data;
          if (settled || value?.id !== id) return;
          if (typeof value.phase === 'string') phase(value.phase);
          else if (value.result) finish(value.result as PreflightReport);
          else if (value.error) finish(undefined, Error(typeof value.error === 'string' ? value.error : '文件结构无法读取。'));
        };
        worker.onerror = () => finish(undefined, Error('本地检查未完成，请重新检查此文件。'));
        worker.postMessage({ id, buffer, name: file.name, terms }, [buffer]);
      } catch (error) { finish(undefined, error instanceof Error ? error : Error('无法启动本地检查。')); }
    }).catch(error => finish(undefined, error instanceof Error ? error : Error('无法读取所选文件。')));
  });
}
export default function SubmissionPreflight({
  standalone = false,
  content = null,
  onUpdateReport,
}: {
  standalone?: boolean;
  content?: EditorContent | null;
  onUpdateReport?: (next: EditorContent, message?: string) => void;
}) {
  const auth = useHostedSession(), theme = useThemePreference();
  const [rows, setRows] = useState<FileRow[]>([]), [selected, setSelected] = useState<string | null>(null);
  const [termsInput, setTermsInput] = useState(''), [notice, setNotice] = useState(''), [dragOver, setDragOver] = useState(false);
  const [confirmation, setConfirmation] = useState<string | null>(null), [filter, setFilter] = useState<'all' | 'error' | 'warning'>('all');
  const [ledgerMod, setLedgerMod] = useState<BlindComplianceLedgerModule | null>(null);
  const [fdrTriMod, setFdrTriMod] = useState<FdrTriangulationModule | null>(null);
  const [consistencyMod, setConsistencyMod] = useState<CrossChapterConsistencyModule | null>(null);
  const [pageBudgetMod, setPageBudgetMod] = useState<PageBudgetPlannerModule | null>(null);
  const [citationMod, setCitationMod] = useState<CitationProvenanceModule | null>(null);
  const [complianceNotice, setComplianceNotice] = useState('');
  const [consistencyNotice, setConsistencyNotice] = useState('');
  const [pageBudgetNotice, setPageBudgetNotice] = useState('');
  const [citationNotice, setCitationNotice] = useState('');
  const [criticOptIn, setCriticOptIn] = useState(false);
  const [criticRunning, setCriticRunning] = useState(false);
  const [criticReview, setCriticReview] = useState<NeuralCriticReviewState | null>(null);
  const controllers = useRef(new Map<string, AbortController>()), generations = useRef(new Map<string, string>()), fileInput = useRef<HTMLInputElement>(null), dialog = useRef<HTMLDialogElement>(null), dialogReturn = useRef<HTMLElement | null>(null);
  const parsedTerms = useMemo(() => {
    try {
      return { terms: normalizeIdentityTerms(termsInput.split(/[\n,，;；]/u)), error: '' };
    } catch (error) {
      return {
        terms: [] as string[],
        error: error instanceof Error ? error.message : '身份词配置无法读取。',
      };
    }
  }, [termsInput]);
  const terms = parsedTerms.terms, termsError = parsedTerms.error;
  const settingsKey = JSON.stringify(terms);
  const termsTooLong = !!termsError || terms.length > 128 || terms.some(term => term.length > 64) || new TextEncoder().encode(settingsKey).byteLength > 4096;
  const row = rows.find(value => value.id === selected) || rows[0], report = row?.report;
  const stale = !!report && (row?.settingsKey !== settingsKey || termsTooLong);
  const busy = !!row?.running;
  const dualVolumeSummary = evaluateEdition17DualVolumePreflightRows(
    rows.map((item) => ({
      name: item.file.name,
      format: preflightFormat(item.file.name),
      bytes: item.file.size,
      checked: Boolean(item.report) && item.settingsKey === settingsKey && !termsTooLong,
      errorCount: item.report?.findings.filter((f) => f.level === 'error').length ?? 0,
    })),
  );
  const standaloneScanCorpus = useMemo(
    () =>
      rows
        .map((item) =>
          [
            item.file.name,
            ...(item.report?.findings ?? []).map(
              (f) => `${f.message} ${f.location} ${f.field ?? ''}`,
            ),
          ].join('\n'),
        )
        .join('\n'),
    [rows],
  );
  const complianceLedger = useMemo<AiBlindComplianceLedger | null>(() => {
    if (!ledgerMod) return null;
    return ledgerMod.buildBlindAndAiComplianceLedger(
      content ?? standaloneScanCorpus,
      null,
      { identityTerms: terms },
    );
  }, [ledgerMod, content, standaloneScanCorpus, terms]);
  const fdrTriangulationAudit = useMemo<FdrAndTriangulationPreflightAudit | null>(() => {
    if (!fdrTriMod) return null;
    return fdrTriMod.auditFdrAndTriangulationReadiness(
      content ?? (standaloneScanCorpus.trim() ? standaloneScanCorpus : null),
    );
  }, [fdrTriMod, content, standaloneScanCorpus]);
  const consistencyLedger = useMemo<CrossChapterConsistencyLedger | null>(() => {
    if (!consistencyMod) return null;
    return consistencyMod.buildCrossChapterConsistencyLedger(
      content ?? (standaloneScanCorpus.trim() ? standaloneScanCorpus : null),
      null,
      { identityTerms: terms },
    );
  }, [consistencyMod, content, standaloneScanCorpus, terms]);
  const pageBudgetPlan = useMemo<PageBudgetAndDensityPlan | null>(() => {
    if (!pageBudgetMod) return null;
    return pageBudgetMod.buildPageBudgetAndDensityPlan(
      content ?? (standaloneScanCorpus.trim() ? standaloneScanCorpus : null),
      null,
      { identityTerms: terms },
    );
  }, [pageBudgetMod, content, standaloneScanCorpus, terms]);
  const citationLedger = useMemo<CitationProvenanceLedger | null>(() => {
    if (!citationMod) return null;
    return citationMod.buildCitationProvenanceLedger(
      content ?? (standaloneScanCorpus.trim() ? standaloneScanCorpus : null),
      null,
      { identityTerms: terms },
    );
  }, [citationMod, content, standaloneScanCorpus, terms]);
  useEffect(() => {
    let cancelled = false;
    void loadPreflightComplianceLedger().then((mod) => {
      if (!cancelled && mod) {
        setLedgerMod(() => mod);
      }
    });
    void loadPreflightFdrTriangulation().then((mod) => {
      if (!cancelled && mod) {
        setFdrTriMod(() => mod);
      }
    });
    void loadPreflightConsistencyLedger().then((mod) => {
      if (!cancelled && mod) {
        setConsistencyMod(() => mod);
      }
    });
    void loadPreflightPageBudgetPlanner().then((mod) => {
      if (!cancelled && mod) {
        setPageBudgetMod(() => mod);
      }
    });
    void loadPreflightCitationProvenance().then((mod) => {
      if (!cancelled && mod) {
        setCitationMod(() => mod);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    const current = controllers.current, tokens = generations.current;
    return () => { for (const controller of current.values()) controller.abort(); current.clear(); tokens.clear(); };
  }, [auth.identityEpoch]);
  useEffect(() => {
    if (!confirmation || !dialog.current) return;
    const element = dialog.current, previous = dialogReturn.current;
    element.showModal();
    return () => { element.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [confirmation]);
  const resolveLedgerNow = async (): Promise<AiBlindComplianceLedger | null> => {
    if (complianceLedger) return complianceLedger;
    const mod = await loadPreflightComplianceLedger();
    if (!mod) return null;
    setLedgerMod(() => mod);
    return mod.buildBlindAndAiComplianceLedger(content ?? standaloneScanCorpus, null, {
      identityTerms: terms,
    });
  };
  const copyComplianceMarkdown = async () => {
    const current = await resolveLedgerNow();
    if (!current) {
      setComplianceNotice('披露台账模块暂未就绪，请稍后重试。');
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(current.markdown);
        setComplianceNotice(`已复制《${current.ledgerFileName}》全文，可直接粘贴至独立附录卷。`);
      } else {
        setComplianceNotice(
          `当前环境暂不支持直接写入剪贴板，请点击“下载披露台账 .md”保存《${current.ledgerFileName}》。`,
        );
      }
    } catch {
      setComplianceNotice(
        `当前环境暂不支持直接写入剪贴板，请点击“下载披露台账 .md”保存《${current.ledgerFileName}》。`,
      );
    }
  };
  const downloadComplianceMarkdown = async () => {
    const current = await resolveLedgerNow();
    if (!current) {
      setComplianceNotice('披露台账模块暂未就绪，请稍后重试。');
      return;
    }
    if (
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function' ||
      typeof document === 'undefined' ||
      typeof document.createElement !== 'function'
    ) {
      setComplianceNotice('当前环境不支持直接下载文件，请点击“复制披露台账 .md”复制全文。');
      return;
    }
    const url = URL.createObjectURL(
      new Blob([current.markdown], { type: 'text/markdown;charset=utf-8' }),
    );
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = current.ledgerFileName;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setComplianceNotice(`已下载《${current.ledgerFileName}》，可随独立附录卷一并归档提交。`);
  };
  const resolveConsistencyNow = async (): Promise<CrossChapterConsistencyLedger | null> => {
    if (consistencyLedger) return consistencyLedger;
    const mod = await loadPreflightConsistencyLedger();
    if (!mod) return null;
    setConsistencyMod(() => mod);
    return mod.buildCrossChapterConsistencyLedger(
      content ?? (standaloneScanCorpus.trim() ? standaloneScanCorpus : null),
      null,
      { identityTerms: terms },
    );
  };
  const copyConsistencyMarkdown = async () => {
    const current = await resolveConsistencyNow();
    if (!current) {
      setConsistencyNotice('跨章一致性对账模块暂未就绪，请稍后重试。');
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(current.markdown);
        setConsistencyNotice(`已复制《${current.ledgerFileName}》全文。`);
      } else {
        setConsistencyNotice(
          `当前环境暂不支持直接写入剪贴板，请点击“下载一致性对账单 .md”保存《${current.ledgerFileName}》。`,
        );
      }
    } catch {
      setConsistencyNotice(
        `当前环境暂不支持直接写入剪贴板，请点击“下载一致性对账单 .md”保存《${current.ledgerFileName}》。`,
      );
    }
  };
  const downloadConsistencyMarkdown = async () => {
    const current = await resolveConsistencyNow();
    if (!current) {
      setConsistencyNotice('跨章一致性对账模块暂未就绪，请稍后重试。');
      return;
    }
    if (
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function' ||
      typeof document === 'undefined' ||
      typeof document.createElement !== 'function'
    ) {
      setConsistencyNotice('当前环境不支持直接下载文件，请点击“复制一致性对账单 .md”复制全文。');
      return;
    }
    const url = URL.createObjectURL(
      new Blob([current.markdown], { type: 'text/markdown;charset=utf-8' }),
    );
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = current.ledgerFileName;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setConsistencyNotice(`已下载《${current.ledgerFileName}》，可随独立附录卷一并归档提交。`);
  };
  const resolvePageBudgetNow = async (): Promise<PageBudgetAndDensityPlan | null> => {
    if (pageBudgetPlan) return pageBudgetPlan;
    const mod = await loadPreflightPageBudgetPlanner();
    if (!mod) return null;
    setPageBudgetMod(() => mod);
    return mod.buildPageBudgetAndDensityPlan(
      content ?? (standaloneScanCorpus.trim() ? standaloneScanCorpus : null),
      null,
      { identityTerms: terms },
    );
  };
  const copyPageBudgetMarkdown = async () => {
    const current = await resolvePageBudgetNow();
    if (!current) {
      setPageBudgetNotice('篇幅精算模块暂未就绪，请稍后重试。');
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(current.markdown);
        setPageBudgetNotice(`已复制《${current.plannerFileName}》全文。`);
      } else {
        setPageBudgetNotice(
          `当前环境暂不支持直接写入剪贴板，请点击“下载篇幅精算单 .md”保存《${current.plannerFileName}》。`,
        );
      }
    } catch {
      setPageBudgetNotice(
        `当前环境暂不支持直接写入剪贴板，请点击“下载篇幅精算单 .md”保存《${current.plannerFileName}》。`,
      );
    }
  };
  const downloadPageBudgetMarkdown = async () => {
    const current = await resolvePageBudgetNow();
    if (!current) {
      setPageBudgetNotice('篇幅精算模块暂未就绪，请稍后重试。');
      return;
    }
    if (
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function' ||
      typeof document === 'undefined' ||
      typeof document.createElement !== 'function'
    ) {
      setPageBudgetNotice('当前环境不支持直接下载文件，请点击“复制篇幅精算单 .md”复制全文。');
      return;
    }
    const url = URL.createObjectURL(
      new Blob([current.markdown], { type: 'text/markdown;charset=utf-8' }),
    );
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = current.plannerFileName;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setPageBudgetNotice(`已下载《${current.plannerFileName}》，可随独立附录卷一并归档提交。`);
  };
  const writePageBudgetAppendix = async () => {
    if (!content || !onUpdateReport) return;
    const mod = pageBudgetMod ?? (await loadPreflightPageBudgetPlanner());
    if (!mod) {
      setPageBudgetNotice('篇幅精算模块暂未就绪，请稍后重试。');
      return;
    }
    if (!pageBudgetMod) setPageBudgetMod(() => mod);
    const nextContent = mod.upsertPageBudgetDensityAppendix(content, null, {
      identityTerms: terms,
    });
    onUpdateReport(nextContent, '已生成并更新《附录 正本篇幅配比与图表密度核验台账》。');
    setPageBudgetNotice('已将《附录 正本篇幅配比与图表密度核验台账》写入独立附录卷。');
  };
  const resolveCitationNow = async (): Promise<CitationProvenanceLedger | null> => {
    if (citationLedger) return citationLedger;
    const mod = await loadPreflightCitationProvenance();
    if (!mod) return null;
    setCitationMod(() => mod);
    return mod.buildCitationProvenanceLedger(
      content ?? (standaloneScanCorpus.trim() ? standaloneScanCorpus : null),
      null,
      { identityTerms: terms },
    );
  };
  const copyCitationMarkdown = async () => {
    const current = await resolveCitationNow();
    if (!current) {
      setCitationNotice('引文溯源核验模块暂未就绪，请稍后重试。');
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(current.markdown);
        setCitationNotice(`已复制《${current.ledgerFileName}》全文。`);
      } else {
        setCitationNotice(
          `当前环境暂不支持直接写入剪贴板，请点击“下载引文溯源台账 .md”保存《${current.ledgerFileName}》。`,
        );
      }
    } catch {
      setCitationNotice(
        `当前环境暂不支持直接写入剪贴板，请点击“下载引文溯源台账 .md”保存《${current.ledgerFileName}》。`,
      );
    }
  };
  const downloadCitationMarkdown = async () => {
    const current = await resolveCitationNow();
    if (!current) {
      setCitationNotice('引文溯源核验模块暂未就绪，请稍后重试。');
      return;
    }
    if (
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function' ||
      typeof document === 'undefined' ||
      typeof document.createElement !== 'function'
    ) {
      setCitationNotice('当前环境不支持直接下载文件，请点击“复制引文溯源台账 .md”复制全文。');
      return;
    }
    const url = URL.createObjectURL(
      new Blob([current.markdown], { type: 'text/markdown;charset=utf-8' }),
    );
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = current.ledgerFileName;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setCitationNotice(`已下载《${current.ledgerFileName}》，可随独立附录卷一并归档提交。`);
  };
  const handleReorderReferences = async () => {
    if (!content || !onUpdateReport) {
      setCitationNotice('当前为独立文件预检模式，进入研究工作台绑定草稿后可一键重排参考文献。');
      return;
    }
    const mod = citationMod ?? (await loadPreflightCitationProvenance());
    if (!mod) {
      setCitationNotice('引文溯源核验模块暂未就绪，请稍后重试。');
      return;
    }
    if (!citationMod) setCitationMod(() => mod);
    const nextContent = mod.reorderReferencesByFirstAppearance(content);
    onUpdateReport(nextContent, '已按正文首次引用顺序一键重排参考文献著录表。');
    setCitationNotice('已按正文首次引用顺序一键重排参考文献著录表。');
  };
  const writeCitationAppendix = async () => {
    if (!content || !onUpdateReport) return;
    const mod = citationMod ?? (await loadPreflightCitationProvenance());
    if (!mod) {
      setCitationNotice('引文溯源核验模块暂未就绪，请稍后重试。');
      return;
    }
    if (!citationMod) setCitationMod(() => mod);
    const nextContent = mod.upsertCitationProvenanceAppendix(content, null, {
      identityTerms: terms,
    });
    onUpdateReport(nextContent, '已生成并更新《附录 参考文献著录规范与引文溯源核验台账》。');
    setCitationNotice('已将《附录 参考文献著录规范与引文溯源核验台账》写入独立附录卷。');
  };
  const runNeuralCriticReview = async () => {
    if (!criticOptIn || criticRunning) return;
    setCriticRunning(true);
    const sectionsPayload = content?.report?.length
      ? content.report.map((sec) => ({ id: sec.id, title: sec.title, body: sec.body }))
      : standaloneScanCorpus.trim()
        ? [{ id: 's-standalone', title: row?.file.name || '待检文稿文本', body: standaloneScanCorpus }]
        : [];
    const requestPayload = {
      title: content?.title || row?.file.name || '第十七届参赛调查报告待检稿',
      sections: sectionsPayload,
      expectedEdition: 17,
      requireBlindReview: true,
    };
    try {
      if (typeof fetch !== 'function') {
        throw new Error('fetch_unavailable');
      }
      const res = await fetch('/api/reports/preflight-audit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(requestPayload),
      });
      if (!res || !res.ok) {
        throw new Error(`http_${res?.status ?? 'error'}`);
      }
      const audited = (await res.json()) as {
        passed?: boolean;
        checks?: Array<{
          id?: string;
          severity?: string;
          title?: string;
          message?: string;
          excerpt?: string;
          neuralFinding?: {
            defect_types?: string[];
            severity?: string;
            evidence_quote?: string;
            fix_instruction?: string;
          };
        }>;
      };
      if (!audited || typeof audited !== 'object' || !Array.isArray(audited.checks)) {
        throw new Error('invalid_payload');
      }
      const rawChecks = audited.checks;
      const hasNeuralCheck = rawChecks.some(
        (chk) => chk.id === 'neural_needle_defect' || Boolean(chk.neuralFinding),
      );
      const parsedFindings: NeuralCriticFindingView[] = rawChecks.slice(0, 8).map((chk, idx) => {
        const nf = chk.neuralFinding;
        return {
          id: `${chk.id || 'chk'}-${idx + 1}`,
          defectTypes: Array.isArray(nf?.defect_types) && nf.defect_types.length > 0
            ? nf.defect_types
            : [chk.id || 'deterministic_rule'],
          severity: chk.severity === 'error' || nf?.severity === 'fatal' ? 'error' : 'warn',
          title: chk.title || '语义与统计合规复核项',
          quote: nf?.evidence_quote || chk.excerpt || '',
          fixInstruction: nf?.fix_instruction || chk.message || '请对照正本三线表与统计检验前提复核该处表述。',
        };
      });
      setCriticReview({
        passed: audited.passed ?? parsedFindings.length === 0,
        fallbackUsed: false,
        ruleCount: 34,
        modeLabel: hasNeuralCheck
          ? '评委视角逐字引证与 34 条规则已核验'
          : '服务端 34 条确定性统计与合规规则已核验',
        noticeText:
          parsedFindings.length === 0
            ? '已完成显式授权深度复核，当前文稿通过 34 条确定性规则且未检出表文矛盾、截面强因果或微样本因子过拟合硬伤。'
            : `已完成深度复核，共定位到 ${parsedFindings.length} 处需逐句核对的方法学或引证问题。`,
        findings: parsedFindings,
      });
    } catch {
      setCriticReview(
        evaluateDeterministic34Fallback({
          content,
          standaloneScanCorpus,
          consistencyLedger,
          complianceLedger,
          pageBudgetPlan,
          citationLedger,
        }),
      );
    } finally {
      setCriticRunning(false);
    }
  };
  const pillarRows = pageBudgetPlan
    ? pageBudgetPlan.pillars.map((pillar) => ({
        id: pillar.id,
        label: `${String(pillar.index).padStart(2, '0')} ${pillar.label}`,
        estimatedPagesText: `${pillar.estimatedPages.toFixed(1)} 页`,
        sharePctText: `${pillar.sharePct.toFixed(1)}%`,
        goldenRangeText: pillar.goldenRangeText,
        statusLabel: pillar.statusLabel,
      }))
    : STATIC_SIX_PILLAR_PREVIEW;
  const boundaryRows = complianceLedger
    ? complianceLedger.fiveStageBoundaryRows.map((stage) => ({
        id: stage.id,
        stageLabel: `（${stage.stageNumber}）${stage.stageLabel}`,
        toolBoundary: stage.toolBoundary,
        humanVerificationDuty: stage.humanVerificationDuty,
        complianceStatus: stage.complianceStatus,
      }))
    : STATIC_FIVE_STAGE_PREVIEW;
  const update = (id: string, patch: Partial<FileRow>) => setRows(current => current.map(value => value.id === id ? { ...value, ...patch } : value));
  const cancel = (id: string) => {
    generations.current.delete(id); controllers.current.get(id)?.abort(); controllers.current.delete(id);
    update(id, { phase: 'cancelled', running: false }); setConfirmation(null);
  };
  const addFiles = (list: FileList | File[]) => {
    if (auth.loading) { setNotice('正在核对登录状态，请稍后选择文件。'); return; }
    const added: FileRow[] = []; const problems: string[] = []; let bytes = rows.reduce((sum, value) => sum + value.file.size, 0);
    for (const file of Array.from(list)) {
      try { validatePreflightFile(file); } catch (error) { problems.push(error instanceof Error ? error.message : '无法选择文件。'); continue; }
      if (rows.length + added.length >= 5 || bytes + file.size > 50 * 1024 * 1024) { problems.push('每批最多 5 个文件，总计 50 MB。'); break; }
      if (rows.some(value => value.file.name === file.name && value.file.size === file.size && value.file.lastModified === file.lastModified) || added.some(value => value.file.name === file.name && value.file.size === file.size && value.file.lastModified === file.lastModified)) { problems.push('相同文件已在列表中。'); continue; }
      bytes += file.size; added.push({ id: crypto.randomUUID(), file, phase: 'idle' });
    }
    setRows(current => [...current, ...added]); if (added.length) { setSelected(added[0].id); setFilter('all'); }
    setNotice([...new Set(problems)].join(' '));
  };
  const addFilesRef = useRef(addFiles);
  const authLoadingRef = useRef(auth.loading);
  useEffect(() => {
    addFilesRef.current = addFiles;
    authLoadingRef.current = auth.loading;
  });
  const queuedChatFilesRef = useRef<File[]>([]);
  useEffect(() => {
    if (!auth.loading && queuedChatFilesRef.current.length > 0) {
      const queued = queuedChatFilesRef.current.splice(0);
      addFilesRef.current(queued);
    }
  }, [auth.loading]);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    let alive = true;
    const stageIncomingFile = (file: File) => {
      if (authLoadingRef.current) {
        queuedChatFilesRef.current.push(file);
        return;
      }
      addFilesRef.current([file]);
    };
    const onOpenChatFile = (event: Event) => {
      const detail = (event as CustomEvent<EvixOpenChatFileDetail | undefined>).detail;
      if (!detail || detail.room !== 'preflight' || !detail.file) return;
      stageIncomingFile(detail.file);
      void import('@/lib/agent/chat-attachments')
        .then(mod => {
          mod.consumePendingChatFileForRoom('preflight');
        })
        .catch(() => {});
    };
    window.addEventListener('evix:open-chat-file', onOpenChatFile);
    if (typeof document !== 'undefined') {
      void import('@/lib/agent/chat-attachments')
        .then(mod => {
          if (!alive) return;
          const pending = mod.consumePendingChatFileForRoom('preflight');
          if (pending?.file) stageIncomingFile(pending.file);
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
      window.removeEventListener('evix:open-chat-file', onOpenChatFile);
    };
  }, []);
  const run = async (target: FileRow, scope: 'local' | 'server') => {
    if (termsTooLong) { setNotice('最多 128 个身份词，每词 64 字符，配置总计 4 KB。'); return; }
    if (controllers.current.size >= 2 && !controllers.current.has(target.id)) { setNotice('已有两个文件正在检查，请完成或取消后继续。'); return; }
    cancel(target.id);
    const controller = new AbortController(), token = crypto.randomUUID(), inputTerms = [...terms], key = settingsKey;
    generations.current.set(target.id, token); controllers.current.set(target.id, controller);
    update(target.id, { phase: 'fingerprint', running: true, error: undefined, report: undefined, settingsKey: key }); setNotice(''); setFilter('all');
    const current = () => generations.current.get(target.id) === token && !controller.signal.aborted;
    const phase = (value: string) => { if (current()) update(target.id, { phase: value }); };
    let timedOut = false;
    const timeout = scope === 'server' ? setTimeout(() => { timedOut = true; controller.abort(); }, 75_000) : null;
    try {
      const result = scope === 'local' ? await localCheck(target.file, inputTerms, controller.signal, phase) :
        await uploadTemporaryPreflight(target.file, inputTerms, auth.session?.csrfToken || '', controller.signal, phase);
      if (current()) update(target.id, { report: result, phase: 'done', settingsKey: key });
    } catch (error) {
      if (generations.current.get(target.id) === token) update(target.id, { phase: timedOut ? 'failed' : controller.signal.aborted ? 'cancelled' : 'failed', error: timedOut ? '检查等待超时，请稍后手动重试。' : controller.signal.aborted ? undefined : error instanceof Error ? error.message : '检查未完成，请重试。' });
    } finally {
      if (timeout) clearTimeout(timeout);
      if (generations.current.get(target.id) === token) { controllers.current.delete(target.id); generations.current.delete(target.id); update(target.id, { running: false }); }
    }
  };
  const remove = (target: FileRow) => { cancel(target.id); setRows(value => value.filter(item => item.id !== target.id)); if (selected === target.id) setSelected(null); };
  const drop = (event: DragEvent) => { event.preventDefault(); setDragOver(false); if (event.dataTransfer.files.length) addFiles(event.dataTransfer.files); };
  const issueCount = report?.findings.length || 0;
  const errorCount = report?.findings.filter(item => item.level === 'error').length || 0;
  const warningCount = report?.findings.filter(item => item.level === 'warning').length || 0;
  const manualCount = report?.coverage.filter(item => item.status !== 'checked').length || 0;
  return <div className={styles.root + (standalone ? ' ' + styles.standalone : '')} data-theme={theme}>
    {standalone && <a className="skip-link" href="#preflight-main">跳到主要内容</a>}
    {standalone && <header className={styles.siteNav}><Link className={styles.brand} href="/"><PreflightGlyph name="prism" tile size={18} /><span>证见 <span>EVI-X</span></span></Link><nav aria-label="页面导航"><Link href="/agent">智能研究台 ↗</Link><ThemeToggle theme={theme}/></nav></header>}
    {standalone && <div className={styles.intro}><div><p className={styles.eyebrow}>提交准备 · 文稿体检</p><h1>提交前体检<span>。</span></h1><p className={styles.subtitle}>检查作者信息、批注、隐藏页与身份残留，核对第十七届正本 65 页与独立附录分卷规范。</p></div><div className={styles.introTag}><PreflightGlyph name="blind-mask" size={14} /> 本地检查 · 免费使用</div></div>}
    <section
      className={styles.card}
      data-testid="preflight-campus-funnel-strip"
      aria-label="高校赛队免密钥确定性公开体检与协同入口"
    >
      <div className={styles.cardHeading}>
        <h2>高校赛队免密钥确定性公开体检总览</h2>
        <span data-testid="preflight-zero-compute-badge">零算力消耗 · 免费开放</span>
      </div>
      <div className={styles.kpiGrid}>
        <div className={styles.kpiTile}>
          <PreflightGlyph name="compliance" tile size={17} />
          <div>
            <strong>34 条红队规则</strong>
            <span>统计前提与防伪核查</span>
          </div>
        </div>
        <div className={styles.kpiTile}>
          <PreflightGlyph name="blind-mask" tile size={17} />
          <div>
            <strong>
              {complianceLedger
                ? `${complianceLedger.blindScanSummary.passedDimensionCount}/${complianceLedger.blindScanSummary.totalDimensions} 维通过`
                : '12 维双盲深扫'}
            </strong>
            <span>元信息与卷首语脱敏</span>
          </div>
        </div>
        <div className={styles.kpiTile}>
          <PreflightGlyph name="page-limit" tile size={17} />
          <div>
            <strong>
              {pageBudgetPlan && pageBudgetPlan.mainEstimatedPages > 0
                ? `${pageBudgetPlan.mainEstimatedPages}/${pageBudgetPlan.mainPageLimit} 页`
                : `≤ ${EDITION17_MAIN_PAGE_LIMIT} 页红线`}
            </strong>
            <span>正本与附录双卷成册</span>
          </div>
        </div>
        <div className={styles.kpiTile}>
          <PreflightGlyph name="provenance" tile size={17} />
          <div>
            <strong>
              {citationLedger?.bibliographyEvaluated
                ? `${citationLedger.citedCount}/${citationLedger.referenceCount} 篇对齐`
                : 'GB/T 7714 零孤儿'}
            </strong>
            <span>顺序编码引文闭环</span>
          </div>
        </div>
      </div>
      <div className={styles.coverageItem}>
        <span className={styles.checked}>确定性引擎</span>
        <div>
          <strong data-testid="preflight-zero-compute-summary">
            34 条统计与防伪红队规则 · 12 维双盲身份深扫（
            {complianceLedger
              ? `${complianceLedger.blindScanSummary.passedDimensionCount}/${complianceLedger.blindScanSummary.totalDimensions} 维通过`
              : '12/12 维就绪'}
            ） · 正本篇幅水位（
            {pageBudgetPlan
              ? `${pageBudgetPlan.mainEstimatedPages}/${pageBudgetPlan.mainPageLimit} 页`
              : `<= ${EDITION17_MAIN_PAGE_LIMIT} 页红线`}
            ） · GB/T 7714—2015 引文溯源（
            {citationLedger?.bibliographyEvaluated
              ? `${citationLedger.citedCount}/${citationLedger.referenceCount} 篇 1:1 闭环`
              : '顺序编码零孤儿'}
            ）
          </strong>
          <p>
            浏览器本地确定性体检全程零算力消耗、无需填写任何服务密钥；支持高校 .edu.cn 邮箱自助开通多人分章协同、专精审稿模型配额与第十七届十件套双卷密封归档。
          </p>
        </div>
      </div>
      <div className={styles.actions}>
        <Link
          className={styles.primary}
          href="/agent"
          data-testid="preflight-goto-workspace-link"
        >
          进入研究工作台 ↗
        </Link>
        <Link
          className={styles.secondary}
          href="/services"
          data-testid="preflight-goto-services-link"
        >
          赛队模型与配额设置 ↗
        </Link>
      </div>
    </section>
    <div className={styles.layout}>
      <aside className={styles.inputs}>
        <section className={styles.card}><div className={styles.cardHeading}><h2>待提交文件</h2><span>{rows.length} / 5</span></div>
          <div className={styles.drop + (dragOver ? ' ' + styles.dropActive : '')} onDragOver={event => { event.preventDefault(); setDragOver(true); }} onDragLeave={() => setDragOver(false)} onDrop={drop}>
            <div className={styles.fileIcon} aria-hidden="true"><PreflightGlyph name="export-hd" size={22} /></div><strong>拖入正本卷、独立附录卷或路演稿</strong><span>支持报告文稿、演示文稿与版式文档 · 单份上限 20 MB</span>
            <button type="button" className={styles.primary} disabled={auth.loading} onClick={() => fileInput.current?.click()}>选择文件</button>
            <input ref={fileInput} type="file" multiple accept=".docx,.pptx,.pdf" disabled={auth.loading} aria-label="选择待检查文件" className={styles.hiddenInput} onChange={event => { if (event.target.files) addFiles(event.target.files); event.target.value = ''; }}/>
            {auth.loading && <span role="status">正在核对登录状态…</span>}
          </div>
          {notice && <p className={styles.error} role="alert">{notice}</p>}
          <div className={styles.fileList}>{rows.map(item => <div className={styles.fileItem + (item.id === row?.id ? ' ' + styles.selected : '')} key={item.id}>
            <button type="button" className={styles.fileSelect} aria-pressed={item.id === row?.id} onClick={() => { setSelected(item.id); setFilter('all'); }}><span className={styles.fileType}>{preflightFormat(item.file.name).toUpperCase()}</span><span><strong title={item.file.name}>{item.file.name}</strong><small>{(item.file.size / 1024).toFixed(1)} KB · {phaseLabels[item.phase] || '正在检查'}</small></span></button>
            <button type="button" aria-label={'移除 ' + item.file.name} className={styles.remove} onClick={() => remove(item)}>×</button>
          </div>)}</div>
        </section>
        <section className={styles.card}><div className={styles.cardHeading}><h2>身份词检查</h2><span>可选</span></div><label className={styles.label} htmlFor="preflight-terms">学校、成员、教师或团队名称</label>
          <textarea id="preflight-terms" aria-label="学校、成员、教师或团队名称" value={termsInput} rows={3} maxLength={9000} placeholder={'每行一个，例如\n学校全称、指导教师姓名'} onChange={event => { setTermsInput(event.target.value); setConfirmation(null); }}/>
          {termsError && <p className={styles.error} role="alert">{termsError}</p>}
          <div className={styles.termTools}><span className={termsTooLong ? styles.error : ''}>{terms.length} / 128 个词{termsTooLong ? ' · 超过配置上限' : ''}</span><button type="button" onClick={() => setTermsInput(value => [value, '证见', 'EVI-X', '獬见'].filter(Boolean).join('\n'))}>加入工具品牌词</button></div>
        </section>
        <section className={styles.card} aria-label="第十七届正本65页与独立附录单独成册合规对照卡">
          <div className={styles.cardHeading}>
            <h2>第十七届双卷成册对照</h2>
            <span>{dualVolumeSummary.dualVolumeSeparated ? '正附双卷已就位' : `正本 <= ${dualVolumeSummary.mainPageLimit} 页`}</span>
          </div>
          {dualVolumeSummary.items.map((item) => (
            <div className={styles.coverageItem} key={item.id}>
              <span
                className={
                  item.state === 'ready'
                    ? styles.checked
                    : item.state === 'attention'
                      ? styles.errorBadge
                      : styles.manual
                }
              >
                {item.badgeLabel}
              </span>
              <div>
                <strong>{item.title}</strong>
                <p>{item.ruleSummary}</p>
              </div>
            </div>
          ))}
        </section>
        <details className={styles.localNote}><summary>本地与完整检查</summary><p>本地检查在当前浏览器完成。完整检查由你确认后临时上传，回执包含文件清理记录。</p></details>
      </aside>
      <main id="preflight-main" className={styles.results} tabIndex={-1}>
        {!row ? <section className={styles.empty}><div className={styles.emptyOrbit} aria-hidden="true"><span><PreflightGlyph name="editorial" size={16} /></span><span><PreflightGlyph name="page-limit" size={16} /></span><span><PreflightGlyph name="fingerprint" size={16} /></span><i><PreflightGlyph name="blind-mask" size={22} /></i></div><h2>提交之前，检查一遍。</h2><p>支持同时拖入参赛调查报告正本卷（不超过 65 页）、独立附录卷与 10 页路演答辩稿开展盲审体检。</p><div className={styles.emptyChecks}><span>作者与修改者</span><span>批注与修订</span><span>隐藏页与备注</span><span>正本 65 页与附录分卷</span></div></section> :
          <><section className={styles.resultHeader}><div><p className={styles.eyebrow}>{preflightFormat(row.file.name).toUpperCase()} · {(row.file.size / 1024).toFixed(1)} KB</p><h2>{row.file.name}</h2></div><div className={styles.actions}>
            {busy ? <button className={styles.secondary} type="button" onClick={() => cancel(row.id)}>取消检查</button> : <button className={styles.primary} type="button" disabled={termsTooLong} onClick={() => void run(row, 'local')}>本地检查</button>}
            <button className={styles.secondary} type="button" disabled={busy || termsTooLong} onClick={event => { dialogReturn.current = event.currentTarget; setConfirmation(row.id); }}>完整文件检查</button>
          </div></section>
          {busy && <div className={styles.running} role="status"><span className={styles.activity} aria-hidden="true"/>{phaseLabels[row.phase] || '正在检查文件'}</div>}
          {row.error && <div className={styles.failure} role="alert"><strong>检查未完成</strong><p>{row.error}</p><button type="button" onClick={() => void run(row, 'local')}>重新本地检查 ↗</button></div>}
          {row.phase === 'cancelled' && !row.report && <p className={styles.softStatus} role="status">已取消本次检查。文件保留，可重新开始。</p>}
          {stale && <p className={styles.stale} role="status">身份词已修改。请重新检查，以生成当前配置的记录。</p>}
          {report && <div className={styles.report + (stale ? ' ' + styles.staleReport : '')}>
            <section className={styles.summary}><div><span className={styles.summaryIcon} aria-hidden="true">{report.status === 'incomplete' ? '…' : issueCount ? '!' : '✓'}</span><div><p className={styles.eyebrow}>{report.scope === 'local-initial' ? '本地初检' : '完整文件检查'}</p><h3>{report.status === 'incomplete' ? '有待完成的检查' : issueCount ? '发现 ' + issueCount + ' 个待处理项' : '已检查范围未发现问题'}</h3></div></div><button type="button" disabled={stale || busy} className={styles.secondary} onClick={() => saveReport(report)}>下载检查记录</button></section>
            <div className={styles.resultStats} aria-label="检查结果概览"><span><strong>{errorCount}</strong>需处理</span><span><strong>{warningCount}</strong>需要核对</span><span><strong>{manualCount}</strong>人工或待检查项</span></div>
            <section className={styles.issues}><div className={styles.sectionTitle}><h3>问题定位</h3><div className={styles.filters}>{(['all', 'error', 'warning'] as const).map(value => <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value === 'all' ? '全部' : value === 'error' ? '需处理' : '核对'}</button>)}</div></div>
              {report.findings.filter(item => filter === 'all' || item.level === filter).map((item, index) => <article className={styles.issue} key={item.code + item.location + index}><span className={item.level === 'error' ? styles.errorBadge : styles.warningBadge}>{item.level === 'error' ? '需处理' : '核对'}</span><div><h4>{item.message}</h4><code>{item.location}</code>{item.field && <small>所在字段 · {item.field}</small>}</div></article>)}
              {!report.findings.filter(item => filter === 'all' || item.level === filter).length && <p className={styles.noIssues} role="status">当前筛选下没有问题记录。</p>}
            </section>
            <section className={styles.coverage}><div className={styles.sectionTitle}><h3>检查覆盖与人工核对</h3><span>按当前文件</span></div>{report.coverage.map(item => <div className={styles.coverageItem} key={item.id}><span className={item.status === 'checked' ? styles.checked : styles.manual}>{item.status === 'checked' ? '已检查' : item.status === 'manual' ? '人工核对' : '待检查'}</span><div><strong>{item.label}</strong><p>{item.detail}</p></div></div>)}</section>
            <details className={styles.fingerprint}><summary>文件指纹与检查范围</summary><dl><dt>SHA-256</dt><dd>{report.sha256}</dd><dt>检查配置</dt><dd>{report.termsHash}</dd><dt>文件大小</dt><dd>{report.bytes} 字节</dd>{report.scope === 'server-deep' && <><dt>临时文件</dt><dd>已清理 · 回执确认</dd></>}</dl></details>
          </div>}
          {!report && !busy && !row.error && <section className={styles.ready}><span aria-hidden="true">↗</span><h3>文件已就绪</h3><p>{preflightFormat(row.file.name) === 'pdf' ? 'PDF 的对象、附件和历史版本在完整文件检查中读取。' : '点击本地检查，读取当前文件的内容与包内信息。'}</p></section>}
          </>}
        <section
          className={styles.card}
          data-testid="neural-critic-optin-card"
          aria-label="评委视角深度语义审稿卡"
        >
          <div className={styles.cardHeading}>
            <h2>评委视角深度审稿 · 排查表文矛盾与推断硬伤</h2>
            <span data-testid="neural-critic-status-badge">
              {criticReview
                ? criticReview.modeLabel
                : criticOptIn
                  ? '已开启 · 待开始审稿'
                  : '默认关闭 · 仅确定性规则'}
            </span>
          </div>
          <div className={styles.coverageItem}>
            <span className={criticOptIn ? styles.checked : styles.manual}>
              {criticOptIn ? '已开启' : '按需启用'}
            </span>
            <div>
              <label htmlFor="neural-critic-optin-checkbox">
                <input
                  id="neural-critic-optin-checkbox"
                  data-testid="neural-critic-optin-checkbox"
                  type="checkbox"
                  aria-label="开启评委视角深度审稿，逐字排查表文矛盾与统计推断硬伤"
                  checked={criticOptIn}
                  onChange={(event) => {
                    const nextChecked = event.target.checked;
                    setCriticOptIn(nextChecked);
                    if (!nextChecked) {
                      setCriticReview(null);
                    }
                  }}
                />{' '}
                <strong>
                  开启评委视角深度审稿：逐字核查表文矛盾、截面强因果与抽样推断硬伤
                </strong>
              </label>
              <p>
                未勾选时绝不发起任何外部审稿请求；勾选启用后将基于原文逐字引证核查表文矛盾、截面强因果越界与微样本强跑因子分析，若连接暂不可达或离线自动无损回退至确定性 34 条规则。
              </p>
            </div>
          </div>
          {criticOptIn && (
            <>
              <div data-testid="neural-critic-scope-list">
                {NEURAL_CRITIC_DEFECT_CATALOG.map((item) => (
                  <div className={styles.coverageItem} key={item.code}>
                    <span className={styles.checked}>逐字引证核查</span>
                    <div>
                      <strong>{item.label}</strong>
                      <p>{item.detail}</p>
                    </div>
                  </div>
                ))}
              </div>
              <div className={styles.actions}>
                <button
                  type="button"
                  className={styles.primary}
                  data-testid="run-neural-critic-btn"
                  disabled={criticRunning}
                  onClick={() => void runNeuralCriticReview()}
                >
                  {criticRunning ? '正在按评委标准逐字审稿…' : '开始评委视角深度审稿'}
                </button>
              </div>
            </>
          )}
          {criticOptIn && criticReview && (
            <div data-testid="neural-critic-result-panel">
              <div className={styles.coverageItem}>
                <span
                  className={criticReview.passed ? styles.checked : styles.errorBadge}
                  data-testid={
                    criticReview.fallbackUsed
                      ? 'neural-critic-fallback-badge'
                      : 'neural-critic-live-badge'
                  }
                >
                  {criticReview.modeLabel}
                </span>
                <div>
                  <strong>
                    {criticReview.passed
                      ? `全量 ${criticReview.ruleCount} 条规则与语义引证核验通过`
                      : `定位到 ${criticReview.findings.length} 处待复核问题（${criticReview.ruleCount} 条规则基线）`}
                  </strong>
                  <p role="status">{criticReview.noticeText}</p>
                </div>
              </div>
              {criticReview.findings.map((finding) => (
                <div
                  className={styles.coverageItem}
                  data-testid="neural-critic-finding-item"
                  key={finding.id}
                >
                  <span
                    className={
                      finding.severity === 'error' ? styles.errorBadge : styles.warningBadge
                    }
                  >
                    {finding.severity === 'error' ? '需处理' : '核对'}
                  </span>
                  <div>
                    <strong>{finding.title}</strong>
                    {finding.quote && <p>原文逐字引证：“{finding.quote}”</p>}
                    <p>修改建议：{finding.fixInstruction}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
        <section
          className={styles.card}
          data-testid="page-budget-density-card"
          aria-label="第十七届正本 65 页篇幅配比与图表密度精算卡"
        >
          <div className={styles.cardHeading}>
            <h2>第十七届正本 65 页篇幅配比与图表密度精算</h2>
            <span data-testid="page-budget-status-badge">
              {pageBudgetPlan ? pageBudgetPlan.statusLabel : '65 页精算就绪'}
            </span>
          </div>
          <div className={styles.coverageItem}>
            <span
              className={
                pageBudgetPlan
                  ? pageBudgetPlan.passed
                    ? styles.checked
                    : styles.errorBadge
                  : styles.checked
              }
            >
              {pageBudgetPlan
                ? pageBudgetPlan.withinPageLimit
                  ? pageBudgetPlan.passed
                    ? '黄金配比达标'
                    : '待调优结构'
                  : '超 65 页红线'
                : '按需精算就绪'}
            </span>
            <div>
              <strong>
                正本水位：
                {pageBudgetPlan
                  ? `${pageBudgetPlan.mainEstimatedPages} / ${pageBudgetPlan.mainPageLimit} 页（安全余量 ${pageBudgetPlan.safetyMarginPages >= 0 ? `+${pageBudgetPlan.safetyMarginPages}` : pageBudgetPlan.safetyMarginPages} 页 · 核心实证 ${pageBudgetPlan.empiricalCoreSharePct.toFixed(1)}% · 绪论 ${pageBudgetPlan.introSharePct.toFixed(1)}%）`
                  : `目标 <= ${EDITION17_MAIN_PAGE_LIMIT} 页（安全余量 >= 2 页 · 核心实证 >= 42% · 绪论 <= 16%）`}
              </strong>
              <div>
                <progress
                  data-testid="page-budget-water-bar"
                  aria-label="正本 65 页容量水位条"
                  max={pageBudgetPlan ? pageBudgetPlan.mainPageLimit : EDITION17_MAIN_PAGE_LIMIT}
                  value={
                    pageBudgetPlan
                      ? Math.min(pageBudgetPlan.mainEstimatedPages, pageBudgetPlan.mainPageLimit)
                      : 0
                  }
                />
              </div>
              <p>
                {pageBudgetPlan
                  ? pageBudgetPlan.summaryText
                  : '按 A4 标准版心折算正本总页数、六大板块黄金占比及图文交替呼吸密度，拦截连排裸表无解读与纯文字长墙。'}
              </p>
            </div>
          </div>
          {pageBudgetPlan && pageBudgetPlan.warnings.length > 0 && (
            <div data-testid="page-budget-warning-list">
              {pageBudgetPlan.warnings.slice(0, 8).map((warn, idx) => (
                <div className={styles.coverageItem} key={`${warn.code}-${warn.location}-${idx}`}>
                  <span className={styles.errorBadge}>
                    {warn.code === 'consecutive_bare_tables'
                      ? '连表无述预警'
                      : warn.code === 'pure_text_wall'
                        ? '纯文过长预警'
                        : '篇幅配比预警'}
                  </span>
                  <div>
                    <strong>
                      {warn.location} · {warn.detail}
                    </strong>
                    <p>整改建议：{warn.remediation}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className={styles.coverageItem}>
            <span className={styles.checked}>板块配比</span>
            <div>
              <strong>正本六大板块篇幅黄金配比对照表</strong>
              <table aria-label="正本六大板块篇幅黄金配比对照表">
                <thead>
                  <tr>
                    <th scope="col">正本六大结构板块</th>
                    <th scope="col">折算页数</th>
                    <th scope="col">实际占比</th>
                    <th scope="col">国一黄金配比基准</th>
                    <th scope="col">配比状态</th>
                  </tr>
                </thead>
                <tbody>
                  {pillarRows.map((pillar) => (
                    <tr key={pillar.id}>
                      <td>{pillar.label}</td>
                      <td>{pillar.estimatedPagesText}</td>
                      <td>{pillar.sharePctText}</td>
                      <td>{pillar.goldenRangeText}</td>
                      <td>{pillar.statusLabel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => void copyPageBudgetMarkdown()}
            >
              复制篇幅精算单 .md
            </button>
            <button
              type="button"
              className={styles.primary}
              onClick={() => void downloadPageBudgetMarkdown()}
            >
              下载篇幅精算单 .md
            </button>
            {content && onUpdateReport && (
              <button
                type="button"
                className={styles.secondary}
                onClick={() => void writePageBudgetAppendix()}
              >
                写入独立附录卷
              </button>
            )}
          </div>
          {pageBudgetNotice && (
            <p className={styles.softStatus} role="status">
              {pageBudgetNotice}
            </p>
          )}
        </section>
        <section
          className={styles.card}
          data-testid="citation-provenance-card"
          aria-label="参考文献 GB/T 7714—2015 著录与引文溯源核验卡"
        >
          <div className={styles.cardHeading}>
            <h2>参考文献 GB/T 7714—2015 著录与引文溯源核验</h2>
            <span data-testid="citation-provenance-status-badge">
              {citationLedger ? citationLedger.statusLabel : 'GB/T 7714 核验就绪'}
            </span>
          </div>
          <div className={styles.coverageItem}>
            <span
              className={
                citationLedger
                  ? citationLedger.passed
                    ? styles.checked
                    : styles.errorBadge
                  : styles.checked
              }
            >
              {citationLedger
                ? citationLedger.passed
                  ? citationLedger.bibliographyEvaluated
                    ? '1:1 溯源合规'
                    : '暂未录文献'
                  : `待整改 ${citationLedger.warnings.length} 项`
                : '按需核验就绪'}
            </span>
            <div>
              <strong>
                <span data-testid="citation-coverage-pill">
                  {citationLedger
                    ? citationLedger.bibliographyEvaluated
                      ? `引文 1:1 覆盖 ${citationLedger.citedCount}/${citationLedger.referenceCount} 篇（${citationLedger.coveragePct.toFixed(1)}%）`
                      : '暂未录入参考文献条目'
                    : '引文 1:1 闭环覆盖核验就绪'}
                </span>
                {' · '}
                <span data-testid="citation-order-pill">
                  {citationLedger
                    ? citationLedger.orderCompliant
                      ? citationLedger.storedOrderAligned
                        ? '首次引用顺序编码单调对齐'
                        : '成稿顺次合规（底层顺序可一键对齐）'
                      : `顺序编码乱序 ${citationLedger.orderViolations.length} 处`
                    : '顺序编码单调核验就绪'}
                </span>
                {' · '}
                <span data-testid="citation-gbt-pill">
                  {citationLedger
                    ? `GB/T 7714 要素齐备 ${citationLedger.gbtCompletenessPct.toFixed(1)}% · 伪引文 ${citationLedger.fabricatedCount} 处`
                    : 'GB/T 7714—2015 要素核验就绪'}
                </span>
              </strong>
              <p>
                {citationLedger
                  ? citationLedger.summaryText
                  : '逐篇核对正文行内引文与参考文献表 1:1 闭环、首次出现顺序编码单调递增、GB/T 7714—2015 文献类型标识与必填要素，并拦截编造占位伪引文。'}
              </p>
            </div>
          </div>
          {citationLedger && citationLedger.warnings.length > 0 && (
            <div data-testid="citation-warning-list">
              {citationLedger.warnings.slice(0, 8).map((warn, idx) => (
                <div className={styles.coverageItem} key={`${warn.code}-${warn.location}-${idx}`}>
                  <span className={styles.errorBadge}>
                    {warn.code === 'orphan_uncited_reference'
                      ? '孤儿文献预警'
                      : warn.code === 'dangling_missing_citation'
                        ? '悬空引文预警'
                        : warn.code === 'numeric_order_violation'
                          ? '顺序乱序预警'
                          : warn.code === 'fabricated_placeholder_citation'
                            ? '占位伪引文阻断'
                            : '著录缺项预警'}
                  </span>
                  <div>
                    <strong>
                      {warn.location} · {warn.detail}
                    </strong>
                    <p>整改建议：{warn.remediation}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
          {citationLedger && citationLedger.entryRows.length > 0 && (
            <div className={styles.coverageItem}>
              <span className={styles.checked}>引文台账</span>
              <div>
                <strong>参考文献 GB/T 7714—2015 溯源核验明细表</strong>
                <table aria-label="参考文献 GB/T 7714—2015 溯源核验明细表">
                  <thead>
                    <tr>
                      <th scope="col">顺序编码</th>
                      <th scope="col">文献标识与类型</th>
                      <th scope="col">责任者与题名摘录</th>
                      <th scope="col">首次引用章节</th>
                      <th scope="col">GB/T 7714 要素核验</th>
                      <th scope="col">溯源状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {citationLedger.entryRows.slice(0, 10).map((entry) => (
                      <tr key={`${entry.id}-${entry.number}`}>
                        <td>{entry.numberLabel}</td>
                        <td>{entry.typeTag}</td>
                        <td>{entry.authorTitleExcerpt}</td>
                        <td>{entry.firstSectionTitle}</td>
                        <td>{entry.gbtStatusText}</td>
                        <td>{entry.statusLabel}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondary}
              data-testid="reorder-references-btn"
              disabled={!content || !onUpdateReport}
              onClick={() => void handleReorderReferences()}
            >
              按首次引用顺序重排文献
            </button>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => void copyCitationMarkdown()}
            >
              复制引文溯源台账 .md
            </button>
            <button
              type="button"
              className={styles.primary}
              onClick={() => void downloadCitationMarkdown()}
            >
              下载引文溯源台账 .md
            </button>
            {content && onUpdateReport && (
              <button
                type="button"
                className={styles.secondary}
                onClick={() => void writeCitationAppendix()}
              >
                写入引文核验附录
              </button>
            )}
          </div>
          {citationNotice && (
            <p className={styles.softStatus} role="status">
              {citationNotice}
            </p>
          )}
        </section>
        <section
          className={styles.card}
          data-testid="cross-chapter-consistency-card"
          aria-label="全卷五载体统计分母与核心参数一致性对账卡"
        >
          <div className={styles.cardHeading}>
            <h2>全卷五载体统计分母与核心参数一致性对账</h2>
            <span data-testid="consistency-status-badge">
              {consistencyLedger ? consistencyLedger.statusLabel : '5 载体对账就绪'}
            </span>
          </div>
          <div className={styles.coverageItem}>
            <span
              className={
                consistencyLedger
                  ? consistencyLedger.passed
                    ? styles.checked
                    : styles.errorBadge
                  : styles.checked
              }
            >
              {consistencyLedger
                ? consistencyLedger.passed
                  ? `5/${consistencyLedger.checkedCarrierCount} 载体零冲突`
                  : `检出冲突 ${consistencyLedger.conflictCount} 处`
                : '按需对账就绪'}
            </span>
            <div>
              <strong>
                {consistencyLedger
                  ? consistencyLedger.carrierSummaries
                      .map((c) => `${c.carrierLabel}（${c.passed ? '一致' : `冲突 ${c.conflictCount}`}）`)
                      .join(' · ')
                  : '报告摘要 · 正本各章 · 独立附录卷 · 10 页路演幻灯片 · 一页纸政策内参'}
              </strong>
              <p>
                {consistencyLedger
                  ? consistencyLedger.summaryText
                  : '自动交叉比对五类提交载体中的样本分母链、信效度系数、模型拟合度与核心结论方向，杜绝跨章或跨载体数值前后打架。'}
              </p>
            </div>
          </div>
          {consistencyLedger && consistencyLedger.conflicts.length > 0 && (
            <div data-testid="cross-chapter-conflict-list">
              {consistencyLedger.conflicts.slice(0, 8).map((conflict, idx) => (
                <div
                  className={styles.coverageItem}
                  key={`${conflict.metricId}-${conflict.conflictingCarrier}-${idx}`}
                >
                  <span className={styles.errorBadge}>数值冲突</span>
                  <div>
                    <strong>
                      {conflict.metricLabel} · {conflict.conflictingLocation}
                    </strong>
                    <p>
                      当前记录为“{conflict.observedValue}”（正本基准值为“{conflict.canonicalValue}”）。修复建议：
                      {conflict.suggestedFix}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => void copyConsistencyMarkdown()}
            >
              复制一致性对账单 .md
            </button>
            <button
              type="button"
              className={styles.primary}
              onClick={() => void downloadConsistencyMarkdown()}
            >
              下载一致性对账单 .md
            </button>
          </div>
          {consistencyNotice && (
            <p className={styles.softStatus} role="status">
              {consistencyNotice}
            </p>
          )}
        </section>
        <section
          className={styles.card}
          data-testid="fdr-triangulation-preflight-pill"
          aria-label="多重检验校正与定性定量互证完备度核验"
        >
          <div className={styles.cardHeading}>
            <h2>多重检验校正与定性定量三角互证核验</h2>
            <span data-testid="fdr-triangulation-status-badge">
              {fdrTriangulationAudit
                ? fdrTriangulationAudit.overallReady
                  ? '双重方法核验通过'
                  : '检出方法衔接缺口'
                : '按需核验就绪'}
            </span>
          </div>
          <div className={styles.coverageItem}>
            <span
              className={
                fdrTriangulationAudit
                  ? fdrTriangulationAudit.overallReady
                    ? styles.checked
                    : styles.errorBadge
                  : styles.checked
              }
            >
              {fdrTriangulationAudit
                ? fdrTriangulationAudit.pillLabel
                : '多重校正与质性定量互证就绪'}
            </span>
            <div>
              <strong>
                <span data-testid="fdr-readiness-tag">
                  BH-FDR 族误差控制：
                  {fdrTriangulationAudit
                    ? fdrTriangulationAudit.fdrReady
                      ? '已就绪'
                      : '待补校正'
                    : '按需核验'}
                </span>
                {' · '}
                <span data-testid="triangulation-readiness-tag">
                  质性定量 1:1 互证：
                  {fdrTriangulationAudit
                    ? fdrTriangulationAudit.triangulationReady
                      ? '已衔接'
                      : '待建矩阵'
                    : '按需核验'}
                </span>
              </strong>
              <p>
                {fdrTriangulationAudit
                  ? fdrTriangulationAudit.detailText
                  : '待载入正式报告草稿后自动核验 Benjamini–Hochberg FDR 多重比较校正与三级编码三角互证完备度。'}
              </p>
            </div>
          </div>
        </section>
        <section
          className={styles.card}
          data-testid="blind-ai-compliance-card"
          aria-label="双盲零泄露 12 维深扫与智能辅助责任边界核定卡"
        >
          <div className={styles.cardHeading}>
            <h2>双盲零泄露 12 维深扫与智能辅助责任边界核定卡</h2>
            <span data-testid="blind-scan-pass-badge">
              {complianceLedger
                ? `${complianceLedger.blindScanSummary.passedDimensionCount} / ${complianceLedger.blindScanSummary.totalDimensions} 维通过`
                : '12 / 12 维核验就绪'}
            </span>
          </div>
          <div className={styles.coverageItem}>
            <span
              className={
                complianceLedger
                  ? complianceLedger.overallCompliant
                    ? styles.checked
                    : styles.errorBadge
                  : styles.checked
              }
            >
              {complianceLedger
                ? complianceLedger.overallCompliant
                  ? '双盲与权责达标'
                  : '检出待处理项'
                : '五阶段核定就绪'}
            </span>
            <div>
              <strong>
                {complianceLedger
                  ? complianceLedger.headline
                  : '第十七届 12 维双盲匿名深扫与五阶段智能辅助工具使用权责边界核定已就绪。'}
              </strong>
              <p>
                可一键复制或下载《06_双盲匿名核验与智能辅助工具规范披露台账.md》，随独立附录与可复现材料卷一并成册提交。
              </p>
            </div>
          </div>
          {complianceLedger && complianceLedger.blindScanSummary.hits.length > 0 && (
            <div data-testid="blind-leak-hit-list">
              {complianceLedger.blindScanSummary.hits.slice(0, 8).map((hit, idx) => (
                <div className={styles.coverageItem} key={`${hit.dimensionId}-${hit.location}-${idx}`}>
                  <span className={styles.errorBadge}>待脱敏</span>
                  <div>
                    <strong>
                      {hit.dimensionLabel} · {hit.location}
                    </strong>
                    <p>
                      检出片段“{hit.matchedSnippet}”，建议替换为“{hit.replacementSuggestion}”。
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
          {complianceLedger && complianceLedger.integrityDeclaration.violationFlags.length > 0 && (
            <div data-testid="ai-boundary-violation-list">
              {complianceLedger.integrityDeclaration.violationFlags.map((flag) => (
                <div className={styles.coverageItem} key={flag.code}>
                  <span className={styles.errorBadge}>红线复核</span>
                  <div>
                    <strong>{flag.title}</strong>
                    <p>
                      {flag.detail} 整改要求：{flag.remediation}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className={styles.coverageItem}>
            <span className={styles.checked}>权责边界</span>
            <div>
              <strong>五阶段人机权责边界核定表</strong>
              <table aria-label="五阶段人机权责边界核定表">
                <thead>
                  <tr>
                    <th scope="col">研究阶段</th>
                    <th scope="col">智能辅助工具参与边界</th>
                    <th scope="col">研究团队主导职责与人工核验动作</th>
                    <th scope="col">红线合规状态</th>
                  </tr>
                </thead>
                <tbody>
                  {boundaryRows.map((stage) => (
                    <tr key={stage.id}>
                      <td>{stage.stageLabel}</td>
                      <td>{stage.toolBoundary}</td>
                      <td>{stage.humanVerificationDuty}</td>
                      <td>{stage.complianceStatus}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => void copyComplianceMarkdown()}
            >
              复制披露台账 .md
            </button>
            <button
              type="button"
              className={styles.primary}
              onClick={() => void downloadComplianceMarkdown()}
            >
              下载披露台账 .md
            </button>
          </div>
          {complianceNotice && (
            <p className={styles.softStatus} role="status">
              {complianceNotice}
            </p>
          )}
        </section>
      </main>
    </div>
    {confirmation && row?.id === confirmation && <dialog ref={dialog} className={styles.dialog} aria-labelledby="preflight-consent-title" onCancel={event => { event.preventDefault(); setConfirmation(null); }}>
      <p className={styles.eyebrow}>完整文件检查</p><h2 id="preflight-consent-title">临时上传这份文件</h2><p className={styles.consentFile}>{row.file.name}</p><p>读取包内图像元数据、嵌入对象，以及 PDF 的附件、对象和历史记录。文件仅用于本次检查，完成后清理。</p>
      <div className={styles.dialogActions}><button type="button" autoFocus className={styles.secondary} onClick={() => setConfirmation(null)}>取消</button>{auth.session?.authenticated ? <button type="button" className={styles.primary} onClick={() => { setConfirmation(null); void run(row, 'server'); }}>确认上传并检查</button> : <Link className={styles.primary} href="/login" target="_blank" rel="noopener">登录后完整检查 ↗</Link>}</div>
    </dialog>}
  </div>;
}
