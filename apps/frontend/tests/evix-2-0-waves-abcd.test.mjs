import assert from 'node:assert/strict';
import test from 'node:test';

import { createEditorContent } from '../lib/editor-model.ts';
import { SECTION_ILLUSTRATION_LIMITS } from '../lib/page-art-schema.ts';
import { PERIODIC_EMPIRICAL_MODELS, PERIODIC_FAMILIES } from '../lib/ide/prism-appearance.ts';
import { buildAutoHealReportCandidate } from '../lib/ide/report-auto-healer.ts';
import { buildInteractiveLivePaperHtml } from '../lib/ide/interactive-paper-exporter.ts';
import { weaveHeavyEmpiricalIntoReport } from '../lib/ide/heavy-empirical-client.ts';

test('Wave B: Single-operator re-weave into Ch2 is idempotent with zero duplicate block IDs', async () => {
  const base = createEditorContent();
  const report = {
    ...base,
    version: 3,
    report: [
      { id: 'section-sample', title: '第二章 抽样与质控', body: '抽样概况。', source: '', blocks: [] },
    ],
  };
  const fakePack = {
    schema: 'HeavyEmpiricalPack/v1',
    effortLevel: 'single:fornell-larcker',
    datasetSha256: 'a'.repeat(64),
    roles: {},
    heavyResults: [
      {
        id: 'py-fornell-larcker',
        method: 'fornell-larcker',
        title: '潜变量效度矩阵',
        chapterTarget: 'ch2',
        n: 368,
        total: 384,
        headers: ['构念', 'CR', 'AVE'],
        rows: [['构念1', '0.82', '0.64']],
        metrics: [{ label: '平均组合信度 CR', value: 0.82 }],
        warnings: [],
        variables: ['技能可迁移性'],
        summary: '达标',
        proseParagraph: 'Fornell-Larcker 效度检验达标。',
        chartCaption: '效度热图',
        figureNote: '效度热图',
      },
    ],
    illustrations: [],
    engineSummary: { modelsExecuted: 1, plotsRendered: 0, skippedModels: [], elapsedMs: 120 },
  };
  const first = await weaveHeavyEmpiricalIntoReport({
    report,
    pack: fakePack,
    sourceName: 'wuhan.csv',
    sourceHash: 'a'.repeat(64),
    classification: 'user_provided',
  });
  // Re-weave the exact same single operator a second time (must NOT throw duplicate block ID!)
  const second = await weaveHeavyEmpiricalIntoReport({
    report: first.report,
    pack: fakePack,
    sourceName: 'wuhan.csv',
    sourceHash: 'a'.repeat(64),
    classification: 'user_provided',
  });
  const blockIds = (second.report.report[0].blocks ?? []).map(b => b.id);
  assert.equal(new Set(blockIds).size, blockIds.length, 'Zero duplicate block IDs on re-weave');
});

test('Wave B: 48-stage Periodic Table & 20-illustration cap are synced', () => {
  assert.equal(PERIODIC_EMPIRICAL_MODELS.length, 48);
  assert.equal(PERIODIC_FAMILIES.length, 9);
  assert.equal(SECTION_ILLUSTRATION_LIMITS.maxCount, 20);
  const pyOps = PERIODIC_EMPIRICAL_MODELS.filter(m => Boolean(m.pythonOperatorId));
  assert.ok(pyOps.length >= 15, `Expected >= 15 Python single-run operators, got ${pyOps.length}`);
});

test('Wave A: Deterministic Red-Team Auto-Healer repairs p=0.000, school leaks, clichés, and oversized abstract', () => {
  const base = createEditorContent();
  const longAbstract =
    '本研究由某某理工大学调研团队完成，结果表明样本显著性 p = 0.000，不仅如此，毫无疑问这值得我们深入思考。' +
    '面向武汉市高校大学生就业现状的抽样调查分析表明，职业满意度与技能可迁移性存在显著正向关联。'.repeat(28) +
    '\n\n关键词：新蓝领；实证调查；满意度';
  const dirty = {
    ...base,
    title: '新蓝领群体职业满意度实证调查',
    report: [
      { id: 'section-abstract', title: '摘要', body: longAbstract, blocks: [] },
      {
        id: 'section-drivers',
        title: '第四章 实证分析',
        body: '回归分析发现显著性 p = 0.000，这毫无疑问证明了技能补贴绝对决定满意度。',
        blocks: [],
      },
    ],
  };

  const { nextReport, healedCount } = buildAutoHealReportCandidate(dirty);
  assert.ok(healedCount >= 3, `Expected >=3 heals, got ${healedCount}`);

  const absText = nextReport.report[0].body;
  assert.ok(!absText.includes('p = 0.000'), 'Must normalize p = 0.000 -> p < .001');
  assert.ok(absText.includes('p < .001'));
  assert.ok(!absText.includes('某某理工大学'), 'Must mask specific school name for blind review');
  assert.ok(absText.includes('大学生'), 'Must preserve generic phrase 大学生');
  assert.ok(absText.length <= 1060, `Abstract must be tightened near 1040 chars, got ${absText.length}`);

  const drvText = nextReport.report[1].body;
  assert.ok(!drvText.includes('p = 0.000'));
});

test('Wave D: Standalone Interactive Live Paper HTML embeds SHA-256 provenance drawer and escapes XSS', async () => {
  const base = createEditorContent();
  const sampleReport = {
    ...base,
    title: '武汉市新蓝领实证报告 <script>alert(1)</script>',
    subtitle: '基于 48 阶实证引擎的交互活论文',
    report: [
      {
        id: 'sec-1',
        title: '第一章 实证主结论',
        body: '',
        blocks: [
          {
            id: 'b-p1',
            kind: 'paragraph',
            text: '多元回归表明技能可迁移性与总体满意度呈显著正向关联（见[[表:b-t1]]）。',
            evidenceId: '',
            valueColumn: 0,
          },
          {
            id: 'b-t1',
            kind: 'table',
            text: '核心多元回归三线表',
            evidenceId: 'res-ols-1',
            valueColumn: 1,
          },
        ],
      },
    ],
    quality: {
      version: 1,
      results: [
        {
          id: 'res-ols-1',
          title: '核心多元回归三线表',
          sourceName: 'wuhan.csv',
          sourceUrl: '',
          sourceHash: 'a'.repeat(64),
          resultHash: 'deadbeef'.repeat(8),
          classification: 'user_provided',
          method: 'regression',
          n: 360,
          total: 384,
          headers: ['自变量', '系数 β', 'p 值'],
          rows: [['技能可迁移性', 0.421, '< .001']],
          metrics: [{ label: '调整后 R²', value: 0.584 }],
          warnings: [],
        },
      ],
      findings: [],
    },
  };

  const html = await buildInteractiveLivePaperHtml(sampleReport);
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(!html.includes('<script>alert(1)</script>'), 'Must HTML-escape title XSS');
  assert.ok(html.includes('data-receipt-id="res-ols-1"'), 'Must render clickable SHA-256 receipt pill');
  assert.ok(html.includes('deadbeef'), 'Must embed exact SHA-256 resultHash in provenance drawer ledger');
  assert.ok(html.includes('表 1'), 'Must resolve [[表:b-t1]] to 表 1');
  assert.ok(html.includes('btn-theme'), 'Must include Dark/Light theme toggle');
});
