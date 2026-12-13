/**
 * @-mention skill/file/chapter registry and Ctrl+P / Ctrl+Shift+P Command Palette
 * definitions for the EviX Research IDE.
 */

import type { ReportSection } from '../editor-model.ts';
import type { VirtualFileNode } from './project-fs.ts';

export type IdeSkillDef = {
  id: string;
  mention: string;
  label: string;
  description: string;
  samplePrompt: string;
};

export const IDE_SKILLS: readonly IdeSkillDef[] = [
  {
    id: 'full-report',
    mention: '@全流程成稿',
    label: '全流程成稿',
    description: '串联四阶质控、核心建模、证据发现、报告正文与路演页生成完整候选版本',
    samplePrompt: '@全流程成稿 请基于当前数据完成四阶清洗、统计建模并生成报告候选稿',
  },
  {
    id: 'literature',
    mention: '@选题与文献',
    label: '选题与文献',
    description: '检索并核验符合 GB/T 7714 规范的学术文献，自动织入正文顺序编码引证',
    samplePrompt: '@选题与文献 请围绕当前课题检索核心学术文献并织入文献述评引证',
  },
  {
    id: 'questionnaire',
    mention: '@问卷设计',
    label: '问卷设计',
    description: '围绕研究问题生成筛选题、构念李克特量表、反向校验题与注意力质控题',
    samplePrompt: '@问卷设计 请围绕当前研究主题构建结构化问卷量表与跳题逻辑',
  },
  {
    id: 'cleaning',
    mention: '@四阶数据清洗',
    label: '四阶数据清洗',
    description: '执行作答时长、直线作答、注意力检验与重复答卷四阶筛查并登记清洗台账',
    samplePrompt: '@四阶数据清洗 请对当前数据表执行四阶质控筛查并生成清洗台账',
  },
  {
    id: 'modeling',
    mention: '@统计与因果建模',
    label: '统计与因果建模',
    description: '计算频数分布、描述统计、信度、多元回归、IPA 四象限与 K-means 聚类',
    samplePrompt: '@统计与因果建模 请基于已清洗样本运行全套核心统计模型并登记结果',
  },
  {
    id: 'polish',
    mention: '@国赛精修润色',
    label: '国赛精修润色',
    description: '按第十七届双卷与学术表达规范统一统计符号、因果边界与段落行文',
    samplePrompt: '@国赛精修润色 请对照国赛规范精修报告正文并清理不严谨因果措辞',
  },
  {
    id: 'award-skeleton',
    mention: '@国赛范文骨架',
    label: '国赛范文骨架',
    description: '套用 205 篇获奖范文论证母型、句长爆发度与因果克制叙事',
    samplePrompt: '@国赛范文骨架 请按民生政策与异质性响应母型重塑当前报告骨架与五步摘要',
  },
  {
    id: 'page-art',
    mention: '@封面与页框',
    label: '封面与页框',
    description: '配置 A4 页框几何、学术配色体系与封面视觉呈现',
    samplePrompt: '@封面与页框 请检查当前报告封面与 A4 页框配色方案',
  },
  {
    id: 'compile-pdf',
    mention: '@编译PDF',
    label: '编译PDF',
    description: '同步生成 CTeX 排版源码并准备一键在线编译 PDF 或下载源码压缩包',
    samplePrompt: '@编译PDF 请根据当前报告正文同步更新 main.tex 排版源码',
  },
  {
    id: 'defense',
    mention: '@答辩追问手卡',
    label: '答辩追问手卡',
    description: '依据已证实发现梳理 600 秒陈述配速要点与评委高频追问应答策略',
    samplePrompt: '@答辩追问手卡 请结合当前研究发现生成 600 秒路演备注与答辩追问要点',
  },
] as const;

export type AtMentionKind = 'skill' | 'file' | 'section';

export type AtMentionItem = {
  kind: AtMentionKind;
  id: string;
  label: string;
  detail: string;
  insertText: string;
  path?: string;
  anchor?: string;
};

export type IdeCommandActionId =
  | 'open-file'
  | 'open-library-cases'
  | 'open-library-resources'
  | 'open-library-rules'
  | 'open-library-canvas'
  | 'open-library-silicon'
  | 'open-library-exam'
  | 'open-artifact-shelf'
  | 'apply-award-skeleton'
  | 'search-verified-literature'
  | 'toggle-lock-section'
  | 'mount-local-folder'
  | 'sync-local-folder'
  | 'run-audit'
  | 'toggle-split'
  | 'toggle-dual-dock'
  | 'toggle-problems'
  | 'toggle-theme'
  | 'focus-agent'
  | 'open-projects'
  | 'open-services'
  | 'export-main-docx'
  | 'export-appendix-docx'
  | 'export-pptx'
  | 'export-latex'
  | 'export-bundle-zip'
  | 'export-backup-json';

export type CommandPaletteItem = {
  id: string;
  mode: 'file' | 'command';
  action: IdeCommandActionId;
  label: string;
  detail: string;
  shortcut?: string;
  path?: string;
  anchor?: string;
};

function fuzzyScore(haystack: string, needle: string): number {
  const h = haystack.toLowerCase();
  const n = needle.trim().toLowerCase();
  if (!n) return 1;
  if (h === n) return 100;
  if (h.startsWith(n)) return 85;
  const idx = h.indexOf(n);
  if (idx >= 0) return 65 - Math.min(30, idx);
  let pos = 0;
  for (let i = 0; i < n.length; i += 1) {
    const found = h.indexOf(n[i], pos);
    if (found < 0) return -1;
    pos = found + 1;
  }
  return 25;
}

export function matchAtMentions(
  query: string,
  nodes: readonly VirtualFileNode[],
  reportSections: readonly ReportSection[],
): AtMentionItem[] {
  const cleanQuery = query.replace(/^@/u, '').trim();

  const candidates: Array<{ score: number; order: number; item: AtMentionItem }> = [];

  for (const skill of IDE_SKILLS) {
    const score = Math.max(
      fuzzyScore(skill.label, cleanQuery),
      fuzzyScore(skill.mention, cleanQuery),
      fuzzyScore(skill.description, cleanQuery),
    );
    if (score >= 0) {
      candidates.push({
        score: score + 20,
        order: 0,
        item: {
          kind: 'skill',
          id: `skill:${skill.id}`,
          label: skill.mention,
          detail: skill.description,
          insertText: `${skill.mention} `,
        },
      });
    }
  }

  for (const node of nodes) {
    const score = Math.max(
      fuzzyScore(node.name, cleanQuery),
      fuzzyScore(node.path, cleanQuery),
      fuzzyScore(node.description, cleanQuery),
    );
    if (score >= 0) {
      candidates.push({
        score: score + 10,
        order: 1,
        item: {
          kind: 'file',
          id: `file:${node.path}`,
          label: `@${node.name}`,
          detail: `${node.folderLabel} · ${node.badge}`,
          insertText: `@${node.name} `,
          path: node.path,
        },
      });
    }
  }

  for (const sec of reportSections) {
    const title = sec.title.trim() || sec.id;
    const mentionLabel = `@report.doc#${title}`;
    const score = Math.max(
      fuzzyScore(title, cleanQuery),
      fuzzyScore(mentionLabel, cleanQuery),
    );
    if (score >= 0) {
      candidates.push({
        score,
        order: 2,
        item: {
          kind: 'section',
          id: `section:${sec.id}`,
          label: mentionLabel,
          detail: '报告正文指定章节',
          insertText: `${mentionLabel} `,
          path: '04_报告与排版/report.doc',
          anchor: sec.id,
        },
      });
    }
  }

  return candidates
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, 18)
    .map(entry => entry.item);
}

export function buildCommandPaletteItems(
  nodes: readonly VirtualFileNode[],
  reportSections: readonly ReportSection[],
): CommandPaletteItem[] {
  const fileItems: CommandPaletteItem[] = nodes.map(node => ({
    id: `open:${node.path}`,
    mode: 'file',
    action: 'open-file',
    label: node.name,
    detail: `${node.folderLabel} · ${node.badge}`,
    path: node.path,
  }));

  const chapterItems: CommandPaletteItem[] = reportSections.map(sec => ({
    id: `chapter:${sec.id}`,
    mode: 'file',
    action: 'open-file',
    label: `report.doc # ${sec.title || sec.id}`,
    detail: '跳转至正文对应章节',
    path: '04_报告与排版/report.doc',
    anchor: sec.id,
  }));

  const commandItems: CommandPaletteItem[] = [
    {
      id: 'cmd:open-library-cases',
      mode: 'command',
      action: 'open-library-cases',
      label: '打开历届获奖优秀案例库',
      detail: '浏览 205 篇历届正大杯国奖范文结构拆解、方法体系与论证写法',
    },
    {
      id: 'cmd:apply-award-skeleton',
      mode: 'command',
      action: 'apply-award-skeleton',
      label: '套用国赛获奖范文论证骨架与去模板味精修',
      detail: '匹配 205 篇国奖六大论证母型，重塑五步单页摘要、章节悬念桥与四要素对策',
    },
    {
      id: 'cmd:search-verified-literature',
      mode: 'command',
      action: 'search-verified-literature',
      label: '检索经核验学术文献并织入 GB/T 7714 引证',
      detail: '围绕当前研究主题检索规范参考文献、更新 references.bib.json 并织入正文角标',
    },
    {
      id: 'cmd:toggle-lock-section',
      mode: 'command',
      action: 'toggle-lock-section',
      label: '锁定或解锁当前报告章节（防改写保护）',
      detail: '保护已定稿章节在后续整篇润色、骨架重塑或扩写中保持零改动',
    },
    {
      id: 'cmd:open-library-resources',
      mode: 'command',
      action: 'open-library-resources',
      label: '打开科研图表·三线表·2845县域图鉴库',
      detail: '浏览 503 项科研图表/三线表/流程图与 2,845 县域风物志并一键插入报告',
    },
    {
      id: 'cmd:open-library-rules',
      mode: 'command',
      action: 'open-library-rules',
      label: '打开国赛五维评分细则库',
      detail: '查看第十七届双卷格式标准、五维评审权重与红线扣分项',
    },
    {
      id: 'cmd:open-library-canvas',
      mode: 'command',
      action: 'open-library-canvas',
      label: '打开研究逻辑画布',
      detail: '推演研究问题、变量构念、抽样设计与统计检验完整链路',
    },
    {
      id: 'cmd:open-library-silicon',
      mode: 'command',
      action: 'open-library-silicon',
      label: '打开硅基预调研演练',
      detail: '在正式投放问卷前开展受访画像预测试与跳题压力核查',
    },
    {
      id: 'cmd:open-library-exam',
      mode: 'command',
      action: 'open-library-exam',
      label: '打开网考真题题库',
      detail: '练习市场调查与统计分析知识网赛历年真题与深度解析',
    },
    {
      id: 'cmd:open-artifact-shelf',
      mode: 'command',
      action: 'open-artifact-shelf',
      label: '打开项目产出物与图表素材架',
      detail: '管理封面、页框、图表与本地导入图片，支持重命名与直接拖入对话',
    },
    {
      id: 'cmd:mount-local-folder',
      mode: 'command',
      action: 'mount-local-folder',
      label: '挂载本地目录（双向实时同步）',
      detail: '连接本机真实文件夹，与桌面 VS Code 编辑器双向同步文稿与数据',
    },
    {
      id: 'cmd:sync-local-folder',
      mode: 'command',
      action: 'sync-local-folder',
      label: '立即同步本地挂载目录',
      detail: '从已挂载的本机文件夹拉取外部修改并写出最新工作区文件',
    },
    {
      id: 'cmd:run-audit',
      mode: 'command',
      action: 'run-audit',
      label: '运行全报告合规体检',
      detail: '检查章节完整度、统计指纹与 65 页红线并打开问题抽屉',
    },
    {
      id: 'cmd:toggle-split',
      mode: 'command',
      action: 'toggle-split',
      label: '切换左右分屏对比',
      detail: '在编辑器画布中并排打开两个研究视图',
      shortcut: 'Ctrl+\\',
    },
    {
      id: 'cmd:toggle-dual-dock',
      mode: 'command',
      action: 'toggle-dual-dock',
      label: '切换双侧栏同开布局',
      detail: '左侧对话 + 中央编辑画布 + 右侧文件大纲同时显示',
    },
    {
      id: 'cmd:toggle-problems',
      mode: 'command',
      action: 'toggle-problems',
      label: '切换底部体检问题抽屉',
      detail: '显示或收起报告体检与风险清单',
      shortcut: 'Ctrl+J',
    },
    {
      id: 'cmd:focus-agent',
      mode: 'command',
      action: 'focus-agent',
      label: '聚焦研究助手对话输入框',
      detail: '打开左侧对话栏并定位至指令输入框',
      shortcut: 'Ctrl+L',
    },
    {
      id: 'cmd:toggle-theme',
      mode: 'command',
      action: 'toggle-theme',
      label: '切换浅色与深色主题',
      detail: '即时切换 IDE 明暗外观模式',
    },
    {
      id: 'cmd:open-projects',
      mode: 'command',
      action: 'open-projects',
      label: '打开云端项目管理',
      detail: '切换项目、邀请赛队成员或同步云端版本',
    },
    {
      id: 'cmd:open-services',
      mode: 'command',
      action: 'open-services',
      label: '打开算力与账号服务',
      detail: '查看赛队算力余额、激活码核销与消费账单',
    },
    {
      id: 'cmd:export-main-docx',
      mode: 'command',
      action: 'export-main-docx',
      label: '导出 Word 正本卷 (.docx)',
      detail: '按第十七届排版规范导出报告正本卷',
    },
    {
      id: 'cmd:export-appendix-docx',
      mode: 'command',
      action: 'export-appendix-docx',
      label: '导出 Word 独立附录卷 (.docx)',
      detail: '单独导出问卷、编码表与清洗台账独立附录卷',
    },
    {
      id: 'cmd:export-pptx',
      mode: 'command',
      action: 'export-pptx',
      label: '导出路演演示文稿 (.pptx)',
      detail: '导出宽屏演示文稿及讲稿备注',
    },
    {
      id: 'cmd:export-latex',
      mode: 'command',
      action: 'export-latex',
      label: '导出 LaTeX 源码包 (.zip)',
      detail: '下载 CTeX 排版主文件及矢量配图资源',
    },
    {
      id: 'cmd:export-bundle-zip',
      mode: 'command',
      action: 'export-bundle-zip',
      label: '导出第十七届双卷交付包 (.zip)',
      detail: '一键打包正本卷、独立附录卷、路演稿、答辩手卡与校验清单',
    },
    {
      id: 'cmd:export-backup-json',
      mode: 'command',
      action: 'export-backup-json',
      label: '导出工程备份 (.json)',
      detail: '下载当前完整报告与研究证据 JSON 备份文件',
    },
  ];

  return [...fileItems, ...chapterItems, ...commandItems];
}

export function filterCommandPaletteItems(
  items: readonly CommandPaletteItem[],
  rawQuery: string,
): CommandPaletteItem[] {
  const trimmed = rawQuery.trim();
  const commandMode = trimmed.startsWith('>');
  const query = commandMode ? trimmed.slice(1).trim() : trimmed;
  const scoped = commandMode ? items.filter(i => i.mode === 'command') : items;
  if (!query) return scoped.slice(0, 20);

  return scoped
    .map(item => ({
      item,
      score: Math.max(fuzzyScore(item.label, query), fuzzyScore(item.detail, query)),
    }))
    .filter(x => x.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 20)
    .map(x => x.item);
}
