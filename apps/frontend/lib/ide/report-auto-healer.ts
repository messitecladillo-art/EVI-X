/**
 * Client & deterministic Auto-Heal engine for the 650 KB Backend Red-Team Jury Court.
 *
 * Fetches 5-dimension rubric radar, cross-chapter consistency audit, and 65-page density check
 * from `POST /api/reports/jury-court-audit`, and synthesizes a reviewable `EditorContent` candidate
 * that deterministically repairs blind-review leaks, AI clichés, causal overreach, `p = 0.000`,
 * and oversized abstracts without ever altering locked statistical receipts.
 */
import { parseEditorContent, type EditorContent } from '../editor-model.ts';
import type { Questionnaire } from '../questionnaire.ts';
import { sanitizeAwardAcademicProse } from './empirical-prose-synthesizer.ts';

export interface JuryRadarDimension {
  id: string;
  label: string;
  score: number;
  maxScore: number;
  pct: number;
  verdict: string;
}

export interface JuryCourtIssue {
  id: string;
  source: string;
  code: string;
  severity: 'error' | 'warn' | 'info';
  message: string;
  sectionId: string | null;
  sectionTitle: string | null;
  autoFixable: boolean;
  fixType:
    | 'strip_blind_leak'
    | 'excise_cliche'
    | 'soften_causal'
    | 'tighten_abstract'
    | 'sync_sample_n'
    | 'fix_zero_p'
    | null;
}

export interface JuryCourtAuditResponse {
  schema: 'JuryCourtAudit/v1';
  passed: boolean;
  overallScore: number;
  awardTier: string;
  summary: {
    errors: number;
    warnings: number;
    infos: number;
    autoFixableCount: number;
    estimatedPages: number;
    pageLimit: number;
  };
  radarDimensions: JuryRadarDimension[];
  issues: JuryCourtIssue[];
  consistencySummary: {
    checked: boolean;
    passed: boolean;
    anchorsCount: number;
  };
  pageBudgetSummary: {
    checked: boolean;
    withinCap: boolean;
    densityVerdict: string;
  };
}

export async function fetchBackendJuryCourtAudit(params: {
  report: EditorContent;
  questionnaire?: Questionnaire | null;
  estimatedPages?: number;
  backendOrigin?: string;
  signal?: AbortSignal;
}): Promise<JuryCourtAuditResponse | null> {
  if (typeof fetch !== 'function') return null;
  const origin = (params.backendOrigin ?? '').replace(/\/+$/, '');
  if (!origin && typeof window === 'undefined') return null;

  // Send compact report payload (omit multi-MB cover/frame/illustration base64 blobs for fast audit)
  const {
    coverImage: _c,
    frameImage: _f,
    illustrations: _ill,
    latex: _tex,
    ...compactReport
  } = params.report;
  void _c; void _f; void _ill; void _tex;

  try {
    const res = await fetch(`${origin}/api/reports/jury-court-audit`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        report: compactReport,
        ...(params.questionnaire ? { questionnaire: params.questionnaire } : {}),
        ...(typeof params.estimatedPages === 'number' ? { estimatedPages: params.estimatedPages } : {}),
        requireBlindReview: true,
      }),
      signal: params.signal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as Partial<JuryCourtAuditResponse>;
    if (json?.schema !== 'JuryCourtAudit/v1') return null;
    return json as JuryCourtAuditResponse;
  } catch {
    return null;
  }
}

const ZERO_P_RE = /\b([pP])\s*=\s*0\.000\b/gu;
const SCHOOL_NAME_LEAK_RE = /([\u4e00-\u9fa5]{2,8}(?:大学|学院|理工|师范|财大|政法))(?!生|毕业生|群体|在校|校园)/gu;
const RAW_MD_BOLD_RE = /\*\*([^*\n]{1,80})\*\*/gu;
const LOW_OSTER_OVERCLAIM_RE = /(\|δ\*?\|\s*=\s*0\.\d+)(?![^。！？\n]{0,40}(?:低于\s*1|未达\s*1|对未观测混淆较为敏感))/gu;

function healParagraphText(raw: string): { next: string; changed: boolean } {
  let out = sanitizeAwardAcademicProse(raw);
  out = out.replace(ZERO_P_RE, '$1 < .001');
  out = out.replace(RAW_MD_BOLD_RE, '$1');
  out = out.replace(
    LOW_OSTER_OVERCLAIM_RE,
    '$1（低于 1.0 安全线，表明对未观测混淆较为敏感、未能通过 Oster 稳健门槛，须审慎限定为横截面条件关联）',
  );
  // Mask accidental specific school names while keeping generic phrases like 大学生/高校毕业生 intact
  out = out.replace(SCHOOL_NAME_LEAK_RE, (match) => {
    if (/^(?:全国|高校|在校|普通|重点|本省|本地|某|双一流|应用型)/u.test(match)) return match;
    return '某高校';
  });
  return { next: out, changed: out !== raw };
}

function tightenOversizedAbstract(raw: string): { next: string; changed: boolean } {
  if (raw.length <= 1040) return { next: raw, changed: false };
  const kwIdx = raw.lastIndexOf('关键词：');
  const bodyPart = kwIdx > 0 ? raw.slice(0, kwIdx).trim() : raw.trim();
  const kwPart = kwIdx > 0 ? raw.slice(kwIdx).trim() : '';
  const maxBody = Math.max(600, 1020 - kwPart.length - 4);
  if (bodyPart.length <= maxBody) return { next: raw, changed: false };
  const sentences = bodyPart.split(/(?<=[。！？])/u).filter(Boolean);
  let acc = '';
  for (const s of sentences) {
    if (acc.length + s.length > maxBody) break;
    acc += s;
  }
  const tightened = kwPart ? `${acc.trim()}\n\n${kwPart}` : acc.trim();
  return { next: tightened, changed: tightened !== raw };
}

export function buildAutoHealReportCandidate(
  report: EditorContent,
  _issues?: readonly JuryCourtIssue[],
): {
  nextReport: EditorContent;
  healedCount: number;
  healedLabels: string[];
} {
  void _issues;
  let healedCount = 0;
  const healedLabels = new Set<string>();

  const nextSections = report.report.map(sec => {
    let secBody = sec.body;
    if (secBody) {
      const healed = healParagraphText(secBody);
      if (healed.changed) {
        secBody = healed.next;
        healedCount += 1;
        healedLabels.add(`净化「${sec.title.slice(0, 12)}」措辞与 APA 规范`);
      }
      if (/摘要/u.test(sec.title)) {
        const tight = tightenOversizedAbstract(secBody);
        if (tight.changed) {
          secBody = tight.next;
          healedCount += 1;
          healedLabels.add('单页摘要黄金字数控幅（≤1040 字）');
        }
      }
    }
    const nextBlocks = sec.blocks?.map(blk => {
      if (blk.kind !== 'paragraph' && blk.kind !== 'callout') return blk;
      const healed = healParagraphText(blk.text);
      if (!healed.changed) return blk;
      healedCount += 1;
      healedLabels.add(`净化「${sec.title.slice(0, 12)}」正文块`);
      return { ...blk, text: healed.next };
    });

    const outSec = { ...sec, body: secBody };
    if (nextBlocks && nextBlocks.length > 0) {
      outSec.blocks = nextBlocks;
    } else {
      delete outSec.blocks;
    }
    return outSec;
  });

  const nextTitleHeal = healParagraphText(report.title);
  if (nextTitleHeal.changed) {
    healedCount += 1;
    healedLabels.add('修复标题合规措辞');
  }

  let nextReport: EditorContent;
  try {
    nextReport = parseEditorContent({
      ...report,
      title: nextTitleHeal.next,
      report: nextSections,
    });
  } catch {
    nextReport = {
      ...report,
      title: nextTitleHeal.next,
      report: nextSections,
    };
  }

  return {
    nextReport,
    healedCount,
    healedLabels: [...healedLabels],
  };
}
