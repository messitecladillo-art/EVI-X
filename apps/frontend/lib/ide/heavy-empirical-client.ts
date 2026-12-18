/**
 * Client & report weaver connecting the VS Code IDE runner to the stateless
 * Python heavy empirical & matplotlib publication plotting backend
 * (`POST /api/reports/heavy-empirical-pack`).
 */
import type { RecipeResult } from '../analysis-recipes.ts';
import { parseEditorContent, type EditorContent, type ReportSection } from '../editor-model.ts';
import {
  parseSectionIllustration,
  SECTION_ILLUSTRATION_LIMITS,
  type SectionIllustration,
} from '../page-art-schema.ts';
import { snapshotRecipe, type ReportBlock, type ResultSnapshot } from '../research-quality.ts';
import { sanitizeAwardAcademicProse } from './empirical-prose-synthesizer.ts';
import type { PrismEffortLevel } from './prism-appearance.ts';

export interface HeavyEmpiricalResultPayload {
  id: string;
  method: string;
  title: string;
  chapterTarget: 'ch2' | 'ch4' | 'ch5' | 'ch6' | string;
  n: number;
  total: number;
  headers: string[];
  rows: (string | number | null)[][];
  metrics: { label: string; value: number | null }[];
  warnings: string[];
  variables: string[];
  summary: string;
  proseParagraph: string;
  chartCaption: string;
  figureNote: string;
  hasPlot?: boolean;
}

export interface HeavyEmpiricalPackResponse {
  schema: 'HeavyEmpiricalPack/v1';
  effortLevel: string;
  datasetSha256: string;
  roles: Record<string, string | null>;
  heavyResults: HeavyEmpiricalResultPayload[];
  illustrations: SectionIllustration[];
  corpusMethodContext?: string;
  engineSummary: {
    modelsExecuted: number;
    plotsRendered: number;
    skippedModels: string[];
    elapsedMs: number;
  };
}

export type HeavyPackFetchOutcome =
  | { ok: true; pack: HeavyEmpiricalPackResponse }
  | { ok: false; reason: string };

export async function fetchBackendHeavyEmpiricalPack(params: {
  csvText: string;
  topic: string;
  effortLevel: PrismEffortLevel;
  palette?: readonly string[];
  maxPlots?: number;
  backendOrigin?: string;
  signal?: AbortSignal;
}): Promise<HeavyPackFetchOutcome> {
  if (params.effortLevel === 'auto-crystal') {
    return { ok: false, reason: 'crystal_fast_mode' };
  }
  if (typeof fetch !== 'function') {
    return { ok: false, reason: 'no_fetch' };
  }
  const cleanCsv = (params.csvText || '').trim();
  if (!cleanCsv) {
    return { ok: false, reason: 'empty_csv' };
  }

  const origin = (params.backendOrigin ?? '').replace(/\/+$/, '');
  if (!origin && typeof window === 'undefined') {
    // In bare Node environments without an explicit backendOrigin, skip relative URL fetch cleanly.
    return { ok: false, reason: 'node_no_origin' };
  }

  const url = `${origin}/api/reports/heavy-empirical-pack`;
  const timeout =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(45_000)
      : undefined;
  const mergedSignal =
    params.signal && timeout && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([params.signal, timeout])
      : params.signal ?? timeout;

  try {
    const res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        csvText: cleanCsv,
        topic: params.topic.slice(0, 200),
        effortLevel: params.effortLevel,
        ...(params.palette?.length ? { palette: [...params.palette] } : {}),
        ...(typeof params.maxPlots === 'number' ? { maxPlots: params.maxPlots } : {}),
      }),
      signal: mergedSignal,
    });
    if (!res.ok) {
      return { ok: false, reason: `http_${res.status}` };
    }
    const json = (await res.json()) as Partial<HeavyEmpiricalPackResponse>;
    if (
      json?.schema !== 'HeavyEmpiricalPack/v1' ||
      !Array.isArray(json.heavyResults) ||
      json.heavyResults.length === 0
    ) {
      return { ok: false, reason: 'empty_pack' };
    }
    return { ok: true, pack: json as HeavyEmpiricalPackResponse };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'fetch_failed';
    return { ok: false, reason: msg.slice(0, 80) };
  }
}

export async function fetchBackendSilhouetteWordcloud(params: {
  frequencies: Record<string, number>;
  topic: string;
  palette?: readonly string[];
  resultId?: string;
  resultHash: string;
  note?: string;
  backendOrigin?: string;
  signal?: AbortSignal;
}): Promise<SectionIllustration | null> {
  if (typeof fetch !== 'function') return null;
  const entries = Object.entries(params.frequencies).filter(
    ([word, weight]) => word.trim().length > 0 && Number.isFinite(weight) && weight > 0,
  );
  if (entries.length < 4) return null;

  const origin = (params.backendOrigin ?? '').replace(/\/+$/, '');
  if (!origin && typeof window === 'undefined') return null;

  const timeout =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(25_000)
      : undefined;
  const mergedSignal =
    params.signal && timeout && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([params.signal, timeout])
      : params.signal ?? timeout;

  try {
    const res = await fetch(`${origin}/api/reports/wordcloud`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        frequencies: Object.fromEntries(entries.slice(0, 80)),
        topic: params.topic.slice(0, 180),
        pairedBar: true,
        ...(params.palette?.length ? { palette: [...params.palette] } : {}),
        id: 'ill-py-silhouette-wordcloud',
        resultId: params.resultId ?? 'ide-open-wordcloud',
        note: params.note ?? '开放文本主题意象剪影双轴词云与 Top12 频次对比图（Python 出版级渲染）',
      }),
      signal: mergedSignal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { illustration?: Record<string, unknown> };
    const raw = json?.illustration;
    if (!raw || typeof raw !== 'object') return null;
    return parseSectionIllustration({
      schema: 'SectionIllustration/v1',
      id: typeof raw.id === 'string' && raw.id ? raw.id : 'ill-py-silhouette-wordcloud',
      resultId: params.resultId ?? 'ide-open-wordcloud',
      resultHash: params.resultHash,
      mime: raw.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png',
      data: String(raw.data ?? ''),
      widthPx: Number(raw.widthPx ?? 1400),
      heightPx: Number(raw.heightPx ?? 680),
      note:
        typeof raw.note === 'string' && raw.note
          ? raw.note
          : '开放文本主题意象剪影双轴词云与 Top12 频次对比图',
    });
  } catch {
    return null;
  }
}

export async function runSingleBackendHeavyOperator(params: {
  csvText: string;
  operatorId: string;
  topic?: string;
  palette?: readonly string[];
  params?: Record<string, unknown>;
  backendOrigin?: string;
  signal?: AbortSignal;
}): Promise<HeavyPackFetchOutcome> {
  if (typeof fetch !== 'function') return { ok: false, reason: 'no_fetch' };
  const cleanCsv = (params.csvText || '').trim();
  if (!cleanCsv) return { ok: false, reason: 'empty_csv' };
  const origin = (params.backendOrigin ?? '').replace(/\/+$/, '');
  if (!origin && typeof window === 'undefined') return { ok: false, reason: 'node_no_origin' };

  try {
    const res = await fetch(`${origin}/api/reports/run-single-operator`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        csvText: cleanCsv,
        operatorId: params.operatorId,
        topic: (params.topic ?? '').slice(0, 180),
        ...(params.palette?.length ? { palette: [...params.palette] } : {}),
        ...(params.params ? { params: params.params } : {}),
      }),
      signal: params.signal,
    });
    if (!res.ok) return { ok: false, reason: `http_${res.status}` };
    const json = (await res.json()) as Partial<HeavyEmpiricalPackResponse>;
    if (json?.schema !== 'HeavyEmpiricalPack/v1' || !Array.isArray(json.heavyResults) || json.heavyResults.length === 0) {
      return { ok: false, reason: 'empty_pack' };
    }
    return { ok: true, pack: json as HeavyEmpiricalPackResponse };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message.slice(0, 80) : 'fetch_failed' };
  }
}

function buildPythonSubBlocks(
  items: readonly HeavyEmpiricalResultPayload[],
  attachedIllustrationIds: ReadonlySet<string>,
  headingLine: string,
): ReportBlock[] {
  const blocks: ReportBlock[] = [];
  if (items.length === 0) return blocks;

  blocks.push({
    id: `blk-py-heading-${items[0].chapterTarget}`,
    kind: 'paragraph',
    text: headingLine,
    evidenceId: '',
    valueColumn: 0,
  });

  for (const item of items) {
    const tblId = `blk-py-tbl-${item.id}`;
    const figId = `blk-py-fig-${item.id}`;
    const hasFig = attachedIllustrationIds.has(item.id);
    const refCue = hasFig
      ? `（详见[[表:${tblId}]]与[[图:${figId}]]）`
      : `（详见[[表:${tblId}]]）`;

    const cleanProse = sanitizeAwardAcademicProse(item.proseParagraph);
    const narrated = cleanProse.includes('[[表:')
      ? cleanProse
      : cleanProse.endsWith('。')
        ? `${cleanProse.slice(0, -1)}${refCue}。`
        : `${cleanProse}${refCue}。`;

    blocks.push({
      id: `blk-py-p-${item.id}`,
      kind: 'paragraph',
      text: narrated,
      evidenceId: '',
      valueColumn: 0,
    });

    blocks.push({
      id: tblId,
      kind: 'table',
      text: item.title,
      evidenceId: item.id,
      valueColumn: 1,
    });

    if (hasFig) {
      blocks.push({
        id: figId,
        kind: 'chart',
        text: item.chartCaption || item.title,
        evidenceId: item.id,
        valueColumn: 1,
      });
    }
  }
  return blocks;
}

function formatMilestoneSummary(pack: HeavyEmpiricalPackResponse): string {
  const bits: string[] = [];
  let osterFragile = false;
  const pk = pack.heavyResults.find(r => r.method === 'model-pk');
  if (pk) {
    const auc = pk.metrics.find(m => /AUC/i.test(m.label))?.value;
    if (typeof auc === 'number' && Number.isFinite(auc)) {
      bits.push(`5 折交叉验证多模型预测最优 ROC-AUC 达 ${auc.toFixed(3)}`);
    }
  }
  const ost = pack.heavyResults.find(r => r.method === 'oster-bounds');
  if (ost) {
    const d = ost.metrics.find(m => /δ/i.test(m.label))?.value;
    if (typeof d === 'number' && Number.isFinite(d)) {
      if (Math.abs(d) >= 1.0) {
        bits.push(`Oster 未观测混淆敏感性临界值 |δ*| = ${Math.abs(d).toFixed(2)}（跨越 1.0 安全门槛）`);
      } else {
        osterFragile = true;
        bits.push(
          `Oster 未观测混淆敏感性临界值 |δ*| = ${Math.abs(d).toFixed(2)}（低于 1.0 安全线，表明对未观测混淆较为敏感、未能通过 Oster 稳健门槛，须审慎限定为横截面条件关联）`,
        );
      }
    }
  }
  const win = pack.heavyResults.find(r => r.method === 'winsorize-robustness');
  if (win) {
    const rate = win.metrics.find(m => /方向一致/u.test(m.label))?.value;
    if (typeof rate === 'number' && Number.isFinite(rate)) {
      bits.push(`多规格缩尾与子样本重估方向一致率 ${rate.toFixed(0)}%`);
    }
  }
  const lpa = pack.heavyResults.find(r => r.method === 'latent-profile');
  if (lpa) {
    const k = lpa.metrics.find(m => /类别数|潜类|K/u.test(m.label))?.value;
    const ent = lpa.metrics.find(m => /Entropy/i.test(m.label))?.value;
    if (typeof k === 'number' && typeof ent === 'number') {
      bits.push(`潜在剖面分析（LPA）优选 ${Math.round(k)} 个概率潜类（Entropy = ${ent.toFixed(3)}）`);
    }
  }
  if (bits.length === 0) return '';
  return osterFragile
    ? `多模型交叉验证与敏感性复核进一步表明，${bits.join('，')}，报告已在样本外预测区分力与未观测混淆边界两方面作出透明披露。`
    : `交叉验证与稳健性复核进一步表明，${bits.join('，')}，主结论的预测区分力与统计稳健边界经受住了多维压力测试。`;
}

function ensureSectionBlocks(section: ReportSection): ReportSection {
  const existingBlocks = section.blocks ?? [];
  const paragraphs = (section.body || '')
    .split(/\r?\n\s*\r?\n/u)
    .map(p => p.trim())
    .filter(Boolean);
  if (existingBlocks.length > 0 && paragraphs.length === 0) return section;
  if (paragraphs.length === 0) return { ...section, blocks: [] };
  const existingIds = new Set(existingBlocks.map(b => b.id));
  const prepended: ReportBlock[] = [];
  paragraphs.forEach((text, idx) => {
    let bid = `${section.id}-p-${idx + 1}`;
    while (existingIds.has(bid)) bid = `${bid}-b`;
    existingIds.add(bid);
    prepended.push({
      id: bid,
      kind: 'paragraph',
      text,
      evidenceId: '',
      valueColumn: 0,
    });
  });
  return {
    ...section,
    body: '',
    blocks: [...prepended, ...existingBlocks],
  };
}

export async function weaveHeavyEmpiricalIntoReport(params: {
  report: EditorContent;
  pack: HeavyEmpiricalPackResponse;
  sourceName: string;
  sourceHash: string;
  classification: 'user_provided' | 'simulated';
}): Promise<{
  report: EditorContent;
  addedResults: ResultSnapshot[];
  addedIllustrations: SectionIllustration[];
}> {
  const { report, pack, sourceName, sourceHash, classification } = params;

  const addedResults: ResultSnapshot[] = [];
  const resultHashById = new Map<string, string>();

  for (const hr of pack.heavyResults) {
    const recipe: Omit<RecipeResult, 'method'> & { method: string } = {
      method: hr.method,
      n: hr.n,
      total: hr.total,
      excluded: Math.max(0, hr.total - hr.n),
      missingRows: 0,
      invalidRows: 0,
      headers: hr.headers,
      rows: hr.rows,
      metrics: hr.metrics,
      warnings: hr.warnings,
      interpretation: hr.summary || hr.proseParagraph.slice(0, 320),
    };
    const snap = await snapshotRecipe(
      recipe,
      {
        title: hr.title,
        sourceName,
        sourceUrl: '',
        sourceHash,
        classification,
        variables: hr.variables.slice(0, 4),
      },
      hr.id,
    );
    addedResults.push(snap);
    resultHashById.set(snap.id, snap.resultHash);
  }

  const incomingIllResultIds = new Set((pack.illustrations ?? []).map(i => i.resultId));
  const existingIllustrations = (report.illustrations ?? []).filter(i => !incomingIllResultIds.has(i.resultId));
  const existingIllResultIds = new Set(existingIllustrations.map(i => i.resultId));
  const addedIllustrations: SectionIllustration[] = [];
  const attachedIllIds = new Set<string>();

  for (const rawIll of pack.illustrations ?? []) {
    if (existingIllustrations.length + addedIllustrations.length >= SECTION_ILLUSTRATION_LIMITS.maxCount) {
      break;
    }
    const rHash = resultHashById.get(rawIll.resultId);
    if (!rHash || existingIllResultIds.has(rawIll.resultId)) continue;
    try {
      const parsed = parseSectionIllustration({
        schema: 'SectionIllustration/v1',
        id: rawIll.id,
        resultId: rawIll.resultId,
        resultHash: rHash,
        mime: rawIll.mime,
        data: rawIll.data,
        widthPx: rawIll.widthPx,
        heightPx: rawIll.heightPx,
        note: rawIll.note,
      });
      addedIllustrations.push(parsed);
      attachedIllIds.add(parsed.resultId);
    } catch {
      // Skip any malformed illustration without blocking the rest
    }
  }

  // Merge ResultSnapshots deduplicated by id
  const existingResults = report.quality?.results ?? [];
  const newIdSet = new Set(addedResults.map(r => r.id));
  const mergedResults = [...existingResults.filter(r => !newIdSet.has(r.id)), ...addedResults];

  const ch2Items = pack.heavyResults.filter(r => r.chapterTarget === 'ch2');
  const ch4Items = pack.heavyResults.filter(r => r.chapterTarget === 'ch4' || !['ch2', 'ch5', 'ch6'].includes(r.chapterTarget));
  const ch5Items = pack.heavyResults.filter(r => r.chapterTarget === 'ch5');
  const ch6Items = pack.heavyResults.filter(r => r.chapterTarget === 'ch6');
  const milestoneSentence = formatMilestoneSummary(pack);

  const dedupeBlocksById = (blocks: ReportBlock[]): ReportBlock[] => {
    const seen = new Set<string>();
    const out: ReportBlock[] = [];
    for (const b of blocks) {
      if (seen.has(b.id)) continue;
      seen.add(b.id);
      out.push(b);
    }
    return out;
  };

  const isOwnedByItems = (b: ReportBlock, items: readonly HeavyEmpiricalResultPayload[]): boolean =>
    items.some(
      i =>
        b.evidenceId === i.id ||
        b.id === `blk-py-p-${i.id}` ||
        b.id === `blk-py-tbl-${i.id}` ||
        b.id === `blk-py-fig-${i.id}`,
    );

  const hasDesignSection = report.report.some(s => s.id === 'section-design');
  const ch2TargetSectionId = hasDesignSection ? 'section-design' : 'section-sample';

  const nextSections = report.report.map(sec => {
    if (sec.id === ch2TargetSectionId && ch2Items.length > 0) {
      const base = ensureSectionBlocks(sec);
      const filteredBlocks = (base.blocks ?? []).filter(
        b => !b.id.startsWith('blk-py-heading-ch2') && !isOwnedByItems(b, ch2Items),
      );
      const pyBlocks = buildPythonSubBlocks(
        ch2Items,
        attachedIllIds,
        '为进一步核验问卷量表构念的聚合与区分效度边界，并全景披露数据质控漏斗流转细节，本研究补充测量学效度矩阵与清洗质控核验。',
      );
      return { ...base, blocks: dedupeBlocksById([...filteredBlocks, ...pyBlocks]) };
    }

    if (sec.id === 'section-drivers' && ch4Items.length > 0) {
      const base = ensureSectionBlocks(sec);
      const isFullPack = pack.heavyResults.length >= 3;
      const filteredBlocks = (base.blocks ?? []).filter(b =>
        isFullPack
          ? !b.id.startsWith('blk-py-')
          : !b.id.startsWith('blk-py-heading-ch4') && !isOwnedByItems(b, ch4Items),
      );
      const pyBlocks = buildPythonSubBlocks(
        ch4Items,
        attachedIllIds,
        '单一线性回归与静态横截面切片尚未触及全部方法论拷问。为从样本外预测区分力、未观测混淆抵御边界、缩尾极端值敏感性、多重检验假阳性控制、构型路径与协变量匹配平衡等维度构筑防御线，本研究进一步执行高阶计量与多模型交叉验证压力测试。',
      );
      return {
        ...base,
        blocks: dedupeBlocksById([...filteredBlocks, ...pyBlocks]),
      };
    }

    if (sec.id === 'section-segments' && ch5Items.length > 0) {
      const base = ensureSectionBlocks(sec);
      const isFullPack = pack.heavyResults.length >= 3;
      const filteredBlocks = (base.blocks ?? []).filter(b =>
        isFullPack
          ? !b.id.startsWith('blk-py-')
          : !b.id.startsWith('blk-py-heading-ch5') && !isOwnedByItems(b, ch5Items),
      );
      const pyBlocks = buildPythonSubBlocks(
        ch5Items,
        attachedIllIds,
        '在硬聚类之外，为剔除预设类别数的任意性，本研究补充基于概率混合框架的潜在剖面分析（LPA），以信息准则拐点与分类精确度指标对分群结构实施交叉核验。',
      );
      return {
        ...base,
        blocks: dedupeBlocksById([...filteredBlocks, ...pyBlocks]),
      };
    }

    if (sec.id === 'section-action' && (milestoneSentence || ch6Items.length > 0)) {
      const base = ensureSectionBlocks(sec);
      let nextBlocks = (base.blocks ?? []).filter(
        b =>
          b.id !== 'blk-py-action-defense' &&
          !b.id.startsWith('blk-py-heading-ch6') &&
          !isOwnedByItems(b, ch6Items),
      );
      if (ch6Items.length > 0) {
        const ch6Blocks = buildPythonSubBlocks(
          ch6Items,
          attachedIllIds,
          '为避免“一刀切”式普惠投放造成政策与运营预算错配，本研究引入诚实异质性增益策略树（Honest Uplift Qini），按增量边际响应排序测算精准干预的预算优先顺序。',
        );
        nextBlocks = [...nextBlocks, ...ch6Blocks];
      }
      if (milestoneSentence) {
        nextBlocks = [
          ...nextBlocks,
          {
            id: 'blk-py-action-defense',
            kind: 'paragraph' as const,
            text: sanitizeAwardAcademicProse(
              `${milestoneSentence}在方法论边界上，本研究全部高阶模型均在横截面观测与可观测特征条件可忽略性假设下解读，未作跨期绝对因果外推，后续建议结合多期追踪面板与随机化试点评估动态净效应。`,
            ),
            evidenceId: '',
            valueColumn: 0,
          },
        ];
      }
      return { ...base, blocks: dedupeBlocksById(nextBlocks) };
    }

    if (sec.id === 'section-abstract' && milestoneSentence && sec.body && !sec.body.includes('交叉验证与稳健性复核进一步表明')) {
      const kwIdx = sec.body.lastIndexOf('关键词：');
      if (kwIdx > 0 && sec.body.length + milestoneSentence.length <= 1040) {
        const before = sec.body.slice(0, kwIdx).trimEnd();
        const after = sec.body.slice(kwIdx);
        return {
          ...sec,
          body: `${before}${milestoneSentence}\n\n${after}`,
        };
      }
    }

    return sec;
  });

  const mergedIllustrations = [...existingIllustrations, ...addedIllustrations].slice(
    0,
    SECTION_ILLUSTRATION_LIMITS.maxCount,
  );

  const nextReport = parseEditorContent({
    ...report,
    version: 3,
    report: nextSections,
    ...(mergedIllustrations.length > 0 ? { illustrations: mergedIllustrations } : {}),
    quality: {
      version: 1,
      results: mergedResults,
      findings: report.quality?.findings ?? [],
    },
  });

  return {
    report: nextReport,
    addedResults,
    addedIllustrations,
  };
}
