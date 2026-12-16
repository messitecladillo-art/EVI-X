import test from 'node:test';
import assert from 'node:assert/strict';

import {
  composeSixChapterNationalAwardDraft,
  extractOpenTextCrossValidation,
  nameDomainClusterPersonas,
  resolveDomainActionProfile,
  sanitizeAwardAcademicProse,
} from '../lib/ide/empirical-prose-synthesizer.ts';
import { createEditorContent } from '../lib/editor-model.ts';
import { runIdeAgentWorkflow } from '../lib/ide/ide-agent-runner.ts';

test('resolveDomainActionProfile produces domain-native owners with zero generic boilerplate', () => {
  const blueCollar = resolveDomainActionProfile('武汉市大学生新蓝领就业动机与职业留任研究', ['职业认同', '留任意愿']);
  assert.equal(blueCollar.domainKey, 'youth-blue-collar');
  assert.match(blueCollar.primaryOwner, /人社/);
  assert.doesNotMatch(blueCollar.primaryOwner, /业务运营团队|一线服务承接部门/);

  const ev = resolveDomainActionProfile('县域新能源汽车公共充电服务满意度调研', ['快充等待时长', '坏桩率']);
  assert.equal(ev.domainKey, 'ev-charging');
  assert.match(ev.primaryOwner, /充电桩|能源/);
  assert.doesNotMatch(ev.primaryOwner, /业务运营团队|一线服务承接部门/);
});

test('nameDomainClusterPersonas produces unique vivid Chinese persona names without Cluster_0 prefixes', () => {
  const names = nameDomainClusterPersonas({
    centers: [
      [0.95, 0.88, 0.72],
      [-0.1, 0.65, -0.25],
      [-0.92, -0.84, -0.78],
    ],
    sizes: [120, 140, 100],
    totalN: 360,
    dimNames: ['职业尊严感', '薪资回报', '技能成长'],
    topic: '武汉市大学生新蓝领就业动机研究',
  });
  assert.equal(names.length, 3);
  const labels = names.map(n => n.label);
  assert.equal(new Set(labels).size, 3);
  for (const label of labels) {
    assert.doesNotMatch(label, /Cluster_|第\s*\d+\s*类|群体\d/i);
  }
});

test('extractOpenTextCrossValidation extracts verbatim quotes and computes pain vs positive outcome score gap', () => {
  const table = {
    headers: ['受访者ID', 'Persona', '总体满意度', '开放建议'],
    rows: [
      ['U01', '深耕型', '4.8', '只要技术能带走，我觉得这份工作很踏实也有成就感。'],
      ['U02', '深耕型', '4.6', '团队氛围很专业，收入满意，愿意长期扎根精进手艺。'],
      ['U03', '深耕型', '4.7', '拿到高级技师证书后挺体面，家里人现在也很认可。'],
      ['U04', '过渡型', '2.1', '每天加班太累了，缺乏社保兜底保障，总觉得没安全感。'],
      ['U05', '过渡型', '2.3', '工资不透明而且亲戚总有歧视压力，只是先过渡一下。'],
      ['U06', '过渡型', '2.2', '工作强度太大身体吃不消，缺乏晋升通道，一直很焦虑。'],
      ['U07', '乐天型', '3.6', '建议人社部门和企业联合推出更透明的技能津贴标准。'],
    ],
  };
  const cross = extractOpenTextCrossValidation({
    table,
    openTextColIndex: 3,
    outcomeColIndex: 2,
    missingCodes: [''],
  });
  assert.equal(cross.totalValidTexts, 7);
  assert.equal(cross.positiveCount, 3);
  assert.equal(cross.painCount, 3);
  assert.ok(cross.quotes.length >= 4);
  assert.ok(cross.positiveOutcomeMean !== null && cross.painOutcomeMean !== null);
  assert.ok(cross.outcomeGap !== null && cross.outcomeGap > 2.0);
});

test('runIdeAgentWorkflow builds clean 6-chapter report with distributed exhibits and zero generic owners', async () => {
  const rows = [];
  const zones = ['光谷片区', '经开片区', '江岸片区'];
  const personas = ['深耕型', '过渡型', '乐天型'];
  const pains = ['社保衔接不足;职业尊严焦虑', '晋升通道模糊;加班强度偏高', '技能认证不互通;薪资结构不透明'];
  const quotes = [
    '我要考取更高等级的职业证书，希望行业规范能跟上，提供完善社保体系更有荣誉感。',
    '做这份工作迫不得已先糊口，每天压力大得喘不过气，缺乏兜底保障，只是过渡期。',
    '只要技术能带走就不丢人，工作很踏实有成就感，希望政府增加技师津贴和培训补贴。',
  ];
  for (let i = 0; i < 96; i += 1) {
    const seg = i % 3;
    const base = seg === 0 ? 4.3 : seg === 2 ? 3.5 : 2.3;
    const j = ((i * 7) % 5 - 2) * 0.25;
    const clamp = v => Math.max(1, Math.min(5, Math.round(v)));
    const skill = clamp(base + j);
    const dignity = clamp(base + (seg === 1 ? -0.4 : 0.2) + j);
    const pay = clamp(3.3 + ((i % 4) - 1.5) * 0.5);
    const welfare = clamp(base - 0.3 + j);
    const sat = clamp(0.45 * skill + 0.35 * dignity + 0.2 * welfare);
    const stay = sat >= 4 || (seg === 0 && i % 5 !== 0) ? 1 : 0;
    const hours = seg === 1 ? 58 + (i % 7) : 44 + (i % 6);
    rows.push([
      `R${1000 + i}`,
      140 + (i % 90),
      zones[i % 3],
      personas[seg],
      skill,
      dignity,
      pay,
      welfare,
      sat,
      stay,
      hours,
      pains[seg],
      quotes[seg],
    ]);
  }
  const csvText = [
    '受访者ID,作答时长,片区,群体类型,技能成长评分,社会尊严感知,薪酬回报评分,保障透明评分,总体留任满意度,是否继续留任,周均工时,主要从业顾虑,开放访谈原声',
    ...rows.map(r => r.join(',')),
  ].join('\n');

  const snapshot = {
    projectTitle: '武汉市大学生新蓝领就业动机与职业留任研究',
    report: createEditorContent(),
    design: null,
    dataset: null,
    customNames: {},
  };

  const result = await runIdeAgentWorkflow({
    prompt: '@全流程成稿 请围绕武汉市大学生新蓝领就业动机与职业留任机制生成完整实证报告',
    snapshot,
    files: [{ name: '武汉新蓝领调研样本.csv', text: csvText }],
    mode: 'fast-rich',
  });

  assert.ok(result.candidate);
  const sections = result.candidate.report.report;
  const titles = sections.map(s => s.title);
  assert.ok(titles.includes('摘要'));
  assert.ok(titles.some(t => t.startsWith('一、')));
  assert.ok(titles.some(t => t.startsWith('二、')));
  assert.ok(titles.some(t => t.startsWith('三、')));
  assert.ok(titles.some(t => t.startsWith('四、')));
  assert.ok(titles.some(t => t.startsWith('五、')));
  assert.ok(titles.some(t => t.startsWith('六、')));
  assert.ok(titles.includes('参考文献'));

  // Verify exhibits are distributed across multiple chapters rather than dumped into one section
  const chaptersWithExhibits = sections.filter(s =>
    (s.blocks ?? []).some(b => b.kind === 'chart' || b.kind === 'table'),
  );
  assert.ok(chaptersWithExhibits.length >= 4, `Expected >=4 chapters with exhibits, got ${chaptersWithExhibits.length}`);

  // Verify zero generic boilerplate & zero p=0.000 & golden abstract length window
  const fullProse = sections
    .map(s => [s.body, ...(s.blocks ?? []).filter(b => b.kind === 'paragraph').map(b => b.text)].join('\n'))
    .join('\n');
  assert.doesNotMatch(fullProse, /业务运营团队|一线服务承接部门|由此可见|综上所述|全方位|赋能/);
  assert.doesNotMatch(fullProse, /p\s*=\s*0\.000/i);
  assert.doesNotMatch(fullProse, /Cluster_\d|第\s*1\s*类（/i);
  // Real open-text quote must appear verbatim inside Chapter 5
  const ch5 = sections.find(s => s.title.startsWith('五、'));
  assert.ok(ch5);
  assert.match(ch5.body, /受访者#/);

  const abs = sections.find(s => s.title === '摘要');
  const absVisible = abs.body
    .split(/\r?\n/u)
    .filter(l => !/^关键词[:：]/u.test(l.trim()))
    .join('')
    .replace(/\*\*([^*\r\n]{1,80}?)\*\*/gu, '$1')
    .replace(/\s+/gu, '').length;
  assert.ok(absVisible >= 850 && absVisible <= 1045, `Abstract length ${absVisible} outside single-page golden zone [850, 1045]`);
});

test('sanitizeAwardAcademicProse strips clichés and cross-sectional causal overreach cleanly', () => {
  const dirty = '由此可见，薪酬直接导致了留存率上升（p=0.000），综上所述建议业务运营团队全方位赋能。';
  const clean = sanitizeAwardAcademicProse(dirty);
  assert.doesNotMatch(clean, /由此可见|直接导致了|p=0\.000|综上所述|业务运营团队|全方位|赋能/);
  assert.match(clean, /p < \.001/);
});
