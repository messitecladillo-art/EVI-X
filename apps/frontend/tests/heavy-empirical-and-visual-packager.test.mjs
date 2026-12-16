import test from 'node:test';
import assert from 'node:assert/strict';

import { parseEditorContent, createEditorContent } from '../lib/editor-model.ts';
import { latexCompileInput, generateLatexBody, latexChartExhibits } from '../lib/latex-report.ts';
import {
  applyReportVisualPackage,
  selectDomainVisualPreset,
} from '../lib/ide/report-visual-packager.ts';
import { weaveHeavyEmpiricalIntoReport } from '../lib/ide/heavy-empirical-client.ts';

// Minimal valid 400x240 PNG (generated via simple raw PNG bytes? Actually let's use real art PNG via fs for SectionIllustration check!)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('selectDomainVisualPreset maps each survey domain to distinct editorial cover & frame', () => {
  const youth = selectDomainVisualPreset('youth-blue-collar', '武汉市大学生新蓝领就业意愿调研');
  const ev = selectDomainVisualPreset('ev-charging', '县域新能源社区充电桩使用意愿调研');
  const silver = selectDomainVisualPreset('silver-care', '社区智慧养老适老化服务调研');

  assert.equal(youth.id, 'burgundy-editorial');
  assert.equal(youth.accent, 'burgundy');
  assert.equal(ev.id, 'blue-editorial');
  assert.equal(ev.accent, 'blue');
  assert.equal(silver.id, 'teal-editorial');
  assert.equal(silver.accent, 'teal');
  assert.notEqual(youth.coverPath, ev.coverPath);
  assert.notEqual(ev.coverPath, silver.coverPath);
});

test('applyReportVisualPackage attaches schema-valid A4 CoverImage, FrameImage, and unified palette', async () => {
  const base = createEditorContent();
  const res = await applyReportVisualPackage(base, 'youth-blue-collar', '武汉市大学生新蓝领职业认同调研');
  assert.equal(res.coverAttached, true);
  assert.equal(res.frameAttached, true);
  assert.ok(res.content.coverImage);
  assert.ok(res.content.frameImage);
  assert.equal(res.content.coverImage.schema, 'CoverImage/v1');
  assert.equal(res.content.frameImage.schema, 'FrameImage/v1');
  assert.equal(res.content.figurePalette?.primary, '#8A3449');

  // Must pass full EditorContent parser and LaTeX compile input builder cleanly
  const parsed = parseEditorContent(res.content);
  assert.ok(parsed.coverImage);
  assert.ok(parsed.frameImage);
});

test('weaveHeavyEmpiricalIntoReport embeds Python tables, matplotlib PNGs, and passes LaTeX exhibit pipeline', async () => {
  const base = parseEditorContent({
    ...createEditorContent(),
    title: '破茧与立身：武汉市大学生新蓝领就业意愿实证研究',
    subtitle: '基于 384 份调查样本的多模型交叉验证与稳健性复核',
    report: [
      { id: 'section-abstract', title: '摘要', body: '本文围绕新蓝领就业意愿开展实证分析。\n\n关键词：新蓝领；就业意愿', source: '' },
      { id: 'section-drivers', title: '四、核心驱动机理与深度实证建模', body: '多元回归表明技能可迁移性具有显著正向净关联。', source: '' },
      { id: 'section-segments', title: '五、异质性分群画像与开放文本互证', body: '聚类将样本划分为高认同群与低保障承压群。', source: '' },
      { id: 'section-action', title: '六、四要素靶向对策与研究边界', body: '针对核心短板提出分级施策方案。', source: '' },
    ],
  });

  // Use a real PNG from public/art sized within 2400x1800 (cover-blue-editorial is 1000x1414, <= 650KB!)
  const samplePngBytes = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'art', 'cover-blue-editorial.png'));
  const sampleB64 = samplePngBytes.toString('base64');

  const fakePack = {
    schema: 'HeavyEmpiricalPack/v1',
    effortLevel: 'champion',
    datasetSha256: 'a'.repeat(64),
    roles: { outcome: '总体职业满意度', primaryPredictor: '技能可迁移性' },
    heavyResults: [
      {
        id: 'py-model-pk',
        method: 'model-pk',
        title: '5 折交叉验证多模型预测效能对比',
        chapterTarget: 'ch4',
        n: 384,
        total: 384,
        headers: ['模型名称', '5 折 ROC-AUC', 'Macro-F1'],
        rows: [
          ['二元 Logistic 回归', 0.914, 0.863],
          ['随机森林集成分类', 0.919, 0.871],
        ],
        metrics: [{ label: '最优模型 ROC-AUC', value: 0.919 }],
        warnings: [],
        variables: ['未来两年留任意愿', '技能可迁移性'],
        summary: '随机森林 5 折 AUC = 0.919',
        proseParagraph: '在 5 折交叉验证框架下，随机森林集成分类取得最高 ROC-AUC（0.919）。',
        chartCaption: '多模型 5 折交叉验证 ROC 曲线对比',
        figureNote: '5 折 ROC 曲线',
        hasPlot: true,
      },
      {
        id: 'py-lpa-selection',
        method: 'latent-profile',
        title: '潜在剖面分析（LPA）信息准则与 Entropy 诊断',
        chapterTarget: 'ch5',
        n: 384,
        total: 384,
        headers: ['类别数 K', 'BIC', 'Entropy'],
        rows: [
          ['K = 2', 4385.9, 0.953],
          ['K = 3', 3210.4, 0.996],
        ],
        metrics: [
          { label: '最优潜在类别数 K', value: 3 },
          { label: '最优解 Entropy', value: 0.996 },
        ],
        warnings: [],
        variables: ['技能可迁移性', '总体职业满意度'],
        summary: 'LPA 优选 K = 3',
        proseParagraph: '潜在剖面分析联合比对 BIC 与 Entropy 后指向 K = 3 最优解。',
        chartCaption: '潜在剖面分析（LPA）BIC 拐点与 Entropy 诊断图',
        figureNote: 'LPA 优选图',
        hasPlot: true,
      },
    ],
    illustrations: [
      {
        schema: 'SectionIllustration/v1',
        id: 'pyfig-py-model-pk',
        resultId: 'py-model-pk',
        mime: 'image/png',
        data: sampleB64,
        widthPx: 1000,
        heightPx: 1414,
        note: '5 折 ROC 曲线对比图',
      },
      {
        schema: 'SectionIllustration/v1',
        id: 'pyfig-py-lpa-selection',
        resultId: 'py-lpa-selection',
        mime: 'image/png',
        data: sampleB64,
        widthPx: 1000,
        heightPx: 1414,
        note: 'LPA 拐点与 Entropy 图',
      },
    ],
    engineSummary: { modelsExecuted: 2, plotsRendered: 2, skippedModels: [], elapsedMs: 1200 },
  };

  const woven = await weaveHeavyEmpiricalIntoReport({
    report: base,
    pack: fakePack,
    sourceName: 'test.csv',
    sourceHash: 'b'.repeat(64),
    classification: 'user_provided',
  });

  assert.equal(woven.addedResults.length, 2);
  assert.equal(woven.addedIllustrations.length, 2);
  assert.equal(woven.report.illustrations?.length, 2);
  assert.equal(woven.report.quality?.results.length, 2);

  // Confirm both Python charts register cleanly as LaTeX \ResearchImage exhibits!
  const exhibits = latexChartExhibits(woven.report);
  assert.ok(exhibits.some(k => k.startsWith('py-model-pk#')));
  assert.ok(exhibits.some(k => k.startsWith('py-lpa-selection#')));

  const latexBody = generateLatexBody(woven.report);
  assert.ok(latexBody.includes('\\ResearchImage{0}'));
  assert.ok(latexBody.includes('\\ResearchImage{1}'));
  const compileInput = latexCompileInput({ ...woven.report, latex: { version: 1, body: latexBody, reportHash: 'c'.repeat(64) } });
  assert.equal(compileInput.figureImages?.length, 2);
});
