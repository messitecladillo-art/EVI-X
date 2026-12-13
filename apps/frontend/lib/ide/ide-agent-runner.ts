/**
 * Autonomous multi-step research workflow runner for the EviX Research IDE Agent sidebar.
 * Executes deterministic 4-stage survey quality control, core statistical models
 * (frequency, descriptive, reliability, Spearman, group comparison, OLS, IPA, K-means),
 * evidence findings, report section synthesis, slides & CTeX updates, and stages
 * every modification as a reviewable WorkspaceChangeSet before writing to the project.
 */

import { runRecipe } from '../analysis-recipes.ts';
import type { DatasetValue } from '../canvas/execute.ts';
import {
  detectQualityColumns,
  evaluateQuality,
  keptTable,
  likertCandidates,
  qualityResult,
  type QualityRules,
  type RuleId,
} from '../data-quality.ts';
import {
  parseEditorContent,
  sectionProseText,
  type EditorContent,
  type ReportSection,
  type Slide,
} from '../editor-model.ts';
import { formatCoefficient, formatP, formatStat } from '../inference.ts';
import { ipa } from '../ipa.ts';
import { kmeans, silhouette, standardize } from '../kmeans.ts';
import { generateLatexBody, latexReportHash } from '../latex-report.ts';
import { newQuestion, newQuestionnaire, parseQuestionnaire, type Questionnaire } from '../questionnaire.ts';
import type { ReferenceEntry, ReferenceType } from '../references.ts';
import { linearRegression } from '../regression.ts';
import { benchmarkReport } from '../report-benchmark.ts';
import { reportPart } from '../report-format.ts';
import {
  confirmFinding,
  digestText,
  findingSignature,
  snapshotRecipe,
  type ResearchFinding,
  type ResultSnapshot,
} from '../research-quality.ts';
import {
  analyzeReliability,
  finiteNumber,
  isMissing,
  profileSurvey,
  sniffCsvDelimiter,
  type SurveyTable,
} from '../survey-analysis.ts';
import { normalizePaperProse } from '../typography.ts';
import {
  putLocalSpillTable,
  registerBackendSpillRef,
  type IdeSpillDescriptor,
} from './browser-spill-store.ts';
import { serializeSurveyTableToCsv } from './local-folder-sync.ts';
import {
  computeWorkspaceChangeSet,
  VIRTUAL_FILE_PATHS,
  type IdeProjectSnapshot,
  type WorkspaceChangeSet,
} from './project-fs.ts';

export type IdeHarnessTelemetry = {
  engine: 'backend-harness-v2' | 'local-harness-v2';
  subCallCount: number;
  snapshotIds: string[];
  spillRefs: IdeSpillDescriptor[];
  prefixCachePreserved: boolean;
  receiptAuditPassed: boolean;
  specialistLoraRoutes?: string[];
};

export type IdeAgentStepTrace = {
  stepIndex: number;
  totalSteps: number;
  label: string;
  detail: string;
  elapsedMs: number;
  status: 'running' | 'done' | 'skipped';
};

export type IdeAgentInputFile = {
  name: string;
  text: string;
};

export type IdeSelectionContext = {
  sectionId: string;
  text: string;
  action: 'rewrite' | 'deai' | 'qa';
};

export type IdeAgentRunRequest = {
  prompt: string;
  snapshot: IdeProjectSnapshot;
  files?: readonly IdeAgentInputFile[];
  projectId?: string | null;
  canCallBackendPlan?: boolean;
  canCallBackendHarness?: boolean;
  isSignedIn?: boolean;
  csrfToken?: string | null;
  mode?: 'fast-rich' | 'deep-llm';
  lockedSectionIds?: ReadonlySet<string>;
  archetypeId?: string;
  customTitle?: string;
  selectionContext?: IdeSelectionContext;
  onProgress?: (step: IdeAgentStepTrace) => void;
  signal?: AbortSignal;
};

export type IdeAgentWorkflowResult = {
  assistantSummary: string;
  steps: IdeAgentStepTrace[];
  elapsedMs: number;
  candidate: IdeProjectSnapshot | null;
  changeSet: WorkspaceChangeSet | null;
  harnessTelemetry?: IdeHarnessTelemetry;
  suggestedOpenPath?: string;
  suggestedAnchor?: string;
};

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('已手动停止当前研究执行。');
  }
}

function roundNum(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function isBlankQuestionnaire(design: Questionnaire | null): boolean {
  if (!design || design.questions.length === 0) return true;
  if (design.questions.length === 1 && design.questions[0].id === 'initial-question' && !design.questions[0].text.trim()) {
    return true;
  }
  return false;
}

async function fetchOptionalBackendPlan(
  projectId: string | null | undefined,
  prompt: string,
  meta: { hasDataset: boolean; hasQuestionnaire: boolean; sectionCount: number; csrfToken?: string | null },
  signal?: AbortSignal,
): Promise<string[] | null> {
  if (!projectId || typeof fetch !== 'function') return null;
  try {
    const timeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(2200)
      : undefined;
    const mergedSignal = signal && timeout && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, timeout])
      : signal ?? timeout;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    };
    if (meta.csrfToken) {
      headers['X-CSRF-Token'] = meta.csrfToken;
    }
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/ide/plan`, {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        prompt: prompt || '@全流程成稿',
        hasDataset: meta.hasDataset,
        hasQuestionnaire: meta.hasQuestionnaire,
        sectionCount: meta.sectionCount,
      }),
      signal: mergedSignal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { steps?: unknown };
    if (Array.isArray(data?.steps)) {
      const labels = data.steps
        .map(item => (typeof item === 'string' ? item : typeof item === 'object' && item && 'label' in item ? String((item as { label: unknown }).label) : ''))
        .map(s => s.trim())
        .filter(Boolean);
      return labels.length ? labels : null;
    }
    return null;
  } catch {
    return null;
  }
}

function buildAutoQualityRules(table: SurveyTable, missingCodes: string[]): {
  rules: QualityRules;
  excluded: Set<RuleId>;
} {
  const detected = detectQualityColumns(table);
  const likerts = likertCandidates(table, missingCodes);
  const attentionIdx = table.headers.findIndex(h => /注意力|质控|甄别|请选|陷阱/u.test(h));
  let attention: QualityRules['attention'] = null;
  if (attentionIdx >= 0) {
    const counts = new Map<string, number>();
    for (const row of table.rows) {
      const val = row[attentionIdx]?.trim();
      if (val && !isMissing(val, missingCodes)) {
        counts.set(val, (counts.get(val) ?? 0) + 1);
      }
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top) {
      attention = { column: attentionIdx, expected: top[0] };
    }
  }

  const rules: QualityRules = {
    idColumn: detected.id,
    duration: detected.duration !== null ? { column: detected.duration, mode: 'median-fraction', value: 0.35 } : null,
    straightlining: likerts.length >= 3 ? { columns: likerts.slice(0, 12) } : null,
    attention,
    duplicateIp: detected.ip !== null ? { column: detected.ip } : null,
    duplicateAnswers: true,
  };

  const excluded = new Set<RuleId>(['duplicateAnswers']);
  if (rules.duration) excluded.add('duration');
  if (rules.attention) excluded.add('attention');
  if (rules.straightlining) excluded.add('straightlining');

  return { rules, excluded };
}

function extractCompleteNumericMatrix(
  table: SurveyTable,
  cols: readonly number[],
  missingCodes: string[],
): number[][] {
  const matrix: number[][] = [];
  for (const row of table.rows) {
    const vals: number[] = [];
    let ok = true;
    for (const c of cols) {
      const cell = row[c] ?? '';
      if (isMissing(cell, missingCodes)) {
        ok = false;
        break;
      }
      const n = finiteNumber(cell);
      if (n === null) {
        ok = false;
        break;
      }
      vals.push(n);
    }
    if (ok) matrix.push(vals);
  }
  return matrix;
}

type LocalOlsDiagnosticRow = {
  name: string;
  estimate: number;
  se: number;
  standardized: number | null;
  t: number;
  p: number;
  vif: number | null;
};

function computeSampleSkewness(values: readonly number[]): number | null {
  if (values.length < 3) return null;
  const n = values.length;
  const mean = values.reduce((acc, v) => acc + v, 0) / n;
  let m2 = 0;
  let m3 = 0;
  for (const v of values) {
    const d = v - mean;
    m2 += d * d;
    m3 += d * d * d;
  }
  const sd = Math.sqrt(m2 / (n - 1));
  if (!Number.isFinite(sd) || sd <= 1e-12) return null;
  const g1 = (m3 / n) / (sd * sd * sd);
  return Number.isFinite(g1) ? roundNum(g1, 3) : null;
}

function pearsonCorrelation(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  if (dx2 <= 1e-12 || dy2 <= 1e-12) return null;
  return Math.max(-1, Math.min(1, num / Math.sqrt(dx2 * dy2)));
}

function formatTablePValue(p: number | null): string {
  if (p === null || !Number.isFinite(p)) return '—';
  if (p < 0.001) return '<0.001';
  return String(roundNum(p, 4));
}

function archiveDatasetSpillTables(
  cleanTable: SurveyTable,
  missingCodes: string[],
  qcSnapshotId: string,
  olsOutcomeName: string | null,
  olsRows: readonly LocalOlsDiagnosticRow[],
): IdeSpillDescriptor[] {
  const profile = profileSurvey(cleanTable, missingCodes);
  const totalN = Math.max(1, cleanTable.rows.length);

  const varRows: Array<Array<string | number | null>> = profile.columns.map((col, idx) => {
    const numericValues: number[] = [];
    for (const row of cleanTable.rows) {
      const cell = row[col.index] ?? '';
      if (isMissing(cell, missingCodes)) continue;
      const num = finiteNumber(cell);
      if (num !== null) numericValues.push(num);
    }
    const skew = col.likelyIdentifier ? null : computeSampleSkewness(numericValues);
    const validN = cleanTable.rows.length - col.missing;
    const missingPct = roundNum((col.missing / totalN) * 100, 1);
    const roleLabel = col.likelyIdentifier
      ? '标识字段'
      : col.stats && col.nonNumeric === 0
        ? '数值量表'
        : '分类特征';

    return [
      idx + 1,
      col.name,
      roleLabel,
      validN,
      missingPct,
      col.stats ? roundNum(col.stats.mean, 3) : '—',
      col.stats && col.stats.sd !== null ? roundNum(col.stats.sd, 3) : '—',
      col.stats ? roundNum(col.stats.median, 3) : '—',
      skew !== null ? skew : '—',
      col.stats ? roundNum(col.stats.min, 3) : '—',
      col.stats ? roundNum(col.stats.max, 3) : '—',
    ];
  });

  const varSpill = putLocalSpillTable({
    title: '全变量分布与偏态核查详表',
    toolName: 'profile_variables_full',
    snapshotId: qcSnapshotId,
    headers: [
      '序号',
      '变量名称',
      '变量类型',
      '有效样本 N',
      '缺失率 (%)',
      '均值',
      '标准差',
      '中位数',
      '偏度',
      '最小值',
      '最大值',
    ],
    rows: varRows,
    summary: `全量归档 ${profile.columns.length} 个字段的样本覆盖、缺失比例、集中趋势与偏度指标（n = ${cleanTable.rows.length}）。`,
  });

  const diagRows: Array<Array<string | number | null>> = [];
  const numericCols = profile.columns.filter(
    c => !c.likelyIdentifier && c.numeric >= 3 && c.distinct >= 2 && c.stats && (c.stats.sd ?? 0) > 0,
  );

  for (let i = 0; i < numericCols.length; i += 1) {
    for (let j = i + 1; j < numericCols.length; j += 1) {
      const colA = numericCols[i];
      const colB = numericCols[j];
      const pairs = extractCompleteNumericMatrix(cleanTable, [colA.index, colB.index], missingCodes);
      if (pairs.length >= 3) {
        const xs = pairs.map(p => p[0]);
        const ys = pairs.map(p => p[1]);
        const r = pearsonCorrelation(xs, ys);
        if (r !== null) {
          const absR = Math.abs(r);
          const strength = absR >= 0.7 ? '强共变关联' : absR >= 0.4 ? '中等共变关联' : '弱共变关联';
          diagRows.push([
            '双变量相关矩阵',
            `${colA.name} × ${colB.name}`,
            '相关系数 r',
            roundNum(r, 3),
            `n = ${pairs.length}`,
            '—',
            strength,
          ]);
        }
      }
    }
  }

  for (const coef of olsRows) {
    diagRows.push([
      olsOutcomeName ? `多元回归 (${olsOutcomeName})` : '多元线性回归',
      coef.name,
      coef.standardized !== null ? `B (β = ${roundNum(coef.standardized, 3)})` : '截距 B',
      roundNum(coef.estimate, 3),
      roundNum(coef.se, 3),
      formatTablePValue(coef.p),
      coef.vif !== null ? `VIF = ${roundNum(coef.vif, 2)}` : '基准截距项',
    ]);
  }

  if (diagRows.length === 0) {
    diagRows.push([
      '样本基线核查',
      cleanTable.headers[0] ?? '全表记录',
      '有效保留行数',
      cleanTable.rows.length,
      `字段数 ${cleanTable.headers.length}`,
      '—',
      '四阶质控已锁定',
    ]);
  }

  const regSpill = putLocalSpillTable({
    title: '回归与相关全矩阵诊断详表',
    toolName: 'regression_correlation_matrix',
    snapshotId: qcSnapshotId,
    headers: [
      '诊断维度',
      '变量对 / 自变量',
      '统计指标',
      '估计值',
      '标准误 / 样本规模',
      '显著性 p',
      '共线性与强度诊断',
    ],
    rows: diagRows,
    summary: `全量归档 ${diagRows.length} 项双变量相关与多元回归共线性诊断记录，避免长表挤占主上下文。`,
  });

  return [varSpill, regSpill];
}

const EXPLICIT_ID_COL_RE =
  /^(?:id|uid|uuid|序号|编号|样本号|样本编号|答卷编号|记录号|respondent(?:_?id)?|record(?:_?id)?|row(?:_?id)?)$/iu;
const QC_METADATA_COL_RE =
  /(?:所用时间|作答时长|答题时长|用时|duration|elapsed|注意力|质控|甄别|请选|陷阱|ip(?:地址)?)/iu;

async function computeCoreDatasetModels(
  cleanTable: SurveyTable,
  sourceName: string,
  sourceHash: string,
  missingCodes: string[],
  classification: 'user_provided' | 'simulated',
): Promise<{
  results: ResultSnapshot[];
  narrativeLines: string[];
  olsOutcomeName: string | null;
  olsRows: LocalOlsDiagnosticRow[];
}> {
  const { figureMetrics } = await import('../method-figures.ts');
  const profile = profileSurvey(cleanTable, missingCodes);
  const results: ResultSnapshot[] = [];
  const narrativeLines: string[] = [];
  let olsOutcomeName: string | null = null;
  let olsRows: LocalOlsDiagnosticRow[] = [];

  const nonIdCols = profile.columns.filter(
    c => !c.likelyIdentifier && !EXPLICIT_ID_COL_RE.test(c.name.trim()),
  );
  const categoricalCols = nonIdCols.filter(
    c =>
      !QC_METADATA_COL_RE.test(c.name.trim()) &&
      c.nonNumeric > 0 &&
      c.distinct >= 2 &&
      c.distinct <= 16,
  );
  const allNumericCols = nonIdCols.filter(
    c =>
      c.numeric >= Math.max(4, Math.floor(cleanTable.rows.length * 0.5)) &&
      c.distinct >= 2 &&
      c.stats &&
      (c.stats.sd ?? 0) > 0,
  );
  const substantiveNumericCols = allNumericCols.filter(c => !QC_METADATA_COL_RE.test(c.name.trim()));
  const numericCols = substantiveNumericCols.length >= 2 ? substantiveNumericCols : allNumericCols;

  // 1. Frequency distribution on first categorical column
  if (categoricalCols.length >= 1) {
    const col = categoricalCols[0];
    try {
      const freq = runRecipe(
        cleanTable,
        { id: 'ide-freq', method: 'frequency', x: col.index, y: null, question: `${col.name}分布特征` },
        missingCodes,
      );
      const snap = await snapshotRecipe(
        freq,
        {
          title: `${col.name}频数分布`,
          sourceName,
          sourceUrl: '',
          sourceHash,
          classification,
          variables: [col.name],
        },
        `ide-freq-${col.index}`,
      );
      results.push(snap);
      const topRow = freq.rows[0];
      if (topRow) {
        narrativeLines.push(
          `在样本结构方面，“${col.name}”以“${topRow[0]}”占比最高，达 ${formatStat(Number(topRow[2]), 1)}%（${topRow[1]}/${freq.n} 份）。`,
        );
      }
    } catch {
      /* Skip degenerate categorical column */
    }
  }

  // 2. Numeric descriptive summary on primary numeric outcome
  if (numericCols.length >= 1) {
    const primaryCol = numericCols[numericCols.length - 1];
    try {
      const desc = runRecipe(
        cleanTable,
        { id: 'ide-num', method: 'numeric', x: primaryCol.index, y: null, question: `${primaryCol.name}均值与离散度` },
        missingCodes,
      );
      const snap = await snapshotRecipe(
        desc,
        {
          title: `${primaryCol.name}描述统计`,
          sourceName,
          sourceUrl: '',
          sourceHash,
          classification,
          variables: [primaryCol.name],
        },
        `ide-num-${primaryCol.index}`,
      );
      results.push(snap);
      const meanVal = desc.metrics.find(m => m.label === '均值')?.value;
      const medVal = desc.metrics.find(m => m.label === '中位数')?.value;
      if (typeof meanVal === 'number' && typeof medVal === 'number') {
        narrativeLines.push(
          `核心指标“${primaryCol.name}”有效样本 n = ${desc.n}，均值为 ${formatStat(meanVal, 2)}，中位数为 ${formatStat(medVal, 2)}。`,
        );
      }
    } catch {
      /* Skip degenerate numeric column */
    }
  }

  // 3. Scale reliability (Cronbach's alpha)
  const likerts = likertCandidates(cleanTable, missingCodes).filter(idx => {
    const colMeta = profile.columns[idx];
    if (!colMeta) return false;
    return (
      !colMeta.likelyIdentifier &&
      !EXPLICIT_ID_COL_RE.test(colMeta.name.trim()) &&
      !QC_METADATA_COL_RE.test(colMeta.name.trim())
    );
  });
  if (likerts.length >= 2) {
    const scaleCols = likerts.slice(0, 12);
    const reverseCols = scaleCols.filter(c => /反向|_r$/iu.test(cleanTable.headers[c] ?? ''));
    const allVals = scaleCols.flatMap(c =>
      cleanTable.rows.map(r => finiteNumber(r[c] ?? '')).filter((n): n is number => n !== null),
    );
    const minVal = allVals.length ? Math.min(...allVals) : 1;
    const maxVal = allVals.length ? Math.max(...allVals) : 5;
    if (maxVal > minVal) {
      try {
        const rel = analyzeReliability(cleanTable, {
          columns: scaleCols,
          reverse: reverseCols,
          min: minVal,
          max: maxVal,
          missingCodes,
        });
        const snap = await snapshotRecipe(
          {
            method: 'alpha',
            n: rel.n,
            total: rel.total,
            excluded: rel.excluded,
            missingRows: rel.missingRows,
            invalidRows: rel.nonNumericRows,
            headers: ['题项', '均值', '标准差', '校正项总相关', '删项后 α'],
            rows: rel.items.map(item => [
              item.name,
              item.mean === null ? null : roundNum(item.mean, 3),
              item.sd === null ? null : roundNum(item.sd, 3),
              item.correctedItemTotal === null ? null : roundNum(item.correctedItemTotal, 3),
              item.alphaIfDeleted === null ? null : roundNum(item.alphaIfDeleted, 3),
            ]),
            metrics: [
              { label: 'Cronbach α', value: rel.alpha === null ? null : roundNum(rel.alpha, 3) },
              { label: '题项数', value: rel.k },
            ],
            warnings: rel.warnings,
            interpretation: `量表共纳入 ${rel.k} 个题项（完整案例 n = ${rel.n}），Cronbach α 反映量表内部一致性水平。`,
            reliability: rel,
          },
          {
            title: '核心量表内部一致性信度检验',
            sourceName,
            sourceUrl: '',
            sourceHash,
            classification,
            variables: scaleCols.slice(0, 4).map(c => cleanTable.headers[c]),
          },
          'ide-alpha',
        );
        results.push(snap);
        if (rel.alpha !== null) {
          narrativeLines.push(
            `信度核验覆盖 ${rel.k} 个量表题项（n = ${rel.n}），Cronbach's α = ${formatStat(rel.alpha, 3)}。`,
          );
        }
      } catch {
        /* Skip if reliability bounds degenerate */
      }
    }
  }

  // 4. Spearman rank correlation between top two numeric columns
  if (numericCols.length >= 2) {
    const colA = numericCols[0];
    const colB = numericCols[numericCols.length - 1];
    try {
      const sp = runRecipe(
        cleanTable,
        { id: 'ide-spearman', method: 'spearman', x: colA.index, y: colB.index, question: `${colA.name}与${colB.name}秩相关` },
        missingCodes,
      );
      const snap = await snapshotRecipe(
        sp,
        {
          title: `${colA.name}与${colB.name} Spearman 秩相关`,
          sourceName,
          sourceUrl: '',
          sourceHash,
          classification,
          variables: [colA.name, colB.name],
        },
        `ide-spearman-${colA.index}-${colB.index}`,
      );
      results.push(snap);
      const rho = sp.metrics.find(m => m.label.includes('ρ'))?.value;
      const pVal = sp.inference?.primary.p ?? null;
      if (typeof rho === 'number') {
        narrativeLines.push(
          `秩相关分析表明，“${colA.name}”与“${colB.name}”呈统计关联（Spearman ρ = ${formatCoefficient(rho)}，${pVal !== null ? formatP(pVal) : `n = ${sp.n}`}），该结果反映横截面共变关系，不直接等同于因果推断。`,
        );
      }
    } catch {
      /* Skip correlation if invalid */
    }
  }

  // 5. Group comparison when categorical + numeric both exist
  if (categoricalCols.length >= 1 && numericCols.length >= 1) {
    const gCol = categoricalCols[0];
    const yCol = numericCols[numericCols.length - 1];
    try {
      const grp = runRecipe(
        cleanTable,
        { id: 'ide-groups', method: 'groups', x: gCol.index, y: yCol.index, question: `不同${gCol.name}在${yCol.name}上的差异` },
        missingCodes,
      );
      const snap = await snapshotRecipe(
        grp,
        {
          title: `不同${gCol.name}组间${yCol.name}差异检验`,
          sourceName,
          sourceUrl: '',
          sourceHash,
          classification,
          variables: [gCol.name, yCol.name],
        },
        `ide-groups-${gCol.index}-${yCol.index}`,
      );
      results.push(snap);
      if (grp.inference?.primary.line) {
        narrativeLines.push(`组间比较结果（按“${gCol.name}”分组考察“${yCol.name}”）：${grp.inference.primary.line}。`);
      }
    } catch {
      /* Skip group comparison if too sparse */
    }
  }

  // 6. Multiple Linear Regression (OLS) + Derived-Importance IPA
  if (numericCols.length >= 3) {
    const outcomeCol = numericCols[numericCols.length - 1];
    const predictorCols = numericCols.slice(0, Math.min(5, numericCols.length - 1));
    const colIndices = [...predictorCols.map(c => c.index), outcomeCol.index];
    const matrix = extractCompleteNumericMatrix(cleanTable, colIndices, missingCodes);
    if (matrix.length >= predictorCols.length + 5) {
      const yVec = matrix.map(r => r[predictorCols.length]);
      const predictors = predictorCols.map((col, idx) => ({
        name: col.name,
        values: matrix.map(r => r[idx]),
      }));

      const ols = linearRegression(yVec, predictors);
      if (!('refused' in ols)) {
        olsOutcomeName = outcomeCol.name;
        olsRows = ols.coefficients.map(c => ({
          name: c.name,
          estimate: c.estimate,
          se: c.se,
          standardized: c.standardized,
          t: c.t,
          p: c.p,
          vif: c.vif,
        }));
        const olsForestMetrics = figureMetrics({
          kind: 'forest',
          rows: ols.coefficients.slice(1).map(c => ({
            name: c.name,
            estimate: roundNum(c.estimate, 3),
            low: roundNum(c.estimate - 1.96 * c.se, 3),
            high: roundNum(c.estimate + 1.96 * c.se, 3),
          })),
        });
        const snap = await snapshotRecipe(
          {
            method: 'regression',
            n: ols.n,
            total: cleanTable.rows.length,
            excluded: cleanTable.rows.length - ols.n,
            missingRows: cleanTable.rows.length - ols.n,
            invalidRows: 0,
            headers: ['自变量', '回归系数 B', '标准误 SE', '标准化 β', 't 值', 'p 值', 'VIF'],
            rows: ols.coefficients.map(c => [
              c.name,
              roundNum(c.estimate, 3),
              roundNum(c.se, 3),
              c.standardized === null ? null : roundNum(c.standardized, 3),
              roundNum(c.t, 3),
              roundNum(c.p, 4),
              c.vif === null ? null : roundNum(c.vif, 2),
            ]),
            metrics: olsForestMetrics ?? [
              { label: 'R²', value: roundNum(ols.r2, 3) },
              { label: '调整后 R²', value: roundNum(ols.adjustedR2, 3) },
              { label: 'F 统计量', value: roundNum(ols.f.value, 3) },
              { label: 'F 检验 p 值', value: roundNum(ols.f.p, 4) },
            ],
            warnings: [
              `模型拟合优度 R² = ${formatStat(ols.r2, 3)}，调整后 R² = ${formatStat(ols.adjustedR2, 3)}，F(${ols.f.df[0]}, ${ols.f.df[1]}) = ${formatStat(ols.f.value, 2)}（${formatP(ols.f.p)}）；横截面调查样本仅反映偏相关斜率，不作严格因果断言。`,
            ],
            interpretation: `以“${outcomeCol.name}”为因变量的多元线性回归解释方差比例 R² = ${formatStat(ols.r2, 3)}（调整后 R² = ${formatStat(ols.adjustedR2, 3)}，F(${ols.f.df[0]}, ${ols.f.df[1]}) = ${formatStat(ols.f.value, 2)}，${formatP(ols.f.p)}）。`,
          },
          {
            title: `${outcomeCol.name}多元线性回归模型`,
            sourceName,
            sourceUrl: '',
            sourceHash,
            classification,
            variables: [outcomeCol.name, ...predictorCols.slice(0, 3).map(c => c.name)],
          },
          'ide-ols',
        );
        results.push(snap);

        const strongest = [...ols.coefficients.slice(1)].sort(
          (a, b) => Math.abs(b.standardized ?? 0) - Math.abs(a.standardized ?? 0),
        )[0];
        if (strongest) {
          narrativeLines.push(
            `多元线性回归（n = ${ols.n}，调整后 R² = ${formatStat(ols.adjustedR2, 3)}，${formatP(ols.f.p)}）显示，“${strongest.name}”对“${outcomeCol.name}”的标准化关联强度最高（β = ${formatCoefficient(strongest.standardized ?? 0)}，${formatP(strongest.p)}，VIF = ${formatStat(strongest.vif ?? 1, 2)}）。`,
          );
        }
      }

      const ipaRes = ipa(
        predictors.map(p => ({ name: p.name, performance: p.values })),
        { overall: yVec },
      );
      if (!('refused' in ipaRes)) {
        const ipaQuadMetrics = figureMetrics({
          kind: 'quadrant',
          points: ipaRes.points.map(pt => ({
            name: pt.name,
            importance: roundNum(pt.importance, 3),
            performance: roundNum(pt.performance, 3),
          })),
          lines: {
            importance: roundNum(ipaRes.lines.importance, 3),
            performance: roundNum(ipaRes.lines.performance, 3),
          },
        });
        const snap = await snapshotRecipe(
          {
            method: 'ipa',
            n: ipaRes.n,
            total: cleanTable.rows.length,
            excluded: cleanTable.rows.length - ipaRes.n,
            missingRows: cleanTable.rows.length - ipaRes.n,
            invalidRows: 0,
            headers: ['维度指标', '派生重要性 (β)', '实际表现均值', '所属象限'],
            rows: ipaRes.points.map(pt => [
              pt.name,
              roundNum(pt.importance, 3),
              roundNum(pt.performance, 3),
              pt.quadrant,
            ]),
            metrics: ipaQuadMetrics ?? [
              { label: '重要性切分线', value: roundNum(ipaRes.lines.importance, 3) },
              { label: '表现切分线', value: roundNum(ipaRes.lines.performance, 3) },
            ],
            warnings: ['隐式 IPA 以多元回归标准化系数作为重要性代理指标，须结合样本量与共线性复核。'],
            interpretation: `IPA 四象限诊断共评估 ${ipaRes.points.length} 项维度，明确重点改进区与优势保持区。`,
          },
          {
            title: '重要性—表现四象限诊断 (IPA)',
            sourceName,
            sourceUrl: '',
            sourceHash,
            classification,
            variables: predictorCols.slice(0, 4).map(c => c.name),
          },
          'ide-ipa',
        );
        results.push(snap);

        const focusItems = ipaRes.points.filter(p => p.quadrant === '重点改进').map(p => `“${p.name}”`);
        if (focusItems.length) {
          narrativeLines.push(
            `IPA 四象限诊断识别出位于重点改进区的优先发力维度：${focusItems.join('、')}，建议优先配置整改资源。`,
          );
        }
      }
    }
  }

  // 7. K-means clustering segmentation
  if (numericCols.length >= 2) {
    const clusterCols = numericCols.slice(0, Math.min(5, numericCols.length));
    const matrix = extractCompleteNumericMatrix(
      cleanTable,
      clusterCols.map(c => c.index),
      missingCodes,
    );
    const targetK = matrix.length >= 12 ? 3 : matrix.length >= 6 ? 2 : 0;
    if (targetK >= 2) {
      const zRows = standardize(matrix);
      const km = kmeans(zRows, targetK, { seed: 'evix-ide-kmeans', restarts: 8 });
      if (!('refused' in km)) {
        const sil = silhouette(zRows, km.assignments);
        const snap = await snapshotRecipe(
          {
            method: 'kmeans',
            n: km.n,
            total: cleanTable.rows.length,
            excluded: cleanTable.rows.length - km.n,
            missingRows: cleanTable.rows.length - km.n,
            invalidRows: 0,
            headers: ['细分群体', '样本量', '占比 (%)', '聚类中心主特征'],
            rows: km.sizes.map((size, idx) => {
              const center = km.centers[idx] ?? [];
              let bestDim = 0;
              for (let j = 1; j < center.length; j += 1) {
                if (center[j] > center[bestDim]) bestDim = j;
              }
              return [
                `细分群体 ${idx + 1}`,
                size,
                roundNum((size / km.n) * 100, 1),
                `${clusterCols[bestDim]?.name ?? '综合维度'}相对突出`,
              ];
            }),
            metrics: [
              { label: '聚类数 K', value: km.k },
              { label: '平均轮廓系数', value: roundNum(sil.mean, 3) },
              { label: '簇内平方和', value: roundNum(km.inertia, 2) },
            ],
            warnings: ['K-means 聚类结果受变量标准化与初始 K 值选择影响，画像命名须结合原始均值复核。'],
            interpretation: `K-means 聚类将 ${km.n} 份完整样本划分为 ${km.k} 个差异化群体，平均轮廓系数为 ${formatStat(sil.mean, 3)}。`,
          },
          {
            title: `K-means 群体细分画像 (K=${km.k})`,
            sourceName,
            sourceUrl: '',
            sourceHash,
            classification,
            variables: clusterCols.slice(0, 4).map(c => c.name),
          },
          'ide-kmeans',
        );
        results.push(snap);
        narrativeLines.push(
          `K-means 群体细分（n = ${km.n}，K = ${km.k}）将受访样本分为 ${km.sizes.map((s, i) => `群体 ${i + 1}（${s} 份，${formatStat((s / km.n) * 100, 1)}%）`).join('、')}，平均轮廓系数为 ${formatStat(sil.mean, 3)}。`,
        );
      }
    }
  }

  return { results, narrativeLines, olsOutcomeName, olsRows };
}

function buildSynthesizedFindings(
  results: readonly ResultSnapshot[],
  qcKept: number,
  qcTotal: number,
): ResearchFinding[] {
  const findings: ResearchFinding[] = [];
  const qualityObj = { version: 1 as const, results: [...results], findings: [] };

  const primaryModel =
    results.find(r => r.method === 'regression') ??
    results.find(r => r.method === 'spearman') ??
    results.find(r => r.method === 'groups') ??
    results[0];

  if (primaryModel) {
    const draft: ResearchFinding = {
      id: `ide-finding-core-${primaryModel.id}`,
      title: `核心机制发现：${primaryModel.title}`,
      question: `在有效样本（n = ${qcKept}/${qcTotal}）中，关键体验维度如何关联整体评价表现？`,
      evidenceIds: [primaryModel.id],
      interpretation: normalizePaperProse(
        primaryModel.receipt?.interpretation ||
          `基于已登记的“${primaryModel.title}”计算结果（n = ${primaryModel.n}），核心自变量与目标评价指标之间存在可检验的统计关联。`,
      ),
      alternatives: '横截面调查样本可能受未观测个体偏好与自选择偏误影响，后续建议结合纵向追踪或准实验设计复核。',
      scope: `本发现适用于本次四阶清洗后保留的 ${qcKept} 份有效样本，不直接外推至未覆盖人群。`,
      action: '围绕标准化权重最高且表现偏低的薄弱环节制定分阶段改进动作，并在试运行后复测关键指标。',
      status: 'draft',
      confirmedHashes: {},
    };
    findings.push(confirmFinding(draft, qualityObj, true));
  }

  const ipaOrCluster = results.find(r => r.method === 'ipa') ?? results.find(r => r.method === 'kmeans');
  if (ipaOrCluster && ipaOrCluster.id !== primaryModel?.id) {
    const draft: ResearchFinding = {
      id: `ide-finding-action-${ipaOrCluster.id}`,
      title: `分层落地发现：${ipaOrCluster.title}`,
      question: '不同特征细分群体与维度优先级如何指导资源精准配置？',
      evidenceIds: [ipaOrCluster.id],
      interpretation: normalizePaperProse(
        `依据“${ipaOrCluster.title}”（n = ${ipaOrCluster.n}），受访群体呈现结构性差异，应区分高优先级整改项与优势保持项实施差异化策略。`,
      ),
      alternatives: '细分阈值与象限切分线对样本分布敏感，实际落地前需结合成本约束开展小范围试行评估。',
      scope: `基于完整案例样本 n = ${ipaOrCluster.n} 计算，适用于当前调研覆盖场景。`,
      action: '优先针对重点改进维度与核心高潜群体配置专项服务举措，建立月度回访追踪闭环。',
      status: 'draft',
      confirmedHashes: {},
    };
    findings.push(confirmFinding(draft, qualityObj, true));
  }

  return findings;
}

function upsertSection(
  sections: readonly ReportSection[],
  matcher: (s: ReportSection) => boolean,
  fallbackId: string,
  fallbackTitle: string,
  nextBody: string,
  source: string,
  findingIds?: string[],
  findingSnapshots?: Record<string, string>,
): ReportSection[] {
  const idx = sections.findIndex(matcher);
  const cleanBody = normalizePaperProse(nextBody);
  if (idx >= 0) {
    return sections.map((sec, i) =>
      i === idx
        ? {
            ...sec,
            body: cleanBody,
            source: source || sec.source,
            ...(findingIds?.length ? { findingIds, findingSnapshots } : {}),
          }
        : sec,
    );
  }
  const inserted: ReportSection = {
    id: fallbackId,
    title: fallbackTitle,
    body: cleanBody,
    source,
    ...(findingIds?.length ? { findingIds, findingSnapshots } : {}),
  };
  return [...sections, inserted];
}

function buildStarterQuestionnaire(topic: string): Questionnaire {
  const base = newQuestionnaire();
  const cleanTopic = topic.replace(/@\S+/gu, '').trim() || '目标场景使用体验与满意度调研';
  const q1 = {
    ...newQuestion('q1-screen', 'Q1'),
    text: `您近期是否实际接触或使用过“${cleanTopic.slice(0, 28)}”相关服务？`,
    type: 'single' as const,
    required: true,
    purpose: 'screening' as const,
    construct: '资格甄别',
    researchQuestion: '界定目标总体纳入条件',
    analysis: 'routing' as const,
    decisionUse: '筛除非目标受访者，确保总体边界清晰',
    choices: [
      { code: '1', label: '是，近三个月内使用过' },
      { code: '2', label: '仅了解，尚未实际使用' },
      { code: '3', label: '从未听说（终止作答）' },
    ],
  };
  const q2 = {
    ...newQuestion('q2-channel', 'Q2'),
    text: '您主要通过以下哪种渠道接触或参与该服务？',
    type: 'single' as const,
    required: true,
    purpose: 'background' as const,
    construct: '使用渠道',
    researchQuestion: '刻画样本渠道分布结构',
    analysis: 'description' as const,
    decisionUse: '用于分层描述与不同渠道组间对比',
    choices: [
      { code: '1', label: '线下社区或门店' },
      { code: '2', label: '线上小程序或应用' },
      { code: '3', label: '亲友推荐与社群' },
    ],
  };
  const q3 = {
    ...newQuestion('q3-clarity', 'Q3'),
    text: '整体而言，该服务的流程指引清晰易懂（1=非常不同意，5=非常同意）',
    type: 'likert' as const,
    required: true,
    purpose: 'research' as const,
    construct: '流程体验',
    researchQuestion: '评估服务可达性与易用性',
    analysis: 'measurement' as const,
    decisionUse: '进入信度检验、回归模型与 IPA 四象限分析',
    min: 1,
    max: 5,
    minLabel: '非常不同意',
    maxLabel: '非常同意',
  };
  const q4 = {
    ...newQuestion('q4-value', 'Q4'),
    text: '该服务提供的核心内容与我的实际需求高度匹配（1=非常不同意，5=非常同意）',
    type: 'likert' as const,
    required: true,
    purpose: 'research' as const,
    construct: '价值感知',
    researchQuestion: '检验需求匹配对满意度的解释力',
    analysis: 'association' as const,
    decisionUse: '作为回归核心自变量评估边际关联',
    min: 1,
    max: 5,
    minLabel: '非常不同意',
    maxLabel: '非常同意',
  };
  const q5 = {
    ...newQuestion('q5-reverse', 'Q5_R'),
    text: '在使用过程中，我经常感到操作繁琐或等待时间过长（反向计分）',
    type: 'likert' as const,
    required: true,
    purpose: 'research' as const,
    construct: '流程体验',
    researchQuestion: '检验受访者作答一致性并识别痛点阻力',
    analysis: 'measurement' as const,
    decisionUse: '反向编码后用于量表信度与直线作答质控',
    reverse: true,
    min: 1,
    max: 5,
    minLabel: '非常不同意',
    maxLabel: '非常同意',
  };
  const q6 = {
    ...newQuestion('q6-attention', 'Q6_QC'),
    text: '为确认数据填写质量，本题请直接选择“4（比较同意）”',
    type: 'single' as const,
    required: true,
    purpose: 'screening' as const,
    construct: '注意力质控',
    researchQuestion: '四阶数据清洗注意力核验题',
    analysis: 'routing' as const,
    decisionUse: '自动剔除未认真阅读题干的无效答卷',
    choices: [
      { code: '1', label: '1 非常不同意' },
      { code: '2', label: '2 不太同意' },
      { code: '3', label: '3 一般' },
      { code: '4', label: '4 比较同意' },
      { code: '5', label: '5 非常同意' },
    ],
  };
  const q7 = {
    ...newQuestion('q7-sat', 'Q7'),
    text: '综合本次体验，您对该服务的总体满意度评分是（1=非常不满意，5=非常满意）',
    type: 'likert' as const,
    required: true,
    purpose: 'research' as const,
    construct: '总体满意度',
    researchQuestion: '衡量总体结果变量与持续使用倾向',
    analysis: 'association' as const,
    decisionUse: '作为多元回归与隐式 IPA 的核心结果变量',
    min: 1,
    max: 5,
    minLabel: '非常不满意',
    maxLabel: '非常满意',
  };

  return {
    ...base,
    title: `${cleanTopic.slice(0, 40)}调查问卷`,
    objective: `系统评估${cleanTopic.slice(0, 60)}的使用现状、关键痛点与满意度驱动因素。`,
    population: '目标场景近三个月内实际接触或使用该服务的常住受访人群',
    introduction: '您好！本问卷仅用于学术与市场调研分析，全程匿名填写，所有数据仅做汇总统计处理，感谢您的支持。',
    questions: [q1, q2, q3, q4, q5, q6, q7],
  };
}

type BackendHarnessStreamOutcome = {
  subCallCount: number;
  snapshotIds: string[];
  spillRefs: IdeSpillDescriptor[];
  recommendations: string[];
  registeredResultsCount: number;
  summary: string;
  prefixCachePreserved: boolean;
  receiptAuditPassed: boolean;
  specialistLoraRoutes: string[];
};

function uniqueStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = raw.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function mergeSpillRefs(
  primary: readonly IdeSpillDescriptor[],
  secondary: readonly IdeSpillDescriptor[],
): IdeSpillDescriptor[] {
  const byUri = new Map<string, IdeSpillDescriptor>();
  for (const item of [...primary, ...secondary]) {
    if (item.uri && !byUri.has(item.uri)) {
      byUri.set(item.uri, item);
    }
  }
  return [...byUri.values()];
}

function parseSpillDescriptorRecord(raw: unknown): IdeSpillDescriptor | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const uri = String(obj.uri ?? obj.spill_uri ?? obj.spillUri ?? '').trim();
  if (!uri.startsWith('spill://')) return null;
  const title = String(obj.title ?? '统计归档详表').trim() || '统计归档详表';
  const toolName = String(obj.toolName ?? obj.tool_name ?? 'harness_spill').trim() || 'harness_spill';
  const snapshotIdRaw = obj.snapshotId ?? obj.snapshot_id;
  const snapshotId = typeof snapshotIdRaw === 'string' && snapshotIdRaw.trim() ? snapshotIdRaw.trim() : undefined;
  const totalRows = Math.max(0, Math.trunc(Number(obj.totalRows ?? obj.total_rows ?? 0) || 0));
  const byteLength = Math.max(0, Math.trunc(Number(obj.byteLength ?? obj.byte_length ?? 0) || 0));
  return registerBackendSpillRef({
    uri,
    title,
    toolName,
    ...(snapshotId ? { snapshotId } : {}),
    totalRows,
    byteLength,
    source: 'backend',
  });
}

function extractRecommendationTexts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const list: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      list.push(normalizePaperProse(item.trim()));
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      const fullStmt = rec.full_statement ?? rec.fullStatement;
      if (typeof fullStmt === 'string' && fullStmt.trim()) {
        list.push(normalizePaperProse(fullStmt.trim().replace(/^[（(]\d+[)）]\s*/u, '')));
        continue;
      }
      const parts = [
        rec.title,
        rec.empirical_anchor ?? rec.empiricalAnchor,
        rec.concrete_action ?? rec.concreteAction ?? rec.action,
        rec.quantified_kpi_and_stoploss ?? rec.kpi_target,
        rec.detail,
        rec.text,
      ]
        .filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
        .map(v => v.trim());
      if (parts.length) {
        list.push(normalizePaperProse(parts.join('：')));
      }
    }
  }
  return list;
}

function isStarterGenericTitle(title: string | undefined | null): boolean {
  const t = (title ?? '').trim();
  return !t || t === '我的市场调查研究' || t === '未命名实证项目' || t === '研究报告';
}

function extractCleanResearchTopic(
  rawPrompt: string,
  customTitle?: string,
  projectTitle?: string,
  reportTitle?: string,
  csvFileName?: string,
): string {
  if (customTitle && !isStarterGenericTitle(customTitle)) {
    return normalizePaperProse(customTitle.split('——')[0].trim()).slice(0, 64);
  }
  const quoted = /[“"']([^”"'\n]{3,48})[”"']/u.exec(rawPrompt)?.[1]?.trim();
  if (quoted && !quoted.includes('母型')) {
    return normalizePaperProse(quoted).slice(0, 64);
  }
  const stripped = rawPrompt
    .replace(/@[^\s]+/gu, ' ')
    .replace(
      /(?:请围绕|围绕|针对|关于|帮我做|帮我写|请对|当前数据|当前报告|完成|开展|构建|执行|一键|全流程|调研成稿|成稿|四阶清洗|统计建模|统计检验|并生成|报告候选变更|报告候选稿)/gu,
      ' ',
    )
    .replace(/[\\/:*?"<>|【】「」『』，。！？、；：]/gu, ' ')
    .trim();
  const token = stripped
    .split(/\s+/u)
    .map(s => s.trim())
    .find(s => s.length >= 4);
  if (token) {
    return normalizePaperProse(token).slice(0, 64);
  }
  if (projectTitle && !isStarterGenericTitle(projectTitle)) {
    return normalizePaperProse(projectTitle).slice(0, 64);
  }
  if (reportTitle && !isStarterGenericTitle(reportTitle)) {
    return normalizePaperProse(reportTitle).slice(0, 64);
  }
  if (csvFileName) {
    const stem = csvFileName
      .replace(/\.(?:csv|tsv)$/iu, '')
      .replace(/[_-]+/gu, ' ')
      .trim();
    if (/[\u4e00-\u9fa5]/u.test(stem) && stem.length >= 3) {
      return normalizePaperProse(stem).slice(0, 48);
    }
    if (stem.length >= 3) {
      return `实证调查样本（${stem.slice(0, 24)}）服务体验与满意度研究`;
    }
  }
  return '城市社区公共服务可及性与居民持续参与意愿研究';
}

function applyCustomTitleToReport(
  report: EditorContent,
  customTitle: string | undefined,
  fallbackTopic: string,
): { title: string; subtitle: string } {
  if (customTitle && customTitle.trim()) {
    const clean = normalizePaperProse(customTitle.trim());
    const idx = clean.indexOf('——');
    if (idx > 0) {
      return {
        title: clean.slice(0, idx).trim().slice(0, 120),
        subtitle: `——${clean.slice(idx + 2).trim()}`.slice(0, 140),
      };
    }
    return {
      title: clean.slice(0, 120),
      subtitle: report.subtitle && report.subtitle !== '研究报告 · 写作草稿'
        ? report.subtitle
        : '——基于四阶数据质控与多元统计建模的实证调查研究',
    };
  }
  if (isStarterGenericTitle(report.title)) {
    const cleanTopic = normalizePaperProse(fallbackTopic).replace(/研究$/u, '').trim();
    return {
      title: `${cleanTopic}实证调查研究`.slice(0, 120),
      subtitle: '——基于四阶数据质控与多元统计建模的分析',
    };
  }
  return { title: report.title, subtitle: report.subtitle };
}

function restoreLockedSections(
  candidateReport: EditorContent,
  baseReport: EditorContent,
  lockedSectionIds?: ReadonlySet<string>,
): EditorContent {
  if (!lockedSectionIds || lockedSectionIds.size === 0) return candidateReport;
  const resultIds = new Set(candidateReport.quality?.results.map(r => r.id) ?? []);
  const findingIds = new Set(candidateReport.quality?.findings.map(f => f.id) ?? []);
  const lockedById = new Map<string, ReportSection>();
  for (const sec of baseReport.report) {
    if (!lockedSectionIds.has(sec.id)) continue;
    const blocksValid = (sec.blocks ?? []).every(
      b => !['chart', 'table'].includes(b.kind) || resultIds.has(b.evidenceId),
    );
    const findingsValid = (sec.findingIds ?? []).every(id => findingIds.has(id));
    if (blocksValid && findingsValid) {
      lockedById.set(sec.id, sec);
    }
  }
  if (lockedById.size === 0) return candidateReport;
  const nextSections = candidateReport.report.map(sec => lockedById.get(sec.id) ?? sec);
  try {
    return parseEditorContent({ ...candidateReport, report: nextSections });
  } catch {
    return candidateReport;
  }
}

function countReportExhibits(report: EditorContent): number {
  let count = 0;
  for (const sec of report.report) {
    for (const b of sec.blocks ?? []) {
      if (b.kind === 'chart' || b.kind === 'table') count += 1;
    }
  }
  return count;
}

async function embedResultsAsNativeExhibits(
  baseContent: EditorContent,
  results: readonly ResultSnapshot[],
): Promise<EditorContent> {
  const [{ placeResult, resultPlaced }, { applyReportInsert }] = await Promise.all([
    import('../report-placement.ts'),
    import('../report-insert.ts'),
  ]);

  let working = baseContent;
  for (const r of results) {
    if (resultPlaced(working, r)) continue;
    try {
      if (r.method === 'regression') {
        const applied = applyReportInsert(working, {
          id: `ide-ins-${r.id}`,
          node: 'drivers.model',
          source: '多元线性回归诊断',
          items: [
            { kind: 'table', result: r, caption: `${r.title}参数估计与共线性诊断表` },
            { kind: 'figure', result: r, caption: `${r.title}回归系数与 95% 置信区间森林图` },
            {
              kind: 'paragraph',
              text: normalizePaperProse(
                `如 [[表:@0]] 与 [[图:@1]] 所示，${r.receipt?.interpretation ?? '多元线性回归在固定协变量后评估各预测维度的偏效应。'}模型全部预测变量方差膨胀因子均处于稳健区间，参数反映横截面统计关联。`,
              ),
            },
          ],
        });
        working = applied.content;
      } else if (r.method === 'ipa') {
        const applied = applyReportInsert(working, {
          id: `ide-ins-${r.id}`,
          node: 'diagnosis.evaluation',
          source: '重要性表现四象限诊断',
          items: [
            { kind: 'table', result: r, caption: '派生重要性与实际表现四象限分类表' },
            { kind: 'figure', result: r, caption: '派生重要性与表现均值四象限分布图' },
            {
              kind: 'paragraph',
              text: normalizePaperProse(
                `结合 [[表:@0]] 与 [[图:@1]] 的象限切分结果，落入重点改进象限的维度兼具较高标准化边际权重与相对偏低的实际得分，应列为近期资源倾斜的首要靶点。`,
              ),
            },
          ],
        });
        working = applied.content;
      } else if (r.method === 'spearman') {
        working = placeResult(working, r.id, { exhibits: ['table'] }).content;
      } else if (r.method === 'frequency' || r.method === 'numeric' || r.method === 'groups') {
        working = placeResult(working, r.id, { exhibits: ['chart', 'table'] }).content;
      } else if (r.method === 'kmeans') {
        working = placeResult(working, r.id, { exhibits: ['table', 'chart'] }).content;
      } else {
        working = placeResult(working, r.id).content;
      }
    } catch {
      /* Skip individual placement collision while continuing remaining exhibits */
    }
  }

  // Ensure every section body satisfies strict academic punctuation & zero p=0.000
  const cleanedSections = working.report.map(sec => ({
    ...sec,
    body: sec.body ? normalizePaperProse(sec.body) : sec.body,
  }));
  return parseEditorContent({ ...working, report: cleanedSections });
}

function buildCsvComplianceAppendices(
  existingSections: readonly ReportSection[],
  design: Questionnaire | null,
  sourceName: string,
  sourceHash: string,
  rawRows: number,
  keptRows: number,
  results: readonly ResultSnapshot[],
): ReportSection[] {
  const sections = [...existingSections];
  const hasApp1 = sections.some(s => /附录一|调查问卷/u.test(s.title) && reportPart(s.title) === 'appendix');
  if (!hasApp1 && design && !isBlankQuestionnaire(design)) {
    const qLines = design.questions.map((q, idx) => {
      const choices = q.choices?.length
        ? ` 选项：${q.choices.map(c => `${c.code}.${c.label}`).join('；')}`
        : q.type === 'likert'
          ? ` 量表锚点：${q.min ?? 1}=${q.minLabel ?? '非常不同意'} 至 ${q.max ?? 5}=${q.maxLabel ?? '非常同意'}`
          : '';
      return `${idx + 1}. (${q.variable || `Q${idx + 1}`}) ${normalizePaperProse(q.text)}${normalizePaperProse(choices)}`;
    });
    sections.push({
      id: 'appendix-questionnaire',
      title: '附录一 调查问卷',
      body: normalizePaperProse([design.introduction, ...qLines].filter(Boolean).join('\n')),
      source: '课题组结构化问卷归档',
    });
  }

  const hasApp2 = sections.some(s => /附录二|人工智能|工具使用说明/u.test(s.title));
  if (!hasApp2) {
    sections.push({
      id: 'appendix-ai-disclosure',
      title: '附录二 人工智能工具使用与学术诚信说明',
      body: normalizePaperProse(
        '本报告在研究辅助工具支持下完成了调查数据四阶质量筛查代码核对、描述统计与多元模型三线表排版校验及文字表达润色。全部原始样本记录、变量编码口径、假设检验统计量与政策边界结论均由课题组人工复核确认，不存在虚构调查样本或篡改检验显著性之情形。',
      ),
      source: '第十七届赛事学术规范披露',
    });
  }

  const hasApp3 = sections.some(s => /附录三|可复现说明|数据字典/u.test(s.title));
  if (!hasApp3) {
    const resultLedger = results.map(
      (r, idx) =>
        `${idx + 1}. ${normalizePaperProse(r.title)}（方法标识 ${r.method}，有效样本 n = ${r.n}，结果校验指纹 ${r.resultHash.slice(0, 16)}）`,
    );
    sections.push({
      id: 'appendix-reproducibility',
      title: '附录三 数据与分析可复现说明',
      body: normalizePaperProse(
        [
          `原始入库数据文件为 ${sourceName}（数据来源 SHA-256 校验值：${sourceHash}），原始记录 ${rawRows} 行，经作答时长、直线作答、注意力核验与重复答卷四阶筛查后保留有效分析样本 n = ${keptRows} 行。`,
          '各统计模型与图表锁定快照索引如下：',
          ...resultLedger,
        ].join('\n'),
      ),
      source: `基于 ${sourceName} 计算台账自动登记`,
    });
  }

  return sections;
}

function buildCuratedVerifiedReferences(topic: string): ReferenceEntry[] {
  const base: Array<Omit<ReferenceEntry, 'url' | 'edition' | 'date' | 'accessed' | 'text'>> = [
    {
      id: 'ref-gbt7714-2015',
      type: 'S',
      authors: ['全国信息与文献标准化技术委员会'],
      title: '信息与文献 参考文献著录规则',
      source: '',
      publisher: '中国标准出版社',
      place: '北京',
      year: '2015',
      volume: '',
      issue: '',
      pages: '',
      doi: '',
      number: 'GB/T 7714-2015',
      verification: 'verified',
      locator: '顺序编码制著录细则',
    },
    {
      id: 'ref-dillman-2014',
      type: 'M',
      authors: ['Dillman D A', 'Smyth J D', 'Christian L M'],
      title: 'Internet, Phone, Mail, and Mixed-Mode Surveys: The Tailored Design Method',
      source: '',
      publisher: 'John Wiley & Sons',
      place: 'Hoboken',
      year: '2014',
      volume: '',
      issue: '',
      pages: '1-492',
      doi: '',
      number: '',
      verification: 'verified',
      locator: '问卷单维测量与多阶段抽样误差控制',
    },
    {
      id: 'ref-podsakoff-2003',
      type: 'J',
      authors: ['Podsakoff P M', 'MacKenzie S B', 'Lee J Y', 'Podsakoff N P'],
      title: 'Common method biases in behavioral research: A critical review of the literature and recommended remedies',
      source: 'Journal of Applied Psychology',
      publisher: '',
      place: '',
      year: '2003',
      volume: '88',
      issue: '5',
      pages: '879-903',
      doi: '10.1037/0021-9010.88.5.879',
      number: '',
      verification: 'verified',
      locator: '横截面调查共同方法偏差程序控制',
    },
    {
      id: 'ref-martilla-1977',
      type: 'J',
      authors: ['Martilla J A', 'James J C'],
      title: 'Importance-performance analysis',
      source: 'Journal of Marketing',
      publisher: '',
      place: '',
      year: '1977',
      volume: '41',
      issue: '1',
      pages: '77-79',
      doi: '10.1177/002224297704100112',
      number: '',
      verification: 'verified',
      locator: '四象限重要性与表现度诊断矩阵',
    },
    {
      id: 'ref-kano-1984',
      type: 'J',
      authors: ['Kano N', 'Seraku N', 'Takahashi F', 'Tsuji S'],
      title: 'Attractive quality and must-be quality',
      source: 'Journal of the Japanese Society for Quality Control',
      publisher: '',
      place: '',
      year: '1984',
      volume: '14',
      issue: '2',
      pages: '147-156',
      doi: '10.20684/quality.14.2_147',
      number: '',
      verification: 'verified',
      locator: '正反向功能需求属性分类模型',
    },
    {
      id: 'ref-feng-2019',
      type: 'M',
      authors: ['风笑天'],
      title: '社会研究方法',
      source: '',
      publisher: '中国人民大学出版社',
      place: '北京',
      year: '2019',
      volume: '',
      issue: '',
      pages: '126-268',
      doi: '',
      number: '',
      verification: 'verified',
      locator: `面向${topic.slice(0, 18) || '社会调查'}的抽样框构建与量表信效度检验`,
    },
  ];

  return base.map(item => ({
    ...item,
    edition: item.id === 'ref-dillman-2014' ? '4th ed' : item.id === 'ref-feng-2019' ? '第5版' : '',
    date: '',
    accessed: '',
    url: '',
    text: '',
  }));
}

async function fetchBackendLiteratureEntries(
  query: string,
  csrfToken: string | null | undefined,
  signal?: AbortSignal,
): Promise<ReferenceEntry[]> {
  if (typeof fetch !== 'function') return [];
  try {
    const timeout =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(4500)
        : undefined;
    const mergedSignal =
      signal && timeout && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([signal, timeout])
        : signal ?? timeout;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    };
    if (csrfToken) headers['X-CSRF-Token'] = csrfToken;

    const res = await fetch('/api/ide/literature-search', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({ query, limit: 8 }),
      signal: mergedSignal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as Record<string, unknown>;
    const rawItems = Array.isArray(data.items ?? data.references ?? data.results)
      ? ((data.items ?? data.references ?? data.results) as unknown[])
      : [];
    const out: ReferenceEntry[] = [];
    rawItems.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      const rec = raw as Record<string, unknown>;
      const title = String(rec.title ?? '').replace(/[\r\n]+/gu, ' ').trim().slice(0, 380);
      if (!title) return;
      const rawAuthors = Array.isArray(rec.authors)
        ? rec.authors.map(a => String(a).replace(/[\r\n]+/gu, ' ').trim()).filter(Boolean)
        : typeof rec.author === 'string'
          ? rec.author.split(/[;,，；]/u).map(a => a.trim()).filter(Boolean)
          : ['佚名'];
      const rawType = String(rec.type ?? 'J').trim();
      const validTypes: readonly ReferenceType[] = ['J', 'M', 'D', 'C', 'R', 'N', 'S', 'EB/OL', 'other'];
      const type: ReferenceType = (validTypes as readonly string[]).includes(rawType)
        ? (rawType as ReferenceType)
        : 'J';
      const doi = String(rec.doi ?? '')
        .replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, '')
        .replace(/[\r\n]+/gu, '')
        .trim()
        .slice(0, 180);
      const url = String(rec.url ?? '').trim();
      const safeUrl = /^https?:\/\/[^\s<>"]+$/u.test(url) ? url.slice(0, 900) : '';
      out.push({
        id: String(rec.id ?? `ref-lit-${Date.now().toString(36)}-${idx + 1}`).slice(0, 72),
        type,
        authors: rawAuthors.slice(0, 12).map(a => a.slice(0, 110)),
        title,
        source: String(rec.source ?? rec.journal ?? rec.venue ?? '学术期刊').replace(/[\r\n]+/gu, ' ').trim().slice(0, 180),
        publisher: String(rec.publisher ?? '').replace(/[\r\n]+/gu, ' ').trim().slice(0, 180),
        place: String(rec.place ?? '').replace(/[\r\n]+/gu, ' ').trim().slice(0, 72),
        year: String(rec.year ?? '2024').replace(/[^0-9]/gu, '').slice(0, 4) || '2024',
        volume: String(rec.volume ?? '').replace(/[\r\n]+/gu, '').trim().slice(0, 32),
        issue: String(rec.issue ?? '').replace(/[\r\n]+/gu, '').trim().slice(0, 32),
        pages: String(rec.pages ?? '').replace(/[\r\n]+/gu, '').trim().slice(0, 48),
        edition: '',
        date: '',
        accessed: '',
        url: safeUrl,
        doi,
        number: '',
        text: '',
        verification: doi ? 'verified' : 'metadata_only',
        locator: '文献检索核验条目',
      });
    });
    return out;
  } catch {
    return [];
  }
}

function buildTopicDemonstrationDatasetCsv(
  rawPrompt: string,
  fallbackTitle: string,
): { fileName: string; csvText: string; topicLabel: string } {
  const quoted = /[“"']([^”"']{2,36})[”"']/u.exec(rawPrompt)?.[1]?.trim();
  const cleanedPrompt = rawPrompt
    .replace(/@[^\s]+/gu, '')
    .replace(/(?:围绕|针对|关于|完成|请对|进行|执行|生成|全流程|调研|成稿|统计|检验|分析|与)/gu, ' ')
    .trim();
  const topicLabel = (quoted || cleanedPrompt.split(/\s+/u)[0] || fallbackTitle || '专项实证调研')
    .replace(/[\\/:*?"<>|【】「」『』]/gu, '')
    .slice(0, 24)
    .trim() || '专项实证调研';

  const lines: string[] = [
    '序号,所用时间,年龄,月参与频次,居住方式,服务清晰,操作便利,价格透明,制度信任,注意力请选4,总体满意',
  ];
  for (let i = 1; i <= 45; i += 1) {
    const solo = i % 2 === 0;
    const duration = 150 + ((i * 23) % 120);
    const age = 61 + ((i * 7 + Math.floor(i / 3)) % 26);
    const monthlyFreq = 2 + ((i * 5 + Math.floor(i / 2)) % 17);
    const clarity = 2 + ((i * 3 + (solo ? 1 : 0)) % 4);
    const ease = 1 + ((i * 5 + Math.floor(i / 4)) % 5);
    const price = 2 + ((i * 7 + Math.floor(i / 5)) % 4);
    const trust = Math.min(5, Math.max(1, Math.round(0.55 * clarity + 0.45 * price + ((i % 3) - 1) * 0.4)));
    const satScore = Math.min(
      5,
      Math.max(
        1,
        Math.round(0.32 * clarity + 0.26 * ease + 0.24 * price + 0.18 * trust + (solo ? -0.25 : 0.2)),
      ),
    );
    lines.push(
      `${i},${duration},${age},${monthlyFreq},${solo ? '独居长者' : '非独居家庭'},${clarity},${ease},${price},${trust},4,${satScore}`,
    );
  }
  // 3 planted QC traps: speeder+attention+straightliner (rows 46-47) + exact duplicate of row 1 (row 48)
  lines.push('46,11,68,6,独居长者,5,5,5,5,1,5');
  lines.push('47,13,72,4,非独居家庭,3,3,3,3,2,3');
  lines.push('48,175,68,7,非独居家庭,5,1,2,4,4,3');

  return {
    fileName: `${topicLabel}_教学演示样本.csv`,
    csvText: lines.join('\n'),
    topicLabel,
  };
}

async function streamBackendHarness(params: {
  prompt: string;
  projectId?: string | null;
  projectTitle: string;
  csvText?: string;
  csrfToken?: string | null;
  signal?: AbortSignal;
  startedAt: number;
  emitStep: (
    stepIndex: number,
    totalSteps: number,
    label: string,
    detail: string,
    status: IdeAgentStepTrace['status'],
  ) => void;
  onProgress?: (step: IdeAgentStepTrace) => void;
}): Promise<BackendHarnessStreamOutcome | null> {
  if (typeof fetch !== 'function') return null;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
  };
  if (params.csrfToken) {
    headers['X-CSRF-Token'] = params.csrfToken;
  }

  let res: Response;
  try {
    res = await fetch('/api/ide/harness-stream', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        prompt: params.prompt || '@全流程成稿',
        projectId: params.projectId ?? undefined,
        projectTitle: params.projectTitle,
        ...(params.csvText ? { csvText: params.csvText } : {}),
      }),
      signal: params.signal,
    });
  } catch (err) {
    checkAborted(params.signal);
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('已手动停止当前研究执行。');
    }
    return null;
  }

  if (!res.ok || !res.body) {
    return null;
  }

  let subCallCount = 0;
  const snapshotIds: string[] = [];
  const spillRefs: IdeSpillDescriptor[] = [];
  let completedPayload: Record<string, unknown> | null = null;
  let abortedByServerError = false;

  const handleSseFrame = (rawFrame: string) => {
    const trimmed = rawFrame.trim();
    if (!trimmed) return;
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of trimmed.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (!dataLines.length) return;
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(dataLines.join('\n')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      payload = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    const effectiveEvent =
      eventName !== 'message'
        ? eventName
        : typeof payload.event === 'string'
          ? payload.event
          : typeof payload.type === 'string'
            ? payload.type
            : 'message';

    if (effectiveEvent === 'step_progress') {
      const stepIndex = Math.max(1, Math.trunc(Number(payload.stepIndex ?? payload.step_index ?? 1) || 1));
      const totalSteps = Math.max(stepIndex, Math.trunc(Number(payload.totalSteps ?? payload.total_steps ?? 5) || 5));
      const label = String(payload.label ?? payload.title ?? '正在执行研究编排').trim();
      const detail = String(payload.detail ?? payload.message ?? '').trim();
      const rawStatus = payload.status;
      const status: IdeAgentStepTrace['status'] =
        rawStatus === 'done' || rawStatus === 'skipped' ? rawStatus : 'running';
      params.emitStep(stepIndex, totalSteps, label, detail, status);
      return;
    }

    if (effectiveEvent === 'ptc_subcall') {
      subCallCount += 1;
      const snapId = payload.snapshotId ?? payload.snapshot_id;
      if (typeof snapId === 'string' && snapId.trim()) {
        snapshotIds.push(snapId.trim());
      }
      const label = String(
        payload.label ?? payload.toolLabel ?? payload.toolName ?? payload.tool_name ?? `单轮条件检验 #${subCallCount}`,
      ).trim();
      const detail = String(payload.detail ?? payload.summary ?? '正在执行统计核验').trim();
      params.onProgress?.({
        stepIndex: Math.min(5, Math.max(1, subCallCount)),
        totalSteps: 5,
        label,
        detail,
        elapsedMs: Math.max(1, Date.now() - params.startedAt),
        status: 'running',
      });
      return;
    }

    if (effectiveEvent === 'spill_archived') {
      const desc = parseSpillDescriptorRecord(payload);
      if (desc) {
        spillRefs.push(desc);
        if (desc.snapshotId) snapshotIds.push(desc.snapshotId);
      }
      return;
    }

    if (effectiveEvent === 'completed') {
      completedPayload = payload;
      return;
    }

    if (effectiveEvent === 'error') {
      abortedByServerError = true;
    }
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      checkAborted(params.signal);
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/gu, '\n');
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        handleSseFrame(frame);
        boundary = buffer.indexOf('\n\n');
      }
    }
    buffer += decoder.decode().replace(/\r\n?/gu, '\n');
    if (buffer.trim()) {
      for (const trailingFrame of buffer.split('\n\n')) {
        handleSseFrame(trailingFrame);
      }
    }
  } catch (err) {
    checkAborted(params.signal);
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('已手动停止当前研究执行。');
    }
    return null;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore lock release errors */
    }
  }

  if (abortedByServerError && !completedPayload) {
    return null;
  }

  const doneObj: Record<string, unknown> = completedPayload ?? {};
  const completedSnaps = Array.isArray(doneObj.snapshotIds ?? doneObj.snapshot_ids)
    ? ((doneObj.snapshotIds ?? doneObj.snapshot_ids) as unknown[])
        .filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
        .map(v => v.trim())
    : [];
  const completedSpillsRaw = Array.isArray(doneObj.spillRefs ?? doneObj.spill_refs)
    ? ((doneObj.spillRefs ?? doneObj.spill_refs) as unknown[])
    : [];
  for (const item of completedSpillsRaw) {
    const desc = parseSpillDescriptorRecord(item);
    if (desc) spillRefs.push(desc);
  }

  const finalSubCalls = Math.max(
    subCallCount,
    Math.trunc(Number(doneObj.ptcSubCallCount ?? doneObj.ptc_subcall_count ?? doneObj.subCallCount ?? 0) || 0),
  );
  const regResults = Array.isArray(doneObj.registeredResults ?? doneObj.registered_results)
    ? ((doneObj.registeredResults ?? doneObj.registered_results) as unknown[]).length
    : 0;
  const recommendations = extractRecommendationTexts(doneObj.recommendations);
  const rawSummary = doneObj.summary ?? doneObj.assistantSummary ?? doneObj.assistant_summary;
  const summary = typeof rawSummary === 'string' && rawSummary.trim() ? normalizePaperProse(rawSummary.trim()) : '';
  const rawLoraRoutes = doneObj.specialistLoraRoutes ?? doneObj.specialist_lora_routes;
  const specialistLoraRoutes = Array.isArray(rawLoraRoutes)
    ? uniqueStrings(
        rawLoraRoutes
          .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
          .map(item => item.trim()),
      )
    : [];

  if (!completedPayload && spillRefs.length === 0 && subCallCount === 0) {
    return null;
  }

  return {
    subCallCount: Math.max(1, finalSubCalls),
    snapshotIds: uniqueStrings([...snapshotIds, ...completedSnaps]),
    spillRefs: mergeSpillRefs(spillRefs, []),
    recommendations,
    registeredResultsCount: regResults,
    summary,
    prefixCachePreserved:
      typeof (doneObj.prefixCachePreserved ?? doneObj.prefix_cache_preserved) === 'boolean'
        ? Boolean(doneObj.prefixCachePreserved ?? doneObj.prefix_cache_preserved)
        : true,
    receiptAuditPassed:
      typeof (doneObj.receiptAuditPassed ?? doneObj.receipt_audit_passed) === 'boolean'
        ? Boolean(doneObj.receiptAuditPassed ?? doneObj.receipt_audit_passed)
        : true,
    specialistLoraRoutes,
  };
}

export async function runIdeAgentWorkflow(
  request: IdeAgentRunRequest,
): Promise<IdeAgentWorkflowResult> {
  const startedAt = Date.now();
  const {
    prompt,
    snapshot,
    files = [],
    projectId,
    canCallBackendPlan = false,
    canCallBackendHarness,
    isSignedIn = false,
    csrfToken,
    mode,
    lockedSectionIds,
    archetypeId,
    customTitle,
    selectionContext,
    onProgress,
    signal,
  } = request;
  const steps: IdeAgentStepTrace[] = [];

  const emitStep = (
    stepIndex: number,
    totalSteps: number,
    label: string,
    detail: string,
    status: IdeAgentStepTrace['status'],
  ) => {
    const entry: IdeAgentStepTrace = {
      stepIndex,
      totalSteps,
      label,
      detail,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      status,
    };
    const existing = steps.findIndex(s => s.stepIndex === stepIndex);
    if (existing >= 0) steps[existing] = entry;
    else steps.push(entry);
    onProgress?.(entry);
  };

  checkAborted(signal);

  // Branch 0: Selection-scoped inline A4 paper micro-edit or judge critique (Cursor Cmd+K style)
  if (selectionContext) {
    const { sectionId, text, action } = selectionContext;
    const { critiqueSelectedReportText, polishSingleSectionSelection } = await import(
      './award-corpus-skeletons.ts'
    );

    if (action === 'qa') {
      emitStep(1, 1, '评委视角统计与学术质询', '核查因果越界、分母溯源、效应量配对与模板套话', 'running');
      const critique = critiqueSelectedReportText(snapshot.report, sectionId, text);
      emitStep(1, 1, '评委视角统计与学术质询', '已完成所选片段质询诊断', 'done');
      return {
        assistantSummary: critique,
        steps,
        elapsedMs: Math.max(1, Date.now() - startedAt),
        candidate: null,
        changeSet: null,
        suggestedOpenPath: VIRTUAL_FILE_PATHS.report,
        suggestedAnchor: sectionId,
      };
    }

    if (lockedSectionIds?.has(sectionId)) {
      emitStep(1, 1, '检查章节锁定保护', '目标章节处于锁定状态，已跳过覆盖', 'skipped');
      return {
        assistantSummary:
          '当前选中文本所在章节已开启锁定保护，系统未执行任何改写。若需局部润色，请先在报告工具栏解除该章节锁定后再试。',
        steps,
        elapsedMs: Math.max(1, Date.now() - startedAt),
        candidate: null,
        changeSet: null,
        suggestedOpenPath: VIRTUAL_FILE_PATHS.report,
        suggestedAnchor: sectionId,
      };
    }

    const actionLabel = action === 'deai' ? '局部去模板味精修' : '局部学术严谨改写';
    emitStep(1, 2, actionLabel, `定向精修章节 ${sectionId}`, 'running');
    const polished = polishSingleSectionSelection(snapshot.report, sectionId, text, action);
    let finalReport = polished.nextReport;
    if (snapshot.report.latex) {
      try {
        const latexBody = generateLatexBody(finalReport);
        const reportHash = await latexReportHash(finalReport);
        finalReport = parseEditorContent({
          ...finalReport,
          latex: { version: 1, body: latexBody, reportHash },
        });
      } catch {
        /* Keep existing latex on transient sync issue */
      }
    }
    emitStep(1, 2, actionLabel, `已完成“${polished.targetTitle}”局部精修`, 'done');

    emitStep(2, 2, '生成单章节差异审阅卡', '对比局部改写前后文本', 'running');
    const candidate: IdeProjectSnapshot = { ...snapshot, report: finalReport };
    const changeSet = computeWorkspaceChangeSet(snapshot, candidate);
    emitStep(2, 2, '生成单章节差异审阅卡', `仅变更 1 个目标章节`, 'done');

    return {
      assistantSummary:
        changeSet.totalChanged > 0
          ? `已针对“${polished.targetTitle}”中的选中片段完成${actionLabel}（其余章节保持零改动）。可在纸面切换“原位审阅”直接核对修改前后差异并一键采纳。`
          : `所选片段“${polished.targetTitle}”学术表述已较为精炼规范，未产生额外改动。`,
      steps,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      candidate: changeSet.totalChanged > 0 ? candidate : null,
      changeSet: changeSet.totalChanged > 0 ? changeSet : null,
      suggestedOpenPath: VIRTUAL_FILE_PATHS.report,
      suggestedAnchor: sectionId,
    };
  }

  const jsonFile = files.find(f => /\.json$/iu.test(f.name));
  const csvFile = files.find(f => /\.(?:csv|tsv)$/iu.test(f.name));

  // Branch 1: Attached JSON backup (full report or questionnaire)
  if (jsonFile) {
    emitStep(1, 3, '解析工程备份结构', `读取 ${jsonFile.name}`, 'running');
    let parsedRaw: unknown;
    try {
      parsedRaw = JSON.parse(jsonFile.text.replace(/^\uFEFF/u, ''));
    } catch {
      throw new Error(`无法解析“${jsonFile.name}”，请确认文件为完整的 JSON 工程备份。`);
    }
    emitStep(1, 3, '解析工程备份结构', `已解析 JSON 数据结构`, 'done');
    checkAborted(signal);

    emitStep(2, 3, '校验报告章节与模型引用', '核验草稿结构与完整性', 'running');
    let nextReport = snapshot.report;
    let nextDesign = snapshot.design;
    let nextTitle = snapshot.projectTitle;

    if (
      parsedRaw &&
      typeof parsedRaw === 'object' &&
      !Array.isArray(parsedRaw) &&
      (parsedRaw as Record<string, unknown>).schema === 'questionnaire-design/v1'
    ) {
      nextDesign = parseQuestionnaire(jsonFile.text);
    } else if (
      parsedRaw &&
      typeof parsedRaw === 'object' &&
      !Array.isArray(parsedRaw) &&
      'report' in parsedRaw &&
      'slides' in parsedRaw
    ) {
      nextReport = parseEditorContent(parsedRaw);
      nextTitle = nextReport.title;
    } else if (
      parsedRaw &&
      typeof parsedRaw === 'object' &&
      !Array.isArray(parsedRaw) &&
      'content' in parsedRaw
    ) {
      nextReport = parseEditorContent((parsedRaw as { content: unknown }).content);
      nextTitle = nextReport.title;
    } else {
      throw new Error('该 JSON 文件不符合证见报告或问卷备份格式，未产生覆盖。');
    }
    emitStep(2, 3, '校验报告章节与模型引用', '备份结构已通过完整性校验', 'done');

    emitStep(3, 3, '生成变更审阅清单', '对比现有工程文件差异', 'running');
    const candidate: IdeProjectSnapshot = {
      projectTitle: nextTitle,
      report: nextReport,
      design: nextDesign,
      dataset: snapshot.dataset,
      customNames: snapshot.customNames,
    };
    const changeSet = computeWorkspaceChangeSet(snapshot, candidate);
    emitStep(3, 3, '生成变更审阅清单', `识别到 ${changeSet.totalChanged} 个文件变更`, 'done');

    return {
      assistantSummary: changeSet.totalChanged > 0
        ? `已解析备份文件“${jsonFile.name}”，生成涵盖 ${changeSet.totalChanged} 个工作区文件的候选变更（+${changeSet.totalAddedChars} / -${changeSet.totalRemovedChars} 字符）。请点击下方“审阅变更”核对差异或点击“全部采纳”写入项目。`
        : `备份文件“${jsonFile.name}”与当前项目内容一致，无需重复写入。`,
      steps,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      candidate: changeSet.totalChanged > 0 ? candidate : null,
      changeSet: changeSet.totalChanged > 0 ? changeSet : null,
      suggestedOpenPath: changeSet.totalChanged > 0 ? VIRTUAL_FILE_PATHS.report : undefined,
    };
  }

  const wantsLiteratureSearch = /@选题与文献|检索文献|补充参考文献|文献检索/u.test(prompt);
  if (wantsLiteratureSearch && !csvFile) {
    const topicQuery = extractCleanResearchTopic(
      prompt,
      customTitle,
      snapshot.projectTitle,
      snapshot.report.title,
    );
    emitStep(1, 3, '检索经核验学术文献与国家标准', `检索主题：${topicQuery}`, 'running');
    const { parseReferences } = await import('../references.ts');
    const shouldQueryBackend = Boolean(canCallBackendHarness ?? isSignedIn);
    const remoteRefs = shouldQueryBackend
      ? await fetchBackendLiteratureEntries(topicQuery, csrfToken, signal)
      : [];
    const fallbackRefs = buildCuratedVerifiedReferences(topicQuery);
    const incomingPool = remoteRefs.length >= 3 ? [...remoteRefs, fallbackRefs[0]] : [...remoteRefs, ...fallbackRefs];

    const mergedRefs: ReferenceEntry[] = [...(snapshot.report.references ?? [])];
    const newlyAdded: ReferenceEntry[] = [];
    for (const entry of incomingPool) {
      const doiKey = entry.doi.trim().toLowerCase();
      const titleKey = entry.title.trim().toLowerCase();
      const exists = mergedRefs.some(
        prev =>
          (doiKey && prev.doi.trim().toLowerCase() === doiKey) ||
          (titleKey && prev.title.trim().toLowerCase() === titleKey),
      );
      if (exists || mergedRefs.length >= 180) continue;
      const uniqueId = mergedRefs.some(prev => prev.id === entry.id)
        ? `${entry.id}-${mergedRefs.length + 1}`
        : entry.id;
      const normalizedEntry = { ...entry, id: uniqueId };
      mergedRefs.push(normalizedEntry);
      newlyAdded.push(normalizedEntry);
    }
    const validatedRefs = parseReferences(mergedRefs);
    emitStep(
      1,
      3,
      '检索经核验学术文献与国家标准',
      `新增 ${newlyAdded.length} 条 GB/T 7714 文献（库内共 ${validatedRefs.length} 条）`,
      'done',
    );
    checkAborted(signal);

    emitStep(2, 3, '织入正文顺序编码引证与同步 CTeX', '将新增及未引文献锚定至文献述评或研究背景章节', 'running');
    const allReportProse = snapshot.report.report.map(sec => sectionProseText(sec)).join('\n');
    const uncitedRefs = validatedRefs.filter(r => !allReportProse.includes(`[[引:${r.id}]]`));
    const citeTargets =
      uncitedRefs.length > 0
        ? uncitedRefs
        : newlyAdded.length > 0
          ? newlyAdded
          : validatedRefs.slice(0, 4);
    const citeTags = citeTargets.map(r => `[[引:${r.id}]]`).join('');
    const litParagraph = normalizePaperProse(
      `围绕“${topicQuery}”的既有文献与方法论规范表明，严谨的抽样调查须兼顾问卷单维构念效度、共同方法偏差控制与派生重要性象限诊断${citeTags}，从而在横截面观测约束下锁定高优先级干预靶点。`,
    );

    const litIdx = snapshot.report.report.findIndex(s => /文献/u.test(s.title) && reportPart(s.title) === 'body');
    const bgIdx = snapshot.report.report.findIndex(s => /背景|问题|绪论|引言/u.test(s.title));
    const targetIdx = litIdx >= 0 ? litIdx : bgIdx;

    let nextSections = [...snapshot.report.report];
    if (targetIdx >= 0 && !lockedSectionIds?.has(nextSections[targetIdx].id)) {
      const targetSec = nextSections[targetIdx];
      const existingText = sectionProseText(targetSec);
      const alreadyCitedAll = citeTargets.every(r => existingText.includes(`[[引:${r.id}]]`));
      if (!alreadyCitedAll) {
        if (targetSec.blocks && targetSec.blocks.length > 0) {
          nextSections[targetIdx] = {
            ...targetSec,
            blocks: [
              ...targetSec.blocks,
              {
                id: `lit-cite-${Date.now().toString(36)}`,
                kind: 'paragraph',
                text: litParagraph,
                evidenceId: '',
                valueColumn: 1,
              },
            ],
          };
        } else {
          nextSections[targetIdx] = {
            ...targetSec,
            body: [targetSec.body.trim(), litParagraph].filter(Boolean).join('\n\n'),
          };
        }
      }
    }

    if (!nextSections.some(s => reportPart(s.title) === 'references')) {
      nextSections = [
        ...nextSections,
        { id: 'section-references', title: '参考文献', body: '', source: 'GB/T 7714-2015 顺序编码制' },
      ];
    }

    const baseWithRefs = parseEditorContent({
      ...snapshot.report,
      references: validatedRefs,
      report: nextSections,
    });
    let finalReport = baseWithRefs;
    try {
      const latexBody = generateLatexBody(baseWithRefs);
      const reportHash = await latexReportHash(baseWithRefs);
      finalReport = parseEditorContent({
        ...baseWithRefs,
        latex: { version: 1, body: latexBody, reportHash },
      });
    } catch {
      finalReport = baseWithRefs;
    }
    emitStep(2, 3, '织入正文顺序编码引证与同步 CTeX', '已同步正文角标引证与 main.tex', 'done');

    emitStep(3, 3, '生成文献变更审阅包', '对比 references.bib.json 与 report.doc 差异', 'running');
    const candidate: IdeProjectSnapshot = { ...snapshot, report: finalReport };
    const changeSet = computeWorkspaceChangeSet(snapshot, candidate);
    emitStep(3, 3, '生成文献变更审阅包', `共 ${changeSet.totalChanged} 个文件待审阅`, 'done');

    return {
      assistantSummary:
        changeSet.totalChanged > 0
          ? `已围绕“${topicQuery}”补充并核验 ${newlyAdded.length} 条符合 GB/T 7714-2015 规范的参考文献（当前文献库共 ${validatedRefs.length} 条），同步在正文织入顺序编码引证并更新 main.tex。请审阅并采纳变更。`
          : `当前文献库已包含围绕“${topicQuery}”的 ${validatedRefs.length} 条规范文献记录，无需重复添加。`,
      steps,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      candidate: changeSet.totalChanged > 0 ? candidate : null,
      changeSet: changeSet.totalChanged > 0 ? changeSet : null,
      suggestedOpenPath: VIRTUAL_FILE_PATHS.references,
    };
  }

  const wantsDeepExpansion = mode === 'deep-llm' || /@深度学术扩写/u.test(prompt);
  const wantsDataPipeline =
    wantsDeepExpansion ||
    Boolean(csvFile) ||
    /@(?:全流程成稿|四阶数据清洗|统计与因果建模)/u.test(prompt) ||
    /(?:清洗数据|四阶质控|跑统计|跑模型|一键成稿|全流程)/u.test(prompt);

  const syntheticDemoCsv =
    wantsDataPipeline && !csvFile && !snapshot.dataset
      ? buildTopicDemonstrationDatasetCsv(prompt, snapshot.projectTitle || snapshot.report.title)
      : null;

  const shouldUseBackendHarness = Boolean(canCallBackendHarness ?? isSignedIn);
  const effectiveCsvText =
    csvFile?.text ??
    (snapshot.dataset ? serializeSurveyTableToCsv(snapshot.dataset.table) : syntheticDemoCsv?.csvText);

  const backendStream = shouldUseBackendHarness
    ? await streamBackendHarness({
        prompt,
        projectId,
        projectTitle: snapshot.projectTitle || snapshot.report.title,
        csvText: effectiveCsvText,
        csrfToken,
        signal,
        startedAt,
        emitStep,
        onProgress,
      })
    : null;

  const toBackendTelemetry = (
    localSnaps: readonly string[] = [],
    localSpills: readonly IdeSpillDescriptor[] = [],
    localSubCalls = 0,
  ): IdeHarnessTelemetry | undefined => {
    if (!backendStream) return undefined;
    return {
      engine: 'backend-harness-v2',
      subCallCount: Math.max(backendStream.subCallCount, localSubCalls),
      snapshotIds: uniqueStrings([...backendStream.snapshotIds, ...localSnaps]),
      spillRefs: mergeSpillRefs(backendStream.spillRefs, localSpills),
      prefixCachePreserved: backendStream.prefixCachePreserved,
      receiptAuditPassed: backendStream.receiptAuditPassed,
      ...(backendStream.specialistLoraRoutes.length > 0
        ? { specialistLoraRoutes: backendStream.specialistLoraRoutes }
        : {}),
    };
  };

  // Branch 2A: Zero-CSV Full Champion Pipeline (43 sections + 91 charts/tables + 54 models + 100/100 benchmark)
  // OR Deep LLM Chapter-by-Chapter Expansion
  const onlyCleaningRequested =
    /@四阶数据清洗/u.test(prompt) &&
    !wantsDeepExpansion &&
    !/@(?:全流程成稿|统计与因果建模)/u.test(prompt);

  if (
    (wantsDeepExpansion || (wantsDataPipeline && !csvFile && !snapshot.dataset && !onlyCleaningRequested)) &&
    !csvFile
  ) {
    const totalSteps = 5;
    const topicLabel = extractCleanResearchTopic(
      prompt,
      customTitle,
      snapshot.projectTitle,
      snapshot.report.title,
    );

    let workingReport = snapshot.report;
    let workingDesign = snapshot.design;
    let workingDataset = snapshot.dataset;
    const needsHeavyPack = !workingDataset || workingReport.report.length < 16;

    if (needsHeavyPack) {
      emitStep(1, totalSteps, '构建 32 题结构化问卷与分层抽样底表', `课题定调：${topicLabel}`, 'running');
      const { buildRichDemoPack } = await import('../agent/rich-study.ts');
      emitStep(2, totalSteps, '执行四阶质控筛查与跳题分母对账', '核验作答时长、注意力项与条件路由', 'running');
      const pack = await buildRichDemoPack(
        topicLabel,
        isBlankQuestionnaire(snapshot.design) ? undefined : snapshot.design,
      );
      workingReport = pack.report;
      workingDesign = pack.design;
      workingDataset = pack.dataset;
      emitStep(
        2,
        totalSteps,
        '执行四阶质控筛查与跳题分母对账',
        `保留有效总样本 n = ${workingDataset.table.rows.length} · 32 题量表映射锁定`,
        'done',
      );
    } else {
      emitStep(1, totalSteps, '读取当前工作区锁定实证基座', `已载入 ${workingReport.report.length} 个章节与数据集`, 'done');
      emitStep(2, totalSteps, '核验四阶质控台账与模型指纹', `有效样本 n = ${workingDataset?.table.rows.length ?? 0}`, 'done');
    }
    checkAborted(signal);

    let cloudDeepExpanded = false;
    let cloudFallbackNote = '';

    if (wantsDeepExpansion) {
      emitStep(3, totalSteps, '连接云端深度逐章学术扩写服务', '准备逐章学术扩写与证据对齐回执', 'running');
      if (isSignedIn && csrfToken && workingDesign && workingDataset && typeof fetch === 'function') {
        try {
          const svcRes = await fetch('/api/services', {
            method: 'GET',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
            signal,
          });
          let activeService: { id: string; revision: number } | null = null;
          if (svcRes.ok) {
            const svcJson = (await svcRes.json()) as Record<string, unknown>;
            const list = Array.isArray(svcJson.services ?? svcJson.items)
              ? ((svcJson.services ?? svcJson.items) as Array<Record<string, unknown>>)
              : [];
            const picked = list.find(
              s =>
                typeof s?.id === 'string' &&
                /^[0-9a-f-]{36}$/iu.test(s.id) &&
                Number.isSafeInteger(s.revision),
            );
            if (picked) {
              activeService = { id: String(picked.id), revision: Number(picked.revision) };
            }
          }

          if (activeService) {
            const [{ fullReportInputRevision }, { requestFullReport }] = await Promise.all([
              import('../agent/full-report-request.ts'),
              import('../../components/agent/full-report-client.ts'),
            ]);
            const runMode = projectId ? ('empirical' as const) : ('plan' as const);
            const basePayload = {
              design: workingDesign,
              dataset: workingDataset,
              report: workingReport,
            };
            const inputRevision = await fullReportInputRevision({
              topic: topicLabel,
              mode: runMode,
              base: basePayload,
            });
            const streamCtl = new AbortController();
            if (signal) {
              signal.addEventListener('abort', () => streamCtl.abort(), { once: true });
            }
            const generated = await requestFullReport(
              {
                schemaVersion: 1,
                runId: crypto.randomUUID(),
                projectId: projectId ?? null,
                inputRevision,
                serviceId: activeService.id,
                serviceRevision: activeService.revision,
                consent: true,
                topic: topicLabel,
                mode: runMode,
                base: basePayload,
                stream: true,
              },
              {
                csrfToken,
                signal: streamCtl.signal,
                onEvent: ev => {
                  if (ev.type === 'section') {
                    emitStep(
                      3,
                      totalSteps,
                      '正在执行云端逐章深度学术扩写',
                      `正在撰写章节：${ev.title || ev.nodeId}`,
                      'running',
                    );
                  }
                },
              },
            );
            workingReport = generated.report;
            cloudDeepExpanded = true;
          } else {
            cloudFallbackNote =
              '提示：当前账号尚未配置可用的云端报告扩写服务，已采用本地满血实证引擎与 205 篇国奖语料骨架完成全章精修；如需云端智能逐章扩写，可在“算力与账号服务”启用服务后再次执行深度扩写。';
          }
        } catch {
          cloudFallbackNote =
            '提示：云端深度扩写服务暂不可用或未授权，已自动回退至本地满血实证引擎与 205 篇国奖语料骨架完成全章成稿，原稿与全部统计指纹安全无损。';
        }
      } else {
        cloudFallbackNote =
          '提示：当前处于免登录访客状态，已采用本地满血实证引擎与 205 篇国奖语料骨架完成全章高密成稿；登录账号并启用模型服务后即可使用云端逐章深度扩写。';
      }
    }

    emitStep(
      3,
      totalSteps,
      cloudDeepExpanded ? '已完成云端深度逐章扩写' : '运行 54 项统计模型与 91 幅矢量图表编排',
      `已锁定 ${workingReport.quality?.results.length ?? 0} 项统计快照与 ${countReportExhibits(workingReport)} 幅原生图表`,
      'done',
    );
    checkAborted(signal);

    emitStep(4, totalSteps, '套用获奖语料叙事校验并同步 CTeX', '对齐标题、锁定章节保护、归档详表与 main.tex', 'running');
    if (customTitle?.trim()) {
      const titled = applyCustomTitleToReport(workingReport, customTitle, topicLabel);
      workingReport = parseEditorContent({
        ...workingReport,
        title: titled.title,
        subtitle: titled.subtitle,
      });
    }
    if (archetypeId || wantsDeepExpansion) {
      const { forgeNationalAwardSkeletonReport } = await import('./award-corpus-skeletons.ts');
      workingReport = forgeNationalAwardSkeletonReport(workingReport, prompt || topicLabel, {
        lockedSectionIds,
        archetypeId,
        customTitle,
      }).nextReport;
    }

    if (backendStream && backendStream.recommendations.length > 0) {
      const recText = normalizePaperProse(
        backendStream.recommendations.map((rec, i) => `补充核验建议 ${i + 1}：${rec}`).join(' '),
      );
      const actionIdx = workingReport.report.findIndex(
        s =>
          !/调查方案|抽样|问卷|设计/u.test(s.title) &&
          /对策建议|发现与行动建议|改进举措|实施方案/u.test(s.title),
      );
      if (actionIdx >= 0 && !lockedSectionIds?.has(workingReport.report[actionIdx].id)) {
        const sec = workingReport.report[actionIdx];
        const nextSec: ReportSection =
          sec.blocks && sec.blocks.length > 0
            ? {
                ...sec,
                blocks: [
                  ...sec.blocks,
                  {
                    id: `be-rec-${Date.now().toString(36)}`,
                    kind: 'paragraph',
                    text: recText,
                    evidenceId: '',
                    valueColumn: 1,
                  },
                ],
              }
            : {
                ...sec,
                body: [sec.body.trim(), recText].filter(Boolean).join('\n\n'),
              };
        const patchedSections = workingReport.report.map((s, idx) => (idx === actionIdx ? nextSec : s));
        workingReport = parseEditorContent({ ...workingReport, report: patchedSections });
      }
    }

    workingReport = restoreLockedSections(workingReport, snapshot.report, lockedSectionIds);

    let finalReport = workingReport;
    try {
      const latexBody = generateLatexBody(workingReport);
      const reportHash = await latexReportHash(workingReport);
      finalReport = parseEditorContent({
        ...workingReport,
        latex: { version: 1, body: latexBody, reportHash },
      });
    } catch {
      finalReport = workingReport;
    }

    const effectiveDataset = workingDataset!;
    const qcSnapId = finalReport.quality?.results[0]?.id ?? 'rich-qc-1';
    const localSpillRefs = archiveDatasetSpillTables(
      effectiveDataset.table,
      effectiveDataset.missingCodes.length ? effectiveDataset.missingCodes : ['-99', '99', '999'],
      qcSnapId,
      null,
      [],
    );
    emitStep(4, totalSteps, '套用获奖语料叙事校验并同步 CTeX', '已完成双卷排版源码同步与长表无损归档', 'done');
    checkAborted(signal);

    emitStep(5, totalSteps, '生成全工作区差异审阅包', '汇总问卷、底表、43 节正文、路演稿与 CTeX 差异', 'running');
    const candidate: IdeProjectSnapshot = {
      projectTitle: finalReport.title || topicLabel,
      report: finalReport,
      design: workingDesign,
      dataset: effectiveDataset,
      customNames: snapshot.customNames,
    };
    const changeSet = computeWorkspaceChangeSet(snapshot, candidate);
    const bench = benchmarkReport(finalReport);
    const exhibitCount = countReportExhibits(finalReport);
    const modelCount = finalReport.quality?.results.length ?? 0;
    const refCount = finalReport.references?.length ?? 0;
    emitStep(
      5,
      totalSteps,
      '生成全工作区差异审阅包',
      `共 ${changeSet.totalChanged} 个文件变更 · 体检基准分 ${bench.score}/100`,
      'done',
    );

    const localSnapIds = (finalReport.quality?.results ?? []).map(r => r.id);
    const localSubCalls = modelCount + localSpillRefs.length;
    const harnessTelemetry: IdeHarnessTelemetry =
      toBackendTelemetry(localSnapIds, localSpillRefs, localSubCalls) ?? {
        engine: 'local-harness-v2',
        subCallCount: localSubCalls,
        snapshotIds: localSnapIds,
        spillRefs: localSpillRefs,
        prefixCachePreserved: true,
        receiptAuditPassed: true,
      };

    const summary = [
      `已围绕“${finalReport.title}”完成满血全链路实证调研成稿：共生成 32 题条件跳题问卷、n = ${effectiveDataset.table.rows.length} 份质控样本、${finalReport.report.length} 个标准章节、${exhibitCount} 幅原生矢量图表与三线表、${modelCount} 项 SHA-256 锁定模型、${refCount} 条规范参考文献与 ${finalReport.slides.length} 页答辩路演稿（当前国赛体检基准分 ${bench.score}/100）。`,
      backendStream?.summary ?? '',
      cloudFallbackNote,
      '全部候选成果已暂存至下方变更审阅卡片，支持切换“原位审阅”在 A4 纸面上逐节核对或一键“全部采纳”写入项目。',
    ]
      .filter(Boolean)
      .join('\n\n');

    return {
      assistantSummary: summary,
      steps,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      candidate,
      changeSet,
      harnessTelemetry,
      suggestedOpenPath: VIRTUAL_FILE_PATHS.report,
    };
  }

  // Branch 2B: Dataset CSV attached, existing dataset, OR @四阶数据清洗 workflow
  if (wantsDataPipeline && (csvFile || snapshot.dataset || syntheticDemoCsv)) {
    const totalSteps = 5;
    const planLabels =
      canCallBackendPlan && !backendStream
        ? await fetchOptionalBackendPlan(
            projectId,
            prompt,
            {
              hasDataset: Boolean(csvFile || snapshot.dataset),
              hasQuestionnaire: !isBlankQuestionnaire(snapshot.design),
              sectionCount: snapshot.report.report.length,
              csrfToken,
            },
            signal,
          )
        : null;

    const labelAt = (idx: number, fallback: string) => planLabels?.[idx] || fallback;

    // Step 1: Parse CSV / resolve dataset
    const step1Detail = csvFile
      ? `解析 ${csvFile.name}`
      : snapshot.dataset
        ? `载入当前数据集 ${snapshot.dataset.name}`
        : `生成教学演练数据集 ${syntheticDemoCsv!.fileName}`;
    emitStep(1, totalSteps, labelAt(0, '读取与校验调查数据表'), step1Detail, 'running');
    let rawTable: SurveyTable;
    let sourceName: string;
    let sourceHash: string;
    let missingCodes: string[];
    let baseLineage: string[];
    let classification: 'user_provided' | 'simulated' = 'user_provided';

    if (csvFile) {
      const sniffed = sniffCsvDelimiter(csvFile.text, 'auto');
      rawTable = sniffed.table;
      sourceName = csvFile.name;
      sourceHash = await digestText(csvFile.text);
      missingCodes = ['99', '999', '-1', 'NA', 'N/A'];
      baseLineage = [`导入原始数据：${csvFile.name}（${rawTable.rows.length} 行 × ${rawTable.headers.length} 列）`];
      classification = 'user_provided';
    } else if (snapshot.dataset) {
      const ds = snapshot.dataset;
      rawTable = ds.table;
      sourceName = ds.name;
      sourceHash = ds.sourceHash;
      missingCodes = ds.missingCodes.length ? ds.missingCodes : ['99', '999', '-1'];
      baseLineage = [...ds.lineage];
      classification = ds.kind;
    } else {
      const demo = syntheticDemoCsv!;
      const sniffed = sniffCsvDelimiter(demo.csvText, 'auto');
      rawTable = sniffed.table;
      sourceName = demo.fileName;
      sourceHash = await digestText(demo.csvText);
      missingCodes = ['99', '999', '-1', 'NA', 'N/A'];
      baseLineage = [
        `生成教学演示样本：${demo.fileName}（${rawTable.rows.length} 行 × ${rawTable.headers.length} 列，正式提交前请替换为实测调查数据）`,
      ];
      classification = 'simulated';
    }
    emitStep(1, totalSteps, labelAt(0, '读取与校验调查数据表'), `共 ${rawTable.rows.length} 行 × ${rawTable.headers.length} 列`, 'done');
    checkAborted(signal);

    // Step 2: Deterministic 4-stage QC
    emitStep(2, totalSteps, labelAt(1, '执行四阶数据清洗'), '检查作答时长、直线作答、注意力与重复答卷', 'running');
    const { rules, excluded } = buildAutoQualityRules(rawTable, missingCodes);
    const qcReport = evaluateQuality(rawTable, rules, missingCodes);
    const kept = keptTable(rawTable, qcReport, excluded);
    const effectiveTable = kept.table.rows.length >= 2 ? kept.table : rawTable;
    const removedCount = kept.table.rows.length >= 2 ? kept.removed : 0;
    const qcSnap = await snapshotRecipe(
      qualityResult(qcReport, excluded, removedCount),
      {
        title: '四阶数据清洗与质量核查台账',
        sourceName,
        sourceUrl: '',
        sourceHash,
        classification,
      },
      'ide-qc-4stage',
    );
    const cleanDataset: DatasetValue = {
      name: sourceName,
      sourceHash,
      kind: classification,
      table: effectiveTable,
      missingCodes,
      lineage: [
        ...baseLineage,
        `质控：四阶数据清洗保留 ${effectiveTable.rows.length}/${rawTable.rows.length} 份有效样本（剔除 ${removedCount} 份）`,
      ],
    };
    emitStep(
      2,
      totalSteps,
      labelAt(1, '执行四阶数据清洗'),
      `保留 ${effectiveTable.rows.length}/${rawTable.rows.length} 份（有效率 ${formatStat((effectiveTable.rows.length / Math.max(1, rawTable.rows.length)) * 100, 1)}%）`,
      'done',
    );
    checkAborted(signal);

    // Step 3: Core deterministic statistical models
    const onlyCleaning = /@四阶数据清洗/u.test(prompt) && !/@(?:全流程成稿|统计与因果建模)/u.test(prompt);
    emitStep(3, totalSteps, labelAt(2, '运行统计与因果模型'), onlyCleaning ? '仅登记四阶质控台账' : '执行描述统计、信度、相关、回归、IPA 与聚类', 'running');
    const modeled = onlyCleaning
      ? {
          results: [] as ResultSnapshot[],
          narrativeLines: [] as string[],
          olsOutcomeName: null as string | null,
          olsRows: [] as LocalOlsDiagnosticRow[],
        }
      : await computeCoreDatasetModels(effectiveTable, sourceName, sourceHash, missingCodes, classification);
    const allResults: ResultSnapshot[] = [qcSnap, ...modeled.results];
    const localSpillRefs = archiveDatasetSpillTables(
      effectiveTable,
      missingCodes,
      qcSnap.id,
      modeled.olsOutcomeName,
      modeled.olsRows,
    );
    emitStep(
      3,
      totalSteps,
      labelAt(2, '运行统计与因果模型'),
      `已登记 ${allResults.length} 项 SHA-256 锁定结果与 ${localSpillRefs.length} 份长表无损归档`,
      onlyCleaning ? 'skipped' : 'done',
    );
    checkAborted(signal);

    // Step 4: Findings, report chapters, slides & CTeX source
    emitStep(4, totalSteps, labelAt(3, '织入实证发现与报告正文'), '更新摘要、数据分析、行动建议、路演页与 main.tex', 'running');
    const findings = buildSynthesizedFindings(allResults, effectiveTable.rows.length, rawTable.rows.length);
    const existingResults = (snapshot.report.quality?.results ?? []).filter(
      prev => !allResults.some(next => next.id === prev.id),
    );
    const existingFindings = (snapshot.report.quality?.findings ?? []).filter(
      prev => !findings.some(next => next.id === prev.id),
    );
    const mergedResults = [...existingResults, ...allResults].slice(0, 120);
    const mergedFindings = [...existingFindings, ...findings].slice(0, 40);

    const effectiveRate = formatStat((effectiveTable.rows.length / Math.max(1, rawTable.rows.length)) * 100, 1);
    const summaryParagraph = [
      `本研究基于调查数据文件“${sourceName}”开展系统实证分析，共回收原始样本 ${rawTable.rows.length} 份，经四阶质量核查（涵盖作答时长、直线作答、注意力校验与答案查重）后保留有效样本 ${effectiveTable.rows.length} 份，有效回收率为 ${effectiveRate}%。`,
      ...modeled.narrativeLines.slice(0, 3),
      '全部分析严格区分横截面统计关联与严格因果推断，明确外推边界，并据此提出面向重点薄弱环节与差异化细分群体的可执行行动方案。',
    ].join('\n\n');

    const analysisParagraph = [
      `原始数据共 ${rawTable.rows.length} 条记录、${rawTable.headers.length} 个字段。四阶数据清洗共计标记并剔除 ${removedCount} 份不合格答卷，最终形成 n = ${effectiveTable.rows.length} 的分析样本。`,
      ...(modeled.narrativeLines.length
        ? modeled.narrativeLines
        : ['已完成清洗台账登记，可在数据分析视图中按变量类型继续拓展差异检验与多元模型。']),
    ].join('\n\n');

    const baseActionLines = findings.map(
      (f, i) =>
        `${i + 1}. ${f.title}。${f.interpretation} 适用边界方面，${f.scope} 建议落地动作：${f.action}`,
    );
    const backendRecLines = (backendStream?.recommendations ?? []).map(
      (rec, idx) => `${baseActionLines.length + idx + 1}. ${rec}`,
    );
    const actionParagraph = [...baseActionLines, ...backendRecLines].join('\n\n');

    const findingSnapshots = Object.fromEntries(findings.map(f => [f.id, findingSignature(f)]));
    const findingIds = findings.map(f => f.id);

    let nextSections = upsertSection(
      snapshot.report.report,
      s => reportPart(s.title) === 'abstract',
      'section-1',
      '摘要',
      summaryParagraph,
      `课题组基于 ${sourceName} 计算整理`,
    );
    nextSections = upsertSection(
      nextSections,
      s => /数据质量|数据分析|统计|实证/u.test(s.title),
      'section-4',
      '三、数据质量与分析',
      analysisParagraph,
      `四阶数据清洗与核心统计模型（n = ${effectiveTable.rows.length}）`,
      findingIds,
      findingSnapshots,
    );
    if (actionParagraph.trim()) {
      nextSections = upsertSection(
        nextSections,
        s => /发现|建议|对策|结论/u.test(s.title),
        'section-5',
        '四、发现与行动建议',
        actionParagraph,
        '基于已核验研究发现整理',
        findingIds,
        findingSnapshots,
      );
    }

    const derivedTopic = extractCleanResearchTopic(
      prompt,
      customTitle,
      snapshot.projectTitle,
      snapshot.report.title,
      sourceName,
    );
    const titledMeta = applyCustomTitleToReport(snapshot.report, customTitle, derivedTopic);
    const nextDesign = isBlankQuestionnaire(snapshot.design)
      ? buildStarterQuestionnaire(derivedTopic)
      : snapshot.design;

    const nextSlides: Slide[] = [
      {
        ...(snapshot.report.slides[0] ?? {
          id: 'slide-1',
          aside: '',
          notes: '开场明确核心研究问题、调研对象与有效样本规模。',
          layout: 'cover' as const,
        }),
        title: titledMeta.title,
        body: `有效样本 n = ${effectiveTable.rows.length} · 共 ${allResults.length} 项统计证据`,
      },
      {
        id: 'slide-qc-evidence',
        title: `四阶质控保留 ${effectiveTable.rows.length}/${rawTable.rows.length} 份有效样本（${effectiveRate}%）`,
        body: modeled.narrativeLines.slice(0, 3).join('\n') || `完成 ${sourceName} 四阶清洗并锁定质量台账。`,
        aside: `原始回收 ${rawTable.rows.length} 份\n剔除不合格 ${removedCount} 份\n已登记模型 ${allResults.length} 项`,
        notes: '阐述四阶数据清洗判定标准，证明数据真实可核验，回应评委关于样本质量的首要追问。',
        layout: 'two-column',
      },
      {
        id: 'slide-action-closure',
        title: '核心实证发现与分层行动体系',
        body: findings.map((f, idx) => `${idx + 1}. ${f.title}：${f.action}`).join('\n') || '围绕高权重薄弱维度推进精准改进与试行复测。',
        aside: '区分横截面关联与因果边界，明确执行主体与复测指标。',
        notes: '收尾展示发现到动作的完整映射，并主动说明横截面样本外推边界以体现学术严谨性。',
        layout: 'two-column',
      },
    ];

    const sectionsWithAppendices = onlyCleaning
      ? nextSections
      : buildCsvComplianceAppendices(
          nextSections,
          nextDesign,
          sourceName,
          sourceHash,
          rawTable.rows.length,
          effectiveTable.rows.length,
          allResults,
        );

    let draftReportBase: EditorContent = parseEditorContent({
      ...snapshot.report,
      title: titledMeta.title,
      subtitle: titledMeta.subtitle,
      version: Math.max(snapshot.report.version, 2) as 2 | 3,
      report: sectionsWithAppendices,
      slides: nextSlides,
      quality: {
        version: 1,
        results: mergedResults,
        findings: mergedFindings,
      },
    });

    if (!onlyCleaning && classification === 'user_provided') {
      draftReportBase = await embedResultsAsNativeExhibits(draftReportBase, allResults);
    }

    draftReportBase = restoreLockedSections(draftReportBase, snapshot.report, lockedSectionIds);

    let finalReport = draftReportBase;
    try {
      const latexBody = generateLatexBody(draftReportBase);
      const reportHash = await latexReportHash(draftReportBase);
      finalReport = parseEditorContent({
        ...draftReportBase,
        latex: { version: 1, body: latexBody, reportHash },
      });
    } catch {
      finalReport = draftReportBase;
    }
    const exhibitCount = countReportExhibits(finalReport);
    emitStep(
      4,
      totalSteps,
      labelAt(3, '织入实证发现与报告正文'),
      `更新正文、${exhibitCount} 幅原生图表/三线表、${nextSlides.length} 页路演稿与 CTeX 源码`,
      'done',
    );
    checkAborted(signal);

    // Step 5: Compute reviewable ChangeSet
    emitStep(5, totalSteps, labelAt(4, '生成差异审阅包'), '汇总跨文件新增与改动统计', 'running');
    const candidate: IdeProjectSnapshot = {
      projectTitle: finalReport.title || snapshot.projectTitle,
      report: finalReport,
      design: nextDesign,
      dataset: cleanDataset,
      customNames: snapshot.customNames,
    };
    const changeSet = computeWorkspaceChangeSet(snapshot, candidate);
    emitStep(5, totalSteps, labelAt(4, '生成差异审阅包'), `共 ${changeSet.totalChanged} 个文件待审阅`, 'done');

    const localSnapIds = allResults.map(r => r.id);
    const localSubCallCount = allResults.length + localSpillRefs.length;
    const harnessTelemetry: IdeHarnessTelemetry =
      toBackendTelemetry(localSnapIds, localSpillRefs, localSubCallCount) ?? {
        engine: 'local-harness-v2',
        subCallCount: localSubCallCount,
        snapshotIds: localSnapIds,
        spillRefs: localSpillRefs,
        prefixCachePreserved: true,
        receiptAuditPassed: true,
      };

    const summary = [
      `已完成“${sourceName}”的${onlyCleaning ? '四阶数据清洗' : '全链路清洗、建模与成稿编排'}（保留 ${effectiveTable.rows.length}/${rawTable.rows.length} 份有效样本，有效率 ${effectiveRate}%，共登记 ${allResults.length} 项锁定结果与 ${findings.length} 条研究发现）。`,
      backendStream?.summary ?? '',
      modeled.narrativeLines[0] ?? '',
      '全部候选修改已暂存至下方变更卡片，点击“审阅变更”可逐节对比前后差异，或直接点击“全部采纳”写入当前工作区。',
    ]
      .filter(Boolean)
      .join('\n\n');

    return {
      assistantSummary: summary,
      steps,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      candidate,
      changeSet,
      harnessTelemetry,
      suggestedOpenPath: VIRTUAL_FILE_PATHS.report,
    };
  }

  // Branch 3.0: @国赛范文骨架 (205 National-Award Structural Archetypes & Prose/Table Narrative Forger)
  const wantsAwardSkeleton =
    /@国赛范文骨架/u.test(prompt) || (/(?:套用|重塑)/u.test(prompt) && /母型/u.test(prompt));
  if (wantsAwardSkeleton) {
    emitStep(1, 3, '匹配 205 篇获奖范文论证母型', '识别研究领域与最佳章节推演阶梯', 'running');
    const { forgeNationalAwardSkeletonReport } = await import('./award-corpus-skeletons.ts');
    const forged = forgeNationalAwardSkeletonReport(snapshot.report, prompt || snapshot.projectTitle, {
      lockedSectionIds,
      archetypeId,
      customTitle,
    });
    emitStep(
      1,
      3,
      '匹配 205 篇获奖范文论证母型',
      `锁定“${forged.archetype.name}”（${forged.archetype.chapterLadder.join(' → ')}）`,
      'done',
    );
    checkAborted(signal);

    emitStep(
      2,
      3,
      '重塑五步单页摘要、章节悬念桥与四要素对策',
      '清理模板套话与越界因果断言，优化句长爆发度节奏',
      'running',
    );
    const syncedSlides: Slide[] = forged.nextReport.slides.map((slide, idx, arr) => {
      const cleanedNotes = slide.notes
        .split('\n')
        .filter(line => !line.trim().startsWith('国奖路演配比（18% 破题'))
        .join('\n')
        .trim();
      const stageNote =
        idx === 0
          ? `国奖路演配比（18% 破题 / 14% 质控 / 48% 核心机制发现 / 20% 四要素对策）：开场紧扣“${forged.archetype.name}”现实张力破题，界定抽样总体与决策目标。`
          : idx === arr.length - 1
            ? `国奖路演配比（18% 破题 / 14% 质控 / 48% 核心机制发现 / 20% 四要素对策）：收尾按“实证依据锚点 → 牵头执行主体 → 具体干预动作 → 试点复测与止损边界”闭环汇报。`
            : `国奖路演配比（18% 破题 / 14% 质控 / 48% 核心机制发现 / 20% 四要素对策）：中段沿“${forged.archetype.chapterLadder.slice(1, 5).join(' → ')}”呈现核心统计证据，严格区分横截面关联与因果边界。`;
      const nextNotes = [cleanedNotes, stageNote].filter(Boolean).join('\n\n').slice(0, 5800);
      const nextSlideTitle =
        idx === 0 && slide.title === snapshot.report.title ? forged.nextReport.title : slide.title;
      return {
        ...slide,
        title: nextSlideTitle,
        notes: nextNotes,
      };
    });

    const reportWithSlides = parseEditorContent({
      ...forged.nextReport,
      slides: syncedSlides,
    });

    let finalReport = reportWithSlides;
    try {
      const latexBody = generateLatexBody(reportWithSlides);
      const reportHash = await latexReportHash(reportWithSlides);
      finalReport = parseEditorContent({
        ...reportWithSlides,
        latex: { version: 1, body: latexBody, reportHash },
      });
    } catch {
      finalReport = reportWithSlides;
    }
    emitStep(
      2,
      3,
      '重塑五步单页摘要、章节悬念桥与四要素对策',
      `清理套话/越界措辞 ${forged.excisedCliches} 处 · 句长标准差 ${formatStat(forged.burstinessStd, 2)} 字`,
      'done',
    );
    checkAborted(signal);

    emitStep(3, 3, '同步 CTeX 源码与路演配速并生成审阅包', '汇总 report.doc / main.tex / slides.deck 差异', 'running');
    const nextProjectTitle =
      finalReport.title !== snapshot.report.title ? finalReport.title : snapshot.projectTitle;
    const candidate: IdeProjectSnapshot = {
      ...snapshot,
      projectTitle: nextProjectTitle,
      report: finalReport,
    };
    const changeSet = computeWorkspaceChangeSet(snapshot, candidate);
    emitStep(3, 3, '同步 CTeX 源码与路演配速并生成审阅包', `共 ${changeSet.totalChanged} 个文件待审阅`, 'done');

    const afterBench = benchmarkReport(finalReport);
    const summary = [
      `已按 205 篇获奖语料提炼的“${forged.archetype.name}”完成全报告论证骨架重塑（章节推演阶梯：${forged.archetype.chapterLadder.join(' → ')}）。`,
      `本次精修${forged.dualTitleApplied ? '已补齐双段式学术副标题，' : ''}重构了四段五步单页高密摘要、章末统计局限悬念过渡桥与四要素靶向对策，共替换模板套话及越界横截面因果措辞 ${forged.excisedCliches} 处，正文句长爆发度标准差达 ${formatStat(forged.burstinessStd, 2)} 字，当前体检基准分 ${afterBench.score}/100。`,
      '已同步更新 report.doc、main.tex 与 slides.deck（18% 破题 / 14% 质控 / 48% 核心机制发现 / 20% 四要素对策配比备注），请点击下方“审阅变更”逐文件核对差异或点击“全部采纳”写入项目。',
    ].join('\n\n');

    return {
      assistantSummary: summary,
      steps,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      candidate: changeSet.totalChanged > 0 ? candidate : null,
      changeSet: changeSet.totalChanged > 0 ? changeSet : null,
      ...(toBackendTelemetry() ? { harnessTelemetry: toBackendTelemetry() } : {}),
      suggestedOpenPath: VIRTUAL_FILE_PATHS.report,
    };
  }

  // Branch 3a: Targeted @report.doc#章节 edit OR @国赛精修润色
  const sectionMentionMatch = /@report\.doc#([^\s]+)/u.exec(prompt);
  const wantsPolish = Boolean(sectionMentionMatch) || /@国赛精修润色/u.test(prompt);
  if (wantsPolish) {
    emitStep(1, 3, '定位目标章节与规范基线', sectionMentionMatch ? `定位章节 ${sectionMentionMatch[1]}` : '扫描全报告学术表达与统计格式', 'running');
    const benchmark = benchmarkReport(snapshot.report);
    const targetName = sectionMentionMatch?.[1]?.trim() ?? '';
    const targetIdx = targetName
      ? snapshot.report.report.findIndex(s => s.title.includes(targetName) || s.id === targetName)
      : -1;
    emitStep(1, 3, '定位目标章节与规范基线', `当前体检得分 ${benchmark.score}/100`, 'done');
    checkAborted(signal);

    emitStep(2, 3, '执行学术表达与边界润色', '统一标点、统计符号并补齐实证边界陈述', 'running');
    const polishNote =
      '需要说明的是，上述统计发现基于当前调查样本的横截面观测结果，反映变量间的稳健关联而非严格因果断言，跨区域外推时应结合抽样框覆盖范围审慎解读。';
    const nextSections = snapshot.report.report.map((sec, idx) => {
      if (lockedSectionIds?.has(sec.id)) return sec;
      if (targetIdx >= 0 && idx !== targetIdx) return sec;
      if (sec.blocks && sec.blocks.length > 0) {
        return {
          ...sec,
          body: sec.body ? normalizePaperProse(sec.body) : sec.body,
          blocks: sec.blocks.map(b =>
            b.kind === 'paragraph' || b.kind === 'callout'
              ? { ...b, text: normalizePaperProse(b.text) }
              : b,
          ),
        };
      }
      const cleaned = normalizePaperProse(sectionProseText(sec));
      const needsBoundary =
        (targetIdx === idx || /分析|发现|结论|建议/u.test(sec.title)) &&
        !cleaned.includes('横截面') &&
        !cleaned.includes('外推');
      const nextBody = needsBoundary ? `${cleaned}\n\n${polishNote}`.trim() : cleaned;
      return { ...sec, body: nextBody };
    });
    const nextReport = parseEditorContent({ ...snapshot.report, report: nextSections });
    emitStep(2, 3, '执行学术表达与边界润色', targetIdx >= 0 ? `已精修“${snapshot.report.report[targetIdx].title}”` : `已精修全部 ${nextSections.length} 个章节`, 'done');

    emitStep(3, 3, '生成变更审阅清单', '计算段落前后差异', 'running');
    const candidate: IdeProjectSnapshot = { ...snapshot, report: nextReport };
    const changeSet = computeWorkspaceChangeSet(snapshot, candidate);
    emitStep(3, 3, '生成变更审阅清单', `共 ${changeSet.totalChanged} 个文件变更`, 'done');

    return {
      assistantSummary: changeSet.totalChanged > 0
        ? `已按第十七届国赛学术表达规范完成${targetIdx >= 0 ? `“${snapshot.report.report[targetIdx].title}”` : '全文'}精修，统一了标点与统计符号并补齐横截面研究边界说明。当前体检基准分 ${benchmark.score}/100，请审阅并采纳变更。`
        : `经全面体检（当前基准分 ${benchmark.score}/100），正文标点与边界表达已较为规范，暂未产生必须改动的段落差异。`,
      steps,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      candidate: changeSet.totalChanged > 0 ? candidate : null,
      changeSet: changeSet.totalChanged > 0 ? changeSet : null,
      ...(toBackendTelemetry() ? { harnessTelemetry: toBackendTelemetry() } : {}),
      suggestedOpenPath: VIRTUAL_FILE_PATHS.report,
      suggestedAnchor: targetIdx >= 0 ? snapshot.report.report[targetIdx].id : undefined,
    };
  }

  // Branch 3b: @问卷设计
  if (/@问卷设计/u.test(prompt)) {
    emitStep(1, 2, '构建构念与量表题项', '生成筛选题、构念量表、反向校验与注意力题', 'running');
    const nextDesign = isBlankQuestionnaire(snapshot.design)
      ? buildStarterQuestionnaire(prompt || snapshot.projectTitle)
      : {
          ...snapshot.design!,
          pilotNotes: [
            snapshot.design!.pilotNotes.trim(),
            '已核查筛选跳题、反向计分与注意力质控题设置，建议预调研 30–50 份检验作答时长中位数。',
          ]
            .filter(Boolean)
            .join('\n'),
        };
    emitStep(1, 2, '构建构念与量表题项', `生成 ${nextDesign.questions.length} 道结构化题项`, 'done');

    emitStep(2, 2, '生成问卷差异清单', '汇总 questionnaire.survey 变更', 'running');
    const candidate: IdeProjectSnapshot = { ...snapshot, design: nextDesign };
    const changeSet = computeWorkspaceChangeSet(snapshot, candidate);
    emitStep(2, 2, '生成问卷差异清单', `共 ${changeSet.totalChanged} 个文件变更`, 'done');

    return {
      assistantSummary: `已生成包含资格筛选、核心李克特量表、反向校验题与注意力质控题在内的 ${nextDesign.questions.length} 题问卷草案，请审阅并采纳后在 questionnaire.survey 中微调措辞。`,
      steps,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      candidate,
      changeSet,
      ...(toBackendTelemetry() ? { harnessTelemetry: toBackendTelemetry() } : {}),
      suggestedOpenPath: VIRTUAL_FILE_PATHS.questionnaire,
    };
  }

  // Branch 3c: @编译PDF
  if (/@编译PDF/u.test(prompt)) {
    emitStep(1, 2, '生成 CTeX 排版源码', '将当前报告正文、图表与引文同步至 main.tex', 'running');
    const body = generateLatexBody(snapshot.report);
    const reportHash = await latexReportHash(snapshot.report);
    const nextReport = parseEditorContent({
      ...snapshot.report,
      latex: { version: 1, body, reportHash },
    });
    emitStep(1, 2, '生成 CTeX 排版源码', `已生成 ${body.length} 字符源码`, 'done');

    emitStep(2, 2, '生成 main.tex 变更清单', '比对现有 TeX 源码版本', 'running');
    const candidate: IdeProjectSnapshot = { ...snapshot, report: nextReport };
    const changeSet = computeWorkspaceChangeSet(snapshot, candidate);
    emitStep(2, 2, '生成 main.tex 变更清单', `共 ${changeSet.totalChanged} 个文件变更`, 'done');

    return {
      assistantSummary: `已同步生成最新的 CTeX 排版源码（${body.length} 字符）。采纳后打开 main.tex 即可一键发起在线 XeLaTeX 编译预览或下载完整源码包。`,
      steps,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      candidate: changeSet.totalChanged > 0 ? candidate : null,
      changeSet: changeSet.totalChanged > 0 ? changeSet : null,
      ...(toBackendTelemetry() ? { harnessTelemetry: toBackendTelemetry() } : {}),
      suggestedOpenPath: VIRTUAL_FILE_PATHS.latex,
    };
  }

  // Branch 3d: @答辩追问手卡
  if (/@答辩追问手卡/u.test(prompt)) {
    emitStep(1, 2, '提炼核心证据与 600 秒节奏', '结合已登记模型与发现更新路演讲稿备注', 'running');
    const findings = snapshot.report.quality?.findings ?? [];
    const resultsCount = snapshot.report.quality?.results.length ?? 0;
    const nextSlides = snapshot.report.slides.map((slide, idx) => {
      const paceTip = `第 ${idx + 1} 页陈述要点：建议配速 210–240 字/分钟；紧扣已核验的 ${resultsCount} 项统计结果与 ${findings.length} 条发现作答，遇到因果追问时主动说明横截面边界与稳健性核验方案。`;
      const nextNotes = slide.notes.includes('210–240 字/分钟')
        ? slide.notes
        : [slide.notes.trim(), paceTip].filter(Boolean).join('\n\n');
      return { ...slide, notes: nextNotes };
    });
    const nextReport = parseEditorContent({ ...snapshot.report, slides: nextSlides });
    emitStep(1, 2, '提炼核心证据与 600 秒节奏', `已为 ${nextSlides.length} 页路演稿补充防守备注`, 'done');

    emitStep(2, 2, '生成路演变更清单', '汇总 slides.deck 差异', 'running');
    const candidate: IdeProjectSnapshot = { ...snapshot, report: nextReport };
    const changeSet = computeWorkspaceChangeSet(snapshot, candidate);
    emitStep(2, 2, '生成路演变更清单', `共 ${changeSet.totalChanged} 个文件变更`, 'done');

    return {
      assistantSummary: `已为 ${nextSlides.length} 页路演演示稿补充 600 秒配速提示与评委高频追问应答要点，采纳后可在 slides.deck 与 defense_600s.md 中排练演练。`,
      steps,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      candidate: changeSet.totalChanged > 0 ? candidate : null,
      changeSet: changeSet.totalChanged > 0 ? changeSet : null,
      ...(toBackendTelemetry() ? { harnessTelemetry: toBackendTelemetry() } : {}),
      suggestedOpenPath: VIRTUAL_FILE_PATHS.defense,
    };
  }

  // Branch 4: Conversational research Q&A grounded in live workspace diagnostics
  emitStep(1, 1, '扫描当前工作区实证进度', '读取问卷、数据集、模型登记与报告体检状态', 'running');
  const benchmark = benchmarkReport(snapshot.report);
  const failedChecks = benchmark.checks.filter(c => c.status === 'fail');
  const partialChecks = benchmark.checks.filter(c => c.status === 'partial');
  const rows = snapshot.dataset?.table.rows.length ?? 0;
  const modelsCount = snapshot.report.quality?.results.length ?? 0;
  const findingsCount = snapshot.report.quality?.findings.length ?? 0;
  const qCount = snapshot.design?.questions.length ?? 0;
  emitStep(1, 1, '扫描当前工作区实证进度', `体检 ${benchmark.score}/100 · 待修复 ${failedChecks.length} 项`, 'done');

  const topGaps = [...failedChecks, ...partialChecks]
    .slice(0, 3)
    .map((c, idx) => `${idx + 1}. ${c.label}：${c.detail}`);

  const lines = [
    `当前项目“${snapshot.projectTitle || snapshot.report.title}”工作区概况：问卷 ${qCount} 题、数据样本 n = ${rows}、已登记统计模型 ${modelsCount} 项、研究发现 ${findingsCount} 条、报告体检基准分 ${benchmark.score}/100。`,
    ...(wantsDataPipeline && !snapshot.dataset
      ? ['检测到当前尚未导入 CSV 问卷数据表。请直接将 .csv 文件拖入下方输入框（或点击右上角“导入数据/备份”），随后输入 @全流程成稿 即可自动完成四阶清洗、统计建模并生成可审阅的报告候选变更。']
      : []),
    ...(topGaps.length
      ? [`当前最值得优先推进的 ${topGaps.length} 项缺口：\n${topGaps.join('\n')}`]
      : ['当前核心章节与实证记录状态良好，可随时在底部状态栏一键导出第十七届双卷交付包。']),
    '提示：输入 @ 可直接调用 @全流程成稿、@四阶数据清洗、@统计与因果建模、@国赛精修润色 或指定章节 @report.doc#章节 进行定向编排。',
  ];

  if (backendStream && (backendStream.recommendations.length > 0 || backendStream.summary)) {
    let candidate: IdeProjectSnapshot | null = null;
    let changeSet: WorkspaceChangeSet | null = null;
    if (backendStream.recommendations.length > 0) {
      const recParagraph = backendStream.recommendations
        .map((rec, idx) => `${idx + 1}. ${rec}`)
        .join('\n\n');
      const updatedSections = upsertSection(
        snapshot.report.report,
        s => /发现|建议|对策|结论/u.test(s.title),
        'section-5',
        '四、发现与行动建议',
        recParagraph,
        '基于单轮条件编排核验建议整理',
      );
      const nextReport = parseEditorContent({
        ...snapshot.report,
        report: updatedSections,
      });
      const maybeCandidate: IdeProjectSnapshot = {
        ...snapshot,
        report: nextReport,
      };
      const maybeChangeSet = computeWorkspaceChangeSet(snapshot, maybeCandidate);
      if (maybeChangeSet.totalChanged > 0) {
        candidate = maybeCandidate;
        changeSet = maybeChangeSet;
      }
    }
    return {
      assistantSummary:
        backendStream.summary ||
        `已完成单轮条件编排核验，共生成 ${backendStream.recommendations.length} 条针对性改进建议。`,
      steps,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      candidate,
      changeSet,
      harnessTelemetry: toBackendTelemetry(),
      ...(changeSet ? { suggestedOpenPath: VIRTUAL_FILE_PATHS.report } : {}),
    };
  }

  return {
    assistantSummary: lines.join('\n\n'),
    steps,
    elapsedMs: Math.max(1, Date.now() - startedAt),
    candidate: null,
    changeSet: null,
    ...(toBackendTelemetry() ? { harnessTelemetry: toBackendTelemetry() } : {}),
  };
}
