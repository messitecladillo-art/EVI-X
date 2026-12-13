/**
 * Virtual project file system for the EviX Research IDE.
 * Projects a structured research workspace (report, questionnaire, dataset, models,
 * findings, LaTeX, visual art, slides, defense, submission bundle) into 5 folders
 * without duplicating or losing underlying state.
 */

import {
  applySafeFileRename,
  type EvixAssetCategory,
  type EvixDragAssetPayload,
} from '../agent/chat-attachments.ts';
import type { DatasetValue } from '../canvas/execute.ts';
import {
  parseEditorContent,
  sectionProseText,
  type EditorContent,
  type ReportSection,
} from '../editor-model.ts';
import type { Questionnaire } from '../questionnaire.ts';
import { reportPart } from '../report-format.ts';

export type VirtualFileKind =
  | 'references'
  | 'questionnaire'
  | 'sampling'
  | 'dataset'
  | 'models'
  | 'findings'
  | 'report'
  | 'latex'
  | 'page-art'
  | 'appendices'
  | 'slides'
  | 'defense'
  | 'export-bundle'
  | 'diff-review'
  | 'spill-viewer'
  | 'library'
  | 'artifact-shelf'
  | 'services'
  | 'projects';

export type IdeLibrarySubTabId =
  | 'cases'
  | 'resources'
  | 'rules'
  | 'canvas'
  | 'silicon'
  | 'exam';

export const IDE_LIBRARY_PATHS: Record<IdeLibrarySubTabId, string> = {
  cases: '__ide__/library/cases',
  resources: '__ide__/library/resources',
  rules: '__ide__/library/rules',
  canvas: '__ide__/library/canvas',
  silicon: '__ide__/library/silicon',
  exam: '__ide__/library/exam',
} as const;

export const IDE_ARTIFACT_SHELF_PATH = '__ide__/artifacts/shelf' as const;

export type IdePinnedShelfEntry = {
  path: string;
  name: string;
  shortLabel: string;
  badge: string;
  kind: 'library' | 'artifact-shelf';
  subTab?: IdeLibrarySubTabId;
  description: string;
  dragCategory: EvixAssetCategory;
  explorerVisible: boolean;
};

export const IDE_PINNED_LIBRARY_ENTRIES: readonly IdePinnedShelfEntry[] = [
  {
    path: IDE_LIBRARY_PATHS.cases,
    name: '历届获奖优秀范文库',
    shortLabel: '获奖优秀范文库 (205篇)',
    badge: '205 篇',
    kind: 'library',
    subTab: 'cases',
    description: '历届国奖实证范文结构拆解、方法路线与章节对照',
    dragCategory: 'document',
    explorerVisible: true,
  },
  {
    path: IDE_LIBRARY_PATHS.resources,
    name: '图表·三线表·县域图鉴库',
    shortLabel: '图表·三线表·2845县域图鉴',
    badge: '图鉴库',
    kind: 'library',
    subTab: 'resources',
    description: '出版级科研数据图、学术三线表、流程图与 2,845 县域风物志一键插入报告',
    dragCategory: 'chart',
    explorerVisible: true,
  },
  {
    path: IDE_LIBRARY_PATHS.rules,
    name: '国赛评分细则与红线库',
    shortLabel: '国赛评分细则与红线库',
    badge: '五维评分',
    kind: 'library',
    subTab: 'rules',
    description: '第十七届双卷排版要求、评审五维打分权重与常见扣分红线核查',
    dragCategory: 'document',
    explorerVisible: true,
  },
  {
    path: IDE_LIBRARY_PATHS.canvas,
    name: '研究逻辑与变量画布',
    shortLabel: '研究逻辑与变量画布',
    badge: '画布',
    kind: 'library',
    subTab: 'canvas',
    description: '研究问题、构念变量、抽样设计与统计检验链路的交互画布',
    dragCategory: 'diagram',
    explorerVisible: true,
  },
  {
    path: IDE_LIBRARY_PATHS.silicon,
    name: '硅基预调研演练',
    shortLabel: '硅基预调研演练',
    badge: '预调研',
    kind: 'library',
    subTab: 'silicon',
    description: '正式发卷前基于分层受访画像开展问卷预测试与跳题检验',
    dragCategory: 'dataset',
    explorerVisible: false,
  },
  {
    path: IDE_LIBRARY_PATHS.exam,
    name: '网考真题演练题库',
    shortLabel: '网考真题演练题库',
    badge: '真题库',
    kind: 'library',
    subTab: 'exam',
    description: '市场调查与统计分析知识网赛真题实训与知识点定位',
    dragCategory: 'text',
    explorerVisible: false,
  },
  {
    path: IDE_ARTIFACT_SHELF_PATH,
    name: '项目产出物与素材架',
    shortLabel: '项目产出物与图表素材架',
    badge: '素材架',
    kind: 'artifact-shelf',
    description: '集中管理封面、页框、统计图表与本地图片，支持直接重命名与拖入对话',
    dragCategory: 'image',
    explorerVisible: true,
  },
] as const;

export function resolveLibrarySubTabFromPath(path: string): IdeLibrarySubTabId {
  const clean = path.trim();
  for (const entry of IDE_PINNED_LIBRARY_ENTRIES) {
    if (entry.kind === 'library' && entry.subTab && entry.path === clean) {
      return entry.subTab;
    }
  }
  const suffix = clean.replace(/^__ide__\/library\//u, '');
  if (
    suffix === 'cases' ||
    suffix === 'resources' ||
    suffix === 'rules' ||
    suffix === 'canvas' ||
    suffix === 'silicon' ||
    suffix === 'exam'
  ) {
    return suffix;
  }
  return 'cases';
}

export function findPinnedShelfEntry(path: string): IdePinnedShelfEntry | undefined {
  return IDE_PINNED_LIBRARY_ENTRIES.find(entry => entry.path === path);
}

export function buildPinnedEntryDragPayload(entry: IdePinnedShelfEntry): EvixDragAssetPayload {
  return {
    name: entry.name,
    category: entry.dragCategory,
    mime: 'application/json',
    origin: '00_优秀资料与素材库',
    artifactId: entry.path,
    excerpt: `${entry.badge} · ${entry.description}`,
  };
}

export type VirtualChapterAnchor = {
  id: string;
  title: string;
};

export type VirtualFileNode = {
  path: string;
  name: string;
  defaultName: string;
  folderId: string;
  folderLabel: string;
  kind: VirtualFileKind;
  badge: string;
  description: string;
  chapters?: VirtualChapterAnchor[];
};

export type VirtualFolderNode = {
  id: string;
  label: string;
  files: VirtualFileNode[];
};

export type VirtualTree = {
  projectTitle: string;
  folders: VirtualFolderNode[];
  files: VirtualFileNode[];
};

export type IdeProjectSnapshot = {
  projectTitle: string;
  report: EditorContent;
  design: Questionnaire | null;
  dataset: DatasetValue | null;
  customNames?: Record<string, string>;
};

export type WorkspaceSectionDiff = {
  id: string;
  title: string;
  before: string;
  after: string;
};

export type WorkspaceFileChange = {
  path: string;
  name: string;
  kind: VirtualFileKind;
  status: 'added' | 'modified';
  addedChars: number;
  removedChars: number;
  summary: string;
  sectionDiffs?: WorkspaceSectionDiff[];
};

export type WorkspaceChangeSet = {
  id: string;
  totalChanged: number;
  totalAddedChars: number;
  totalRemovedChars: number;
  files: WorkspaceFileChange[];
};

export const VIRTUAL_FILE_PATHS = {
  references: '01_文献与选题/references.bib.json',
  questionnaire: '02_问卷与抽样/questionnaire.survey',
  sampling: '02_问卷与抽样/sampling.plan',
  dataset: '03_数据与模型/dataset.csv',
  models: '03_数据与模型/models.results',
  findings: '03_数据与模型/findings.evidence',
  report: '04_报告与排版/report.doc',
  latex: '04_报告与排版/main.tex',
  pageArt: '04_报告与排版/cover_frame.art',
  appendices: '04_报告与排版/appendices.doc',
  slides: '05_路演与交付/slides.deck',
  defense: '05_路演与交付/defense_600s.md',
  exportBundle: '05_路演与交付/submission.bundle',
} as const;

const VIRTUAL_EXT_RE = /\.(bib\.json|survey|plan|csv|tsv|xlsx|sav|results|evidence|doc|tex|art|deck|md|bundle|json)$/iu;

function splitVirtualName(filename: string): { stem: string; ext: string } {
  const clean = filename.trim();
  const match = VIRTUAL_EXT_RE.exec(clean);
  if (!match || match.index === 0) {
    return { stem: clean, ext: '' };
  }
  return {
    stem: clean.slice(0, match.index),
    ext: clean.slice(match.index),
  };
}

function isAppendixSection(section: Pick<ReportSection, 'id' | 'title'>): boolean {
  return (
    reportPart(section.title) === 'appendix' ||
    /^(?:s-appendix|appendix)/iu.test(section.id) ||
    /^附录/u.test(section.title.trim())
  );
}

function resolveDisplayName(
  customNames: Readonly<Record<string, string>> | undefined,
  path: string,
  defaultName: string,
): string {
  const custom = customNames?.[path];
  return typeof custom === 'string' && custom.trim() ? custom.trim() : defaultName;
}

export function projectToVirtualTree(snapshot: IdeProjectSnapshot): VirtualTree {
  const { report, design, dataset, customNames } = snapshot;
  const refsCount = report.references?.length ?? 0;
  const qCount = design?.questions?.length ?? 0;
  const registeredResults = report.quality?.results ?? [];
  let effectiveRows = dataset?.table.rows.length ?? 0;
  if (effectiveRows === 0 && registeredResults.length > 0) {
    const qcResult = registeredResults.find(
      r =>
        (r.method === 'quality-control' ||
          r.id.toLowerCase().includes('qc') ||
          /清洗|质控|质量控制/u.test(r.title)) &&
        typeof r.n === 'number' &&
        Number.isFinite(r.n) &&
        r.n > 0,
    );
    effectiveRows = qcResult
      ? qcResult.n
      : registeredResults.reduce(
          (maxN, r) => (typeof r.n === 'number' && Number.isFinite(r.n) && r.n > maxN ? r.n : maxN),
          0,
        );
  }
  const resultsCount = registeredResults.length;
  const findingsCount = report.quality?.findings?.length ?? 0;
  const mainSections = report.report.filter(s => !isAppendixSection(s));
  const appendixSections = report.report.filter(s => isAppendixSection(s));
  const slidesCount = report.slides.length;
  const defaultDatasetName = dataset?.name?.trim() || 'clean_dataset.csv';

  const makeNode = (
    path: string,
    defaultName: string,
    folderId: string,
    folderLabel: string,
    kind: VirtualFileKind,
    badge: string,
    description: string,
    chapters?: VirtualChapterAnchor[],
  ): VirtualFileNode => ({
    path,
    defaultName,
    name: resolveDisplayName(customNames, path, defaultName),
    folderId,
    folderLabel,
    kind,
    badge,
    description,
    ...(chapters ? { chapters } : {}),
  });

  const folders: VirtualFolderNode[] = [
    {
      id: '01_文献与选题',
      label: '01_文献与选题',
      files: [
        makeNode(
          VIRTUAL_FILE_PATHS.references,
          'references.bib.json',
          '01_文献与选题',
          '01_文献与选题',
          'references',
          `${refsCount} 篇`,
          'GB/T 7714 参考文献库与选题诊断',
        ),
      ],
    },
    {
      id: '02_问卷与抽样',
      label: '02_问卷与抽样',
      files: [
        makeNode(
          VIRTUAL_FILE_PATHS.questionnaire,
          'questionnaire.survey',
          '02_问卷与抽样',
          '02_问卷与抽样',
          'questionnaire',
          `${qCount} 题`,
          '构念量表、跳题路由与问卷防偏核查',
        ),
        makeNode(
          VIRTUAL_FILE_PATHS.sampling,
          'sampling.plan',
          '02_问卷与抽样',
          '02_问卷与抽样',
          'sampling',
          effectiveRows > 0 ? `n=${effectiveRows}` : '抽样方案',
          '多阶段分层抽样、样本量与设计效应',
        ),
      ],
    },
    {
      id: '03_数据与模型',
      label: '03_数据与模型',
      files: [
        makeNode(
          VIRTUAL_FILE_PATHS.dataset,
          defaultDatasetName,
          '03_数据与模型',
          '03_数据与模型',
          'dataset',
          `n=${effectiveRows}`,
          '调查数据表与四阶质控台账',
        ),
        makeNode(
          VIRTUAL_FILE_PATHS.models,
          'models.results',
          '03_数据与模型',
          '03_数据与模型',
          'models',
          `${resultsCount} 模型`,
          '已登记统计计算结果与校验指纹',
        ),
        makeNode(
          VIRTUAL_FILE_PATHS.findings,
          'findings.evidence',
          '03_数据与模型',
          '03_数据与模型',
          'findings',
          `${findingsCount} 发现`,
          '核心研究发现、证据引用与行动建议',
        ),
      ],
    },
    {
      id: '04_报告与排版',
      label: '04_报告与排版',
      files: [
        makeNode(
          VIRTUAL_FILE_PATHS.report,
          'report.doc',
          '04_报告与排版',
          '04_报告与排版',
          'report',
          `${mainSections.length} 节`,
          '报告正文、三线表与图表排版稿',
          mainSections.map(s => ({ id: s.id, title: s.title || '未命名章节' })),
        ),
        makeNode(
          VIRTUAL_FILE_PATHS.latex,
          'main.tex',
          '04_报告与排版',
          '04_报告与排版',
          'latex',
          'CTeX · PDF',
          'CTeX 学术排版源码与 PDF 编译',
        ),
        makeNode(
          VIRTUAL_FILE_PATHS.pageArt,
          'cover_frame.art',
          '04_报告与排版',
          '04_报告与排版',
          'page-art',
          '封面·页框',
          '报告封面艺术、A4 页框与全文配色',
        ),
        makeNode(
          VIRTUAL_FILE_PATHS.appendices,
          'appendices.doc',
          '04_报告与排版',
          '04_报告与排版',
          'appendices',
          `${appendixSections.length} 节`,
          '独立附录卷、变量编码表与辅助说明',
          appendixSections.map(s => ({ id: s.id, title: s.title || '未命名附录' })),
        ),
      ],
    },
    {
      id: '05_路演与交付',
      label: '05_路演与交付',
      files: [
        makeNode(
          VIRTUAL_FILE_PATHS.slides,
          'slides.deck',
          '05_路演与交付',
          '05_路演与交付',
          'slides',
          `${slidesCount} 页`,
          '10 页路演答辩幻灯片与讲稿备注',
        ),
        makeNode(
          VIRTUAL_FILE_PATHS.defense,
          'defense_600s.md',
          '05_路演与交付',
          '05_路演与交付',
          'defense',
          '600 秒',
          '600 秒陈述配速与评委追问防守手卡',
        ),
        makeNode(
          VIRTUAL_FILE_PATHS.exportBundle,
          'submission.bundle',
          '05_路演与交付',
          '05_路演与交付',
          'export-bundle',
          '双卷交付',
          '第十七届双卷交付包与提交前匿名体检',
        ),
      ],
    },
  ];

  const files = folders.flatMap(folder => folder.files);
  const title = snapshot.projectTitle.trim() || report.title.trim() || '未命名实证项目';
  return { projectTitle: title, folders, files };
}

export function renameVirtualFileNode(
  customNames: Readonly<Record<string, string>>,
  path: string,
  rawNextName: string,
  currentName?: string,
): Record<string, string> {
  const baseCurrent = (currentName || customNames[path] || path.split('/').pop() || '未命名文件').trim();
  const { ext: originalExt } = splitVirtualName(baseCurrent);
  const sanitized = applySafeFileRename(baseCurrent, rawNextName, { lockExt: true });

  let finalName = sanitized;
  if (originalExt && !finalName.toLowerCase().endsWith(originalExt.toLowerCase())) {
    const { stem: inputStem } = splitVirtualName(finalName);
    const cleanStem = inputStem.replace(/^\.+|\.+$/gu, '').trim();
    finalName = cleanStem ? `${cleanStem}${originalExt}` : baseCurrent;
  }

  return {
    ...customNames,
    [path]: finalName,
  };
}

function measureLineCharDelta(beforeText: string, afterText: string): { addedChars: number; removedChars: number } {
  if (beforeText === afterText) return { addedChars: 0, removedChars: 0 };
  const beforeLines = beforeText.split(/\r?\n/u).map(l => l.trim()).filter(Boolean);
  const afterLines = afterText.split(/\r?\n/u).map(l => l.trim()).filter(Boolean);
  const beforeCounts = new Map<string, number>();
  for (const line of beforeLines) {
    beforeCounts.set(line, (beforeCounts.get(line) ?? 0) + 1);
  }
  const afterCounts = new Map<string, number>();
  for (const line of afterLines) {
    afterCounts.set(line, (afterCounts.get(line) ?? 0) + 1);
  }
  let addedChars = 0;
  let removedChars = 0;
  for (const [line, count] of afterCounts.entries()) {
    const prev = beforeCounts.get(line) ?? 0;
    if (count > prev) addedChars += (count - prev) * line.length;
  }
  for (const [line, count] of beforeCounts.entries()) {
    const next = afterCounts.get(line) ?? 0;
    if (count > next) removedChars += (count - next) * line.length;
  }
  if (addedChars === 0 && removedChars === 0) {
    const diff = afterText.length - beforeText.length;
    if (diff >= 0) addedChars = Math.max(1, diff);
    else removedChars = Math.abs(diff);
  }
  return { addedChars, removedChars };
}

function sectionTextForDiff(section: ReportSection): string {
  const parts = [sectionProseText(section)];
  if (section.source.trim()) parts.push(`来源：${section.source.trim()}`);
  return parts.filter(Boolean).join('\n');
}

function computeSectionGroupChange(
  path: string,
  name: string,
  kind: VirtualFileKind,
  beforeSections: readonly ReportSection[],
  afterSections: readonly ReportSection[],
): WorkspaceFileChange | null {
  const beforeMap = new Map(beforeSections.map(s => [s.id, s]));
  const afterMap = new Map(afterSections.map(s => [s.id, s]));
  const diffs: WorkspaceSectionDiff[] = [];
  let addedChars = 0;
  let removedChars = 0;
  let addedCount = 0;
  let updatedCount = 0;

  for (const afterSec of afterSections) {
    const beforeSec = beforeMap.get(afterSec.id);
    const beforeBody = beforeSec ? sectionTextForDiff(beforeSec) : '';
    const afterBody = sectionTextForDiff(afterSec);
    if (!beforeSec) {
      addedCount += 1;
      addedChars += Math.max(1, afterBody.length + afterSec.title.length);
      diffs.push({ id: afterSec.id, title: afterSec.title || '新增章节', before: '', after: afterBody });
    } else if (beforeSec.title !== afterSec.title || beforeBody !== afterBody) {
      updatedCount += 1;
      const delta = measureLineCharDelta(beforeBody, afterBody);
      addedChars += delta.addedChars;
      removedChars += delta.removedChars;
      diffs.push({ id: afterSec.id, title: afterSec.title || beforeSec.title, before: beforeBody, after: afterBody });
    }
  }

  for (const beforeSec of beforeSections) {
    if (!afterMap.has(beforeSec.id)) {
      const beforeBody = sectionTextForDiff(beforeSec);
      removedChars += Math.max(1, beforeBody.length + beforeSec.title.length);
      diffs.push({ id: beforeSec.id, title: beforeSec.title, before: beforeBody, after: '' });
    }
  }

  if (!diffs.length) return null;
  const status: 'added' | 'modified' = beforeSections.length === 0 ? 'added' : 'modified';
  const summaryParts: string[] = [];
  if (addedCount) summaryParts.push(`新增 ${addedCount} 节`);
  if (updatedCount) summaryParts.push(`更新 ${updatedCount} 节`);
  const removedCount = diffs.length - addedCount - updatedCount;
  if (removedCount > 0) summaryParts.push(`移除 ${removedCount} 节`);

  return {
    path,
    name,
    kind,
    status,
    addedChars,
    removedChars,
    summary: summaryParts.join('，') || '更新章节内容',
    sectionDiffs: diffs,
  };
}

export function computeWorkspaceChangeSet(
  before: IdeProjectSnapshot,
  after: IdeProjectSnapshot,
): WorkspaceChangeSet {
  const afterTree = projectToVirtualTree(after);
  const nameOf = (path: string, fallback: string) =>
    afterTree.files.find(f => f.path === path)?.name ?? fallback;

  const files: WorkspaceFileChange[] = [];

  // 1. references.bib.json
  const beforeRefs = JSON.stringify(before.report.references ?? []);
  const afterRefs = JSON.stringify(after.report.references ?? []);
  if (beforeRefs !== afterRefs) {
    const beforeCount = before.report.references?.length ?? 0;
    const afterCount = after.report.references?.length ?? 0;
    const delta = measureLineCharDelta(beforeRefs, afterRefs);
    files.push({
      path: VIRTUAL_FILE_PATHS.references,
      name: nameOf(VIRTUAL_FILE_PATHS.references, 'references.bib.json'),
      kind: 'references',
      status: beforeCount === 0 ? 'added' : 'modified',
      addedChars: delta.addedChars,
      removedChars: delta.removedChars,
      summary: `参考文献条目由 ${beforeCount} 条更新为 ${afterCount} 条`,
    });
  }

  // 2. questionnaire.survey
  const beforeDesignJson = before.design ? JSON.stringify(before.design) : '';
  const afterDesignJson = after.design ? JSON.stringify(after.design) : '';
  if (beforeDesignJson !== afterDesignJson && after.design) {
    const beforeQ = before.design?.questions.length ?? 0;
    const afterQ = after.design.questions.length;
    const delta = measureLineCharDelta(beforeDesignJson, afterDesignJson);
    files.push({
      path: VIRTUAL_FILE_PATHS.questionnaire,
      name: nameOf(VIRTUAL_FILE_PATHS.questionnaire, 'questionnaire.survey'),
      kind: 'questionnaire',
      status: !before.design || beforeQ <= 1 ? 'added' : 'modified',
      addedChars: delta.addedChars,
      removedChars: delta.removedChars,
      summary: `问卷方案共 ${afterQ} 道题（原 ${beforeQ} 道）`,
    });
  }

  // 3. dataset.csv
  const beforeDsKey = before.dataset
    ? `${before.dataset.sourceHash}:${before.dataset.table.rows.length}:${before.dataset.lineage.join('|')}`
    : '';
  const afterDsKey = after.dataset
    ? `${after.dataset.sourceHash}:${after.dataset.table.rows.length}:${after.dataset.lineage.join('|')}`
    : '';
  if (beforeDsKey !== afterDsKey && after.dataset) {
    const beforeRows = before.dataset?.table.rows.length ?? 0;
    const afterRows = after.dataset.table.rows.length;
    const afterCols = after.dataset.table.headers.length;
    files.push({
      path: VIRTUAL_FILE_PATHS.dataset,
      name: nameOf(VIRTUAL_FILE_PATHS.dataset, after.dataset.name || 'clean_dataset.csv'),
      kind: 'dataset',
      status: before.dataset ? 'modified' : 'added',
      addedChars: Math.max(1, afterRows * afterCols * 2),
      removedChars: Math.max(0, (beforeRows - afterRows) * Math.max(1, afterCols)),
      summary: `数据集 ${after.dataset.name}（${afterRows} 行 × ${afterCols} 列）`,
    });
  }

  // 4. models.results
  const beforeRes = before.report.quality?.results ?? [];
  const afterRes = after.report.quality?.results ?? [];
  const beforeResJson = JSON.stringify(beforeRes);
  const afterResJson = JSON.stringify(afterRes);
  if (beforeResJson !== afterResJson) {
    const delta = measureLineCharDelta(beforeResJson, afterResJson);
    const addedModels = Math.max(0, afterRes.length - beforeRes.length);
    files.push({
      path: VIRTUAL_FILE_PATHS.models,
      name: nameOf(VIRTUAL_FILE_PATHS.models, 'models.results'),
      kind: 'models',
      status: beforeRes.length === 0 ? 'added' : 'modified',
      addedChars: delta.addedChars,
      removedChars: delta.removedChars,
      summary: addedModels > 0
        ? `新增登记 ${addedModels} 项统计模型结果（累计 ${afterRes.length} 项）`
        : `更新统计模型登记结果（共 ${afterRes.length} 项）`,
    });
  }

  // 5. findings.evidence
  const beforeFind = before.report.quality?.findings ?? [];
  const afterFind = after.report.quality?.findings ?? [];
  const beforeFindJson = JSON.stringify(beforeFind);
  const afterFindJson = JSON.stringify(afterFind);
  if (beforeFindJson !== afterFindJson) {
    const delta = measureLineCharDelta(beforeFindJson, afterFindJson);
    files.push({
      path: VIRTUAL_FILE_PATHS.findings,
      name: nameOf(VIRTUAL_FILE_PATHS.findings, 'findings.evidence'),
      kind: 'findings',
      status: beforeFind.length === 0 ? 'added' : 'modified',
      addedChars: delta.addedChars,
      removedChars: delta.removedChars,
      summary: `研究发现条目由 ${beforeFind.length} 条更新为 ${afterFind.length} 条`,
    });
  }

  // 6. report.doc (main sections + title/subtitle)
  const beforeMain = before.report.report.filter(s => !isAppendixSection(s));
  const afterMain = after.report.report.filter(s => !isAppendixSection(s));
  const reportChange = computeSectionGroupChange(
    VIRTUAL_FILE_PATHS.report,
    nameOf(VIRTUAL_FILE_PATHS.report, 'report.doc'),
    'report',
    beforeMain,
    afterMain,
  );
  if (reportChange) {
    files.push(reportChange);
  } else if (before.report.title !== after.report.title || before.report.subtitle !== after.report.subtitle) {
    files.push({
      path: VIRTUAL_FILE_PATHS.report,
      name: nameOf(VIRTUAL_FILE_PATHS.report, 'report.doc'),
      kind: 'report',
      status: 'modified',
      addedChars: Math.max(1, after.report.title.length + after.report.subtitle.length),
      removedChars: before.report.title.length + before.report.subtitle.length,
      summary: `更新报告主副标题为“${after.report.title}”`,
      sectionDiffs: [
        {
          id: '__title__',
          title: '报告题名与副标题',
          before: `${before.report.title}\n${before.report.subtitle}`.trim(),
          after: `${after.report.title}\n${after.report.subtitle}`.trim(),
        },
      ],
    });
  }

  // 7. main.tex
  const beforeLatex = before.report.latex?.body ?? '';
  const afterLatex = after.report.latex?.body ?? '';
  if (beforeLatex !== afterLatex) {
    const delta = measureLineCharDelta(beforeLatex, afterLatex);
    files.push({
      path: VIRTUAL_FILE_PATHS.latex,
      name: nameOf(VIRTUAL_FILE_PATHS.latex, 'main.tex'),
      kind: 'latex',
      status: beforeLatex.trim().length === 0 ? 'added' : 'modified',
      addedChars: delta.addedChars,
      removedChars: delta.removedChars,
      summary: beforeLatex.trim().length === 0 ? '生成完整 CTeX 排版源码' : '同步更新 CTeX 排版源码',
    });
  }

  // 8. cover_frame.art
  const artSig = (r: EditorContent) =>
    JSON.stringify({
      cover: r.coverImage ? `${r.coverImage.data.length}:${r.coverImage.note}:${r.coverImage.data.slice(0, 48)}` : null,
      frameImg: r.frameImage ? `${r.frameImage.data.length}:${r.frameImage.note}:${r.frameImage.data.slice(0, 48)}` : null,
      frame: r.reportFrame ?? null,
      style: r.visualStyle ?? null,
    });
  if (artSig(before.report) !== artSig(after.report)) {
    files.push({
      path: VIRTUAL_FILE_PATHS.pageArt,
      name: nameOf(VIRTUAL_FILE_PATHS.pageArt, 'cover_frame.art'),
      kind: 'page-art',
      status: 'modified',
      addedChars: 120,
      removedChars: 0,
      summary: '更新报告封面、A4 页框或全文视觉配色',
    });
  }

  // 9. appendices.doc
  const beforeApp = before.report.report.filter(s => isAppendixSection(s));
  const afterApp = after.report.report.filter(s => isAppendixSection(s));
  const appChange = computeSectionGroupChange(
    VIRTUAL_FILE_PATHS.appendices,
    nameOf(VIRTUAL_FILE_PATHS.appendices, 'appendices.doc'),
    'appendices',
    beforeApp,
    afterApp,
  );
  if (appChange) {
    files.push(appChange);
  }

  // 10. slides.deck
  const beforeSlidesJson = JSON.stringify(before.report.slides);
  const afterSlidesJson = JSON.stringify(after.report.slides);
  if (beforeSlidesJson !== afterSlidesJson) {
    const slideDiffs: WorkspaceSectionDiff[] = [];
    const beforeSlideMap = new Map(before.report.slides.map(s => [s.id, s]));
    for (const slide of after.report.slides) {
      const prev = beforeSlideMap.get(slide.id);
      const prevText = prev ? `${prev.title}\n${prev.body}\n${prev.notes}`.trim() : '';
      const nextText = `${slide.title}\n${slide.body}\n${slide.notes}`.trim();
      if (prevText !== nextText) {
        slideDiffs.push({ id: slide.id, title: slide.title || '未命名页面', before: prevText, after: nextText });
      }
    }
    const delta = measureLineCharDelta(beforeSlidesJson, afterSlidesJson);
    files.push({
      path: VIRTUAL_FILE_PATHS.slides,
      name: nameOf(VIRTUAL_FILE_PATHS.slides, 'slides.deck'),
      kind: 'slides',
      status: before.report.slides.length <= 3 && after.report.slides.length > before.report.slides.length ? 'added' : 'modified',
      addedChars: delta.addedChars,
      removedChars: delta.removedChars,
      summary: `路演演示稿更新（共 ${after.report.slides.length} 页，改动 ${slideDiffs.length} 页）`,
      sectionDiffs: slideDiffs,
    });
  }

  const totalAddedChars = files.reduce((sum, f) => sum + f.addedChars, 0);
  const totalRemovedChars = files.reduce((sum, f) => sum + f.removedChars, 0);
  const id = `cs-${Date.now().toString(36)}-${files.length}`;

  return {
    id,
    totalChanged: files.length,
    totalAddedChars,
    totalRemovedChars,
    files,
  };
}

export function applySingleFileChangeToSnapshot(
  current: IdeProjectSnapshot,
  candidate: IdeProjectSnapshot,
  kind: VirtualFileKind,
): IdeProjectSnapshot {
  const nextReport: EditorContent = { ...current.report };
  let nextDesign = current.design;
  let nextDataset = current.dataset;

  switch (kind) {
    case 'references':
      if (candidate.report.references) nextReport.references = candidate.report.references;
      else delete nextReport.references;
      break;
    case 'questionnaire':
      nextDesign = candidate.design;
      break;
    case 'dataset':
      nextDataset = candidate.dataset;
      break;
    case 'models':
      if (candidate.report.quality) {
        nextReport.version = Math.max(nextReport.version, 2) as 1 | 2 | 3;
        nextReport.quality = {
          version: 1,
          results: candidate.report.quality.results,
          findings: current.report.quality?.findings ?? [],
        };
      }
      break;
    case 'findings':
      if (candidate.report.quality) {
        nextReport.version = Math.max(nextReport.version, 2) as 1 | 2 | 3;
        nextReport.quality = {
          version: 1,
          results: candidate.report.quality.results,
          findings: candidate.report.quality.findings,
        };
      }
      break;
    case 'report': {
      const currentAppendices = current.report.report.filter(s => isAppendixSection(s));
      const candidateMain = candidate.report.report.filter(s => !isAppendixSection(s));
      nextReport.title = candidate.report.title;
      nextReport.subtitle = candidate.report.subtitle;
      nextReport.report = [...candidateMain, ...currentAppendices];
      if (candidate.report.quality) {
        nextReport.version = Math.max(nextReport.version, candidate.report.version) as 1 | 2 | 3;
        nextReport.quality = candidate.report.quality;
      }
      break;
    }
    case 'appendices': {
      const currentMain = current.report.report.filter(s => !isAppendixSection(s));
      const candidateAppendices = candidate.report.report.filter(s => isAppendixSection(s));
      nextReport.report = [...currentMain, ...candidateAppendices];
      break;
    }
    case 'latex':
      if (candidate.report.latex) nextReport.latex = candidate.report.latex;
      else delete nextReport.latex;
      break;
    case 'page-art':
      nextReport.version = 3;
      if (candidate.report.coverImage) nextReport.coverImage = candidate.report.coverImage;
      if (candidate.report.frameImage) nextReport.frameImage = candidate.report.frameImage;
      if (candidate.report.reportFrame) nextReport.reportFrame = candidate.report.reportFrame;
      if (candidate.report.visualStyle) nextReport.visualStyle = candidate.report.visualStyle;
      break;
    case 'slides':
      nextReport.slides = candidate.report.slides;
      break;
    default:
      break;
  }

  let validated = nextReport;
  try {
    validated = parseEditorContent(nextReport);
  } catch {
    validated = nextReport;
  }

  return {
    projectTitle: candidate.projectTitle || current.projectTitle,
    report: validated,
    design: nextDesign,
    dataset: nextDataset,
    customNames: current.customNames,
  };
}

function kindToAssetCategory(kind: VirtualFileKind): EvixAssetCategory {
  switch (kind) {
    case 'dataset':
      return 'dataset';
    case 'models':
    case 'findings':
    case 'spill-viewer':
      return 'table';
    case 'page-art':
      return 'cover';
    case 'artifact-shelf':
      return 'image';
    case 'report':
    case 'appendices':
    case 'latex':
    case 'slides':
    case 'defense':
    case 'export-bundle':
    case 'library':
      return 'document';
    default:
      return 'text';
  }
}

export function buildVirtualFileDragPayload(node: VirtualFileNode): EvixDragAssetPayload {
  return {
    name: node.name,
    category: kindToAssetCategory(node.kind),
    mime: node.kind === 'dataset' ? 'text/csv' : 'application/json',
    origin: node.folderLabel,
    artifactId: node.path,
    excerpt: node.badge ? `${node.description}（${node.badge}）` : node.description,
  };
}
