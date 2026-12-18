'use client';

import dynamic from 'next/dynamic';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useHostedSession } from '@/components/hosted/HostedSession';
import type { PaperAnnotation, PaperSelectionAction } from '@/components/editors/ReportPaper';
import { useKnowledge } from '@/components/knowledge/KnowledgeProvider';
import { useWorkbenchModules } from '@/components/useWorkbenchModules';
import { WorkbenchNavProvider, type WorkbenchNav } from '@/components/workbench/nav-context';
import {
  saveTheme,
  switchTheme,
  ThemeProvider,
  useThemePreference,
  type Section,
} from '@/components/workbench/shell-kit';
import {
  attachmentsFromFiles,
  EVIX_ATTACH_TO_CHAT_EVENT,
  getStashedAttachmentFile,
  type EvixChatAttachment,
} from '@/lib/agent/chat-attachments';
import type { ResearchStageId } from '@/lib/agent/research-stages';
import type { DatasetValue } from '@/lib/canvas/execute';
import { createEditorContent, sectionProseText, type EditorContent } from '@/lib/editor-model';
import { listSpillDescriptors, type IdeSpillDescriptor } from '@/lib/ide/browser-spill-store';
import {
  runIdeAgentWorkflow,
  type IdeAgentInputFile,
  type IdeAgentStepTrace,
  type IdeSelectionContext,
} from '@/lib/ide/ide-agent-runner';
import {
  DEFAULT_PRISM_CONFIG,
  loadPrismOpticalConfig,
  paletteModeOf,
  savePrismOpticalConfig,
  type PrismDockTabId,
  type PrismEffortLevel,
  type PrismOpticalConfig,
} from '@/lib/ide/prism-appearance';
import {
  buildCommandPaletteItems,
  type CommandPaletteItem,
} from '@/lib/ide/ide-commands';
import {
  isLocalFolderSyncSupported,
  LocalFolderSyncController,
  pickLocalDirectoryHandle,
  serializeSurveyTableToCsv,
} from '@/lib/ide/local-folder-sync';
import {
  applySingleFileChangeToSnapshot,
  computeWorkspaceChangeSet,
  findPinnedShelfEntry,
  IDE_ARTIFACT_SHELF_PATH,
  IDE_LIBRARY_PATHS,
  projectToVirtualTree,
  renameVirtualFileNode,
  resolveLibrarySubTabFromPath,
  VIRTUAL_FILE_PATHS,
  type IdePinnedShelfEntry,
  type IdeProjectSnapshot,
  type VirtualFileKind,
  type VirtualFileNode,
  type WorkspaceChangeSet,
} from '@/lib/ide/project-fs';
import {
  closeTab,
  createInitialTabsState,
  focusGroup,
  openTab,
  pinTab,
  setTabAnchor,
  syncTabNames,
  toggleSplitPane,
  type IdeTabGroupId,
  type IdeTabsState,
} from '@/lib/ide/workspace-tabs';
import { MAIN_PAGE_LIMIT } from '@/lib/paper-layout';
import type { Questionnaire } from '@/lib/questionnaire';
import {
  BENCHMARK_DIMENSIONS,
  benchmarkReport,
  type BenchmarkDimension,
} from '@/lib/report-benchmark';
import { reportPart } from '@/lib/report-format';
import { verifyResearchQuality, type ResearchQuality } from '@/lib/research-quality';
import {
  getActiveSovereignByok,
  type SovereignByokConfig,
} from '@/lib/ide/sovereign-model-store';
import IdeActivityBar, { type LeftDockView } from './IdeActivityBar';
import IdeAgentPane, { type IdeChatMessage } from './IdeAgentPane';
import IdeCommandPalette from './IdeCommandPalette';
import IdeEditorCanvas from './IdeEditorCanvas';
import IdeExplorerPane from './IdeExplorerPane';
import IdeProblemsDrawer, { type IdeProblemItem } from './IdeProblemsDrawer';
import IdeStatusBar, { type IdeExportKind } from './IdeStatusBar';
import styles from './IdeWorkbench.module.css';

const IdePrismDock = dynamic(() => import('./IdePrismDock'), { ssr: false });
const IdePrismRippleCanvas = dynamic(() => import('./IdePrismRippleCanvas'), { ssr: false });
const IdeModelVaultPopover = dynamic(() => import('./IdeModelVaultPopover'), { ssr: false });

const DIFF_REVIEW_PATH = '__ide__/diff-review';
const SERVICES_PATH = '__ide__/services';
const PROJECTS_PATH = '__ide__/projects';

function readProjectIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('project');
    return id && /^[A-Za-z0-9_-]{1,128}$/u.test(id) ? id : null;
  } catch {
    return null;
  }
}

function estimateMainMetrics(report: EditorContent): { mainChars: number; estimatedPages: number } {
  let mainChars = 0;
  let exhibits = 0;
  let formulas = 0;
  let hasAbstract = false;
  let abstractChars = 0;
  for (const sec of report.report) {
    const part = reportPart(sec.title);
    if (part === 'appendix' || /^(?:s-appendix|appendix)/iu.test(sec.id)) continue;
    const text = sectionProseText(sec).replace(/\s+/gu, '');
    const chars = text.length;
    mainChars += chars;
    if (part === 'abstract') {
      hasAbstract = true;
      abstractChars += chars;
    }
    for (const block of sec.blocks ?? []) {
      if (block.kind === 'chart' || block.kind === 'table') exhibits += 1;
      if (block.kind === 'formula') formulas += 1;
    }
  }
  const frontMatter = 2;
  const abstractPages = hasAbstract ? Math.max(1, Math.ceil(abstractChars / 1050)) : 0;
  const bodyChars = Math.max(0, mainChars - abstractChars);
  const flow = bodyChars / 1050 + exhibits * 0.32 + formulas * 0.1;
  const estimatedPages = mainChars === 0 ? 1 : Math.max(1, Math.ceil(frontMatter + abstractPages + flow));
  return { mainChars, estimatedPages };
}

function targetPathForDimension(dim: BenchmarkDimension): string {
  switch (dim) {
    case 'design':
      return VIRTUAL_FILE_PATHS.questionnaire;
    case 'data':
      return VIRTUAL_FILE_PATHS.dataset;
    case 'analysis':
      return VIRTUAL_FILE_PATHS.models;
    case 'actions':
      return VIRTUAL_FILE_PATHS.findings;
    case 'compliance':
      return VIRTUAL_FILE_PATHS.exportBundle;
    default:
      return VIRTUAL_FILE_PATHS.report;
  }
}

function targetAnchorForDimension(dim: BenchmarkDimension, report: EditorContent): string | undefined {
  if (dim === 'structure') return report.report[0]?.id;
  if (dim === 'figures') {
    return report.report.find(s => /数据|分析|实证/u.test(s.title))?.id ?? report.report[0]?.id;
  }
  return undefined;
}

function resolveQuickFixForCheck(
  checkId: string,
  checkLabel: string,
  dim: BenchmarkDimension,
): { prompt: string; label: string } {
  if (/references|referenceFormat|citations|referenceVerification|literature/iu.test(checkId)) {
    return {
      prompt: `@选题与文献 请围绕当前研究课题检索经核验学术文献并修复“${checkLabel}”`,
      label: '补齐文献',
    };
  }
  if (/questionnaire|sampling|sampleSize|pilot/iu.test(checkId) && dim === 'design') {
    return {
      prompt: `@问卷设计 请补齐结构化调查问卷题项、跳题逻辑与预测试说明以修复“${checkLabel}”`,
      label: '完善问卷',
    };
  }
  if (
    /abstract|keywords|bridge|segment|cliche|boundary|limitation|limits|actions|suggestions/iu.test(
      checkId,
    ) ||
    dim === 'structure' ||
    dim === 'actions'
  ) {
    return {
      prompt: `@国赛范文骨架 请针对“${checkLabel}”执行定向骨架精修、章节悬念过渡与四要素对策补全`,
      label: '骨架精修',
    };
  }
  return {
    prompt: `@全流程成稿 请补齐实证统计模型、原生矢量图表与双卷规范附录以修复“${checkLabel}”`,
    label: '一键补齐',
  };
}

function shouldShowBriefContractCard(
  prompt: string,
  attachmentCount: number,
  isStarterWorkspace: boolean,
): boolean {
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.length < 6 || attachmentCount > 0) return false;
  if (trimmed.startsWith('@') || trimmed.startsWith('/')) return false;
  if (/[？?]$/u.test(trimmed)) return false;
  if (/(?:缺什么|怎么用|如何导出|是什么|为什么|在哪里|帮我看看|检查一下)/u.test(trimmed)) return false;
  if (isStarterWorkspace) return true;
  return /^(?:帮我|请帮我|我想做|围绕|关于|针对|做一份|写一篇|生成一份|起草一份|重新生成)/u.test(trimmed);
}

export default function IdeWorkbenchShell() {
  const { session } = useHostedSession();
  const knowledge = useKnowledge();
  const theme = useThemePreference('light');
  const [prismConfig, setPrismConfig] = useState<PrismOpticalConfig>(DEFAULT_PRISM_CONFIG);
  const [focusChatMode, setFocusChatMode] = useState(false);
  const [prismDockOpen, setPrismDockOpen] = useState(false);
  const [prismDockTab, setPrismDockTab] = useState<PrismDockTabId>('appearance');

  const openPrismDock = useCallback((tab: PrismDockTabId = 'appearance') => {
    setPrismDockTab(tab);
    setPrismDockOpen(true);
  }, []);

  useEffect(() => {
    const onPrismHotkey = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setPrismDockOpen(v => !v);
      }
    };
    window.addEventListener('keydown', onPrismHotkey);
    return () => window.removeEventListener('keydown', onPrismHotkey);
  }, []);

  useEffect(() => {
    const loaded = loadPrismOpticalConfig(theme);
    setPrismConfig(loaded);
    const targetTheme = paletteModeOf(loaded.palette);
    if (targetTheme !== theme) {
      saveTheme(targetTheme);
    }
    // Hydrate persisted optical preset once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleChangePrismConfig = useCallback(
    (next: PrismOpticalConfig) => {
      setPrismConfig(next);
      savePrismOpticalConfig(next);
      const nextTheme = paletteModeOf(next.palette);
      if (nextTheme !== theme) {
        saveTheme(nextTheme);
      }
    },
    [theme],
  );
  const [projectId] = useState<string | null>(() => readProjectIdFromUrl());
  const [requestedStage, setRequestedStage] = useState<ResearchStageId | null>(null);
  const [stageVisit, setStageVisit] = useState(0);

  const {
    panels,
    reportSource,
    setLiveReport,
    applyCandidate,
    applyArtifact,
  } = useWorkbenchModules(true, projectId, requestedStage, stageVisit);

  // Local synchronized dataset/design overrides when accepted via ChangeSet
  const [acceptedDataset, setAcceptedDataset] = useState<DatasetValue | null>(null);
  const [acceptedDesign, setAcceptedDesign] = useState<Questionnaire | null>(null);
  const prevSourceDatasetRef = useRef<DatasetValue | null>(reportSource.dataset);
  const prevSourceDesignRef = useRef<Questionnaire | null>(reportSource.design);

  useEffect(() => {
    if (reportSource.dataset !== prevSourceDatasetRef.current) {
      prevSourceDatasetRef.current = reportSource.dataset;
      if (reportSource.dataset) {
        setAcceptedDataset(reportSource.dataset);
      }
    }
  }, [reportSource.dataset]);

  useEffect(() => {
    if (reportSource.design !== prevSourceDesignRef.current) {
      prevSourceDesignRef.current = reportSource.design;
      if (reportSource.design) {
        setAcceptedDesign(reportSource.design);
      }
    }
  }, [reportSource.design]);

  const report = useMemo(
    () => reportSource.report ?? createEditorContent(),
    [reportSource.report],
  );
  const design = acceptedDesign ?? reportSource.design;
  const dataset = acceptedDataset ?? reportSource.dataset;

  const isSignedIn = Boolean(session?.authenticated);
  const csrfToken = session?.csrfToken ?? null;
  const [executionModeOverride, setExecutionModeOverride] = useState<'fast-rich' | 'deep-llm' | null>(null);
  const composerExecutionMode: 'fast-rich' | 'deep-llm' =
    executionModeOverride ?? (isSignedIn ? 'deep-llm' : 'fast-rich');
  const [composerDraftSeed, setComposerDraftSeed] = useState<{ id: number; text: string } | null>(null);

  const [customNames, setCustomNames] = useState<Record<string, string>>({});
  const [leftDockOpen, setLeftDockOpen] = useState(true);
  const [leftDockView, setLeftDockView] = useState<LeftDockView>('agent');
  const [leftDockWidth, setLeftDockWidth] = useState(360);
  const [resizingDock, setResizingDock] = useState(false);
  const [dualDockOpen, setDualDockOpen] = useState(false);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [tabsState, setTabsState] = useState<IdeTabsState>(() => createInitialTabsState());

  // Command palette & Sovereign BYOK Model Vault state
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteInitialQuery, setPaletteInitialQuery] = useState('');
  const [modelVaultOpen, setModelVaultOpen] = useState(false);
  const [sovereignByok, setSovereignByok] = useState<SovereignByokConfig | null>(null);

  useEffect(() => {
    setSovereignByok(getActiveSovereignByok());
  }, []);

  // Agent stream & staged ChangeSet state
  const [messages, setMessages] = useState<IdeChatMessage[]>([]);
  const [running, setRunning] = useState(false);
  const [liveStep, setLiveStep] = useState<IdeAgentStepTrace | null>(null);
  const [liveSteps, setLiveSteps] = useState<IdeAgentStepTrace[]>([]);
  const [runStartedAt, setRunStartedAt] = useState<number | null>(null);
  const [acceptFlashTick, setAcceptFlashTick] = useState(0);
  const [composerAttachments, setComposerAttachments] = useState<EvixChatAttachment[]>([]);
  const [stagedChange, setStagedChange] = useState<{
    messageId: string;
    changeSet: WorkspaceChangeSet;
    candidate: IdeProjectSnapshot;
    acceptedPaths: Set<string>;
    focusPath?: string;
  } | null>(null);

  const [integrityCheck, setIntegrityCheck] = useState<{
    quality: ResearchQuality;
    error: string | null;
  } | null>(null);
  const [exportingLabel, setExportingLabel] = useState<string | null>(null);
  const [toastText, setToastText] = useState<string | null>(null);
  const [mountedFolderName, setMountedFolderName] = useState<string | null>(null);
  const [localSyncBusy, setLocalSyncBusy] = useState(false);
  const [lockedSectionIds, setLockedSectionIds] = useState<Set<string>>(() => new Set());
  const [paperAnnotations, setPaperAnnotations] = useState<PaperAnnotation[]>([]);

  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRunRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const folderSyncRef = useRef<LocalFolderSyncController>(new LocalFolderSyncController());
  const localSyncLockRef = useRef(false);
  const lastLibraryPathRef = useRef<string>(IDE_LIBRARY_PATHS.cases);

  const showToast = useCallback((message: string) => {
    setToastText(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastText(null), 3600);
  }, []);

  const currentSnapshot = useMemo<IdeProjectSnapshot>(
    () => ({
      projectTitle: report.title || '未命名实证项目',
      report,
      design,
      dataset,
      customNames,
    }),
    [report, design, dataset, customNames],
  );
  const latestSnapshotRef = useRef<IdeProjectSnapshot>(currentSnapshot);
  useEffect(() => {
    latestSnapshotRef.current = currentSnapshot;
  }, [currentSnapshot]);

  const tree = useMemo(() => projectToVirtualTree(currentSnapshot), [currentSnapshot]);
  const nodeByPath = useMemo(() => new Map(tree.files.map(f => [f.path, f])), [tree.files]);

  // Verify SHA-256 research quality fingerprints asynchronously
  useEffect(() => {
    const quality = report.quality;
    if (!quality) return;
    let alive = true;
    void verifyResearchQuality(quality)
      .then(() => {
        if (alive) setIntegrityCheck({ quality, error: null });
      })
      .catch(err => {
        if (alive) {
          setIntegrityCheck({
            quality,
            error: err instanceof Error ? err.message : '分析结果指纹核验异常',
          });
        }
      });
    return () => {
      alive = false;
    };
  }, [report.quality]);

  const qualityIntegrityError =
    report.quality && integrityCheck?.quality === report.quality
      ? integrityCheck.error
      : null;

  // Benchmark & page metrics
  const benchmark = useMemo(() => benchmarkReport(report), [report]);
  const { mainChars, estimatedPages } = useMemo(() => estimateMainMetrics(report), [report]);

  const problems = useMemo<IdeProblemItem[]>(() => {
    const items: IdeProblemItem[] = [];
    if (qualityIntegrityError) {
      items.push({
        id: 'integrity-hash',
        severity: 'error',
        label: '统计结果校验指纹不一致',
        detail: qualityIntegrityError,
        dimensionLabel: '数据完整性',
        targetPath: VIRTUAL_FILE_PATHS.models,
      });
    }
    if (estimatedPages > MAIN_PAGE_LIMIT) {
      items.push({
        id: 'page-redline',
        severity: 'error',
        label: `正本卷超出 ${MAIN_PAGE_LIMIT} 页红线`,
        detail: `当前预估 ${estimatedPages} 页，请将详表与过程说明迁移至 appendices.doc 独立附录卷。`,
        dimensionLabel: '双卷页数',
        targetPath: VIRTUAL_FILE_PATHS.appendices,
      });
    }
    for (const check of benchmark.checks) {
      if (check.status !== 'fail' && check.status !== 'partial') continue;
      const fix = resolveQuickFixForCheck(check.id, check.label, check.dimension);
      items.push({
        id: check.id,
        severity: check.status === 'fail' ? 'error' : 'warning',
        label: check.label,
        detail: check.detail,
        dimensionLabel: BENCHMARK_DIMENSIONS[check.dimension],
        targetPath: targetPathForDimension(check.dimension),
        targetAnchor: targetAnchorForDimension(check.dimension, report),
        quickFixPrompt: fix.prompt,
        quickFixLabel: fix.label,
      });
    }
    return items;
  }, [benchmark.checks, qualityIntegrityError, estimatedPages, report]);

  const errorCount = problems.filter(p => p.severity === 'error').length;
  const warningCount = problems.filter(p => p.severity === 'warning').length;
  const passedChecks = benchmark.checks.filter(c => c.status === 'pass').length;
  const totalChecks = benchmark.checks.filter(c => c.status !== 'na').length;

  const openVirtualNode = useCallback(
    (
      node: VirtualFileNode,
      options?: { pin?: boolean; splitRight?: boolean; anchor?: string },
    ) => {
      if (node.kind === 'findings') {
        setRequestedStage('findings');
        setStageVisit(v => v + 1);
      } else if (node.kind === 'dataset') {
        setRequestedStage('quality');
        setStageVisit(v => v + 1);
      } else if (node.kind === 'models') {
        setRequestedStage('analysis');
        setStageVisit(v => v + 1);
      } else if (node.kind === 'report') {
        setRequestedStage('report');
        setStageVisit(v => v + 1);
      } else if (node.kind === 'slides') {
        setRequestedStage('export');
        setStageVisit(v => v + 1);
      }

      setTabsState(prev =>
        openTab(
          prev,
          {
            path: node.path,
            name: node.name,
            kind: node.kind,
            badge: node.badge,
            anchor: options?.anchor,
          },
          {
            pin: options?.pin,
            group: options?.splitRight ? 'secondary' : undefined,
          },
        ),
      );
    },
    [],
  );

  const openPinnedShelfEntry = useCallback(
    (
      entry: IdePinnedShelfEntry,
      options?: { pin?: boolean; splitRight?: boolean },
    ) => {
      if (entry.kind === 'library') {
        lastLibraryPathRef.current = entry.path;
      }
      setTabsState(prev => {
        const targetGroupId: IdeTabGroupId = options?.splitRight ? 'secondary' : prev.focusedGroup;
        if (entry.kind === 'library') {
          const existingLibTab = prev[targetGroupId].tabs.find(t => t.kind === 'library');
          if (existingLibTab && existingLibTab.path !== entry.path) {
            const updatedTabs = prev[targetGroupId].tabs.map(t =>
              t.path === existingLibTab.path
                ? {
                    ...t,
                    path: entry.path,
                    name: entry.name,
                    badge: entry.badge,
                    preview: options?.pin === false ? t.preview : false,
                  }
                : t,
            );
            return {
              ...prev,
              splitOpen: targetGroupId === 'secondary' ? true : prev.splitOpen,
              focusedGroup: targetGroupId,
              [targetGroupId]: {
                ...prev[targetGroupId],
                tabs: updatedTabs,
                activePath: entry.path,
              },
            };
          }
        }
        return openTab(
          prev,
          {
            path: entry.path,
            name: entry.name,
            kind: entry.kind,
            badge: entry.badge,
          },
          {
            pin: options?.pin ?? true,
            group: options?.splitRight ? 'secondary' : undefined,
          },
        );
      });
    },
    [],
  );

  const openPinnedByPath = useCallback(
    (path: string, options?: { pin?: boolean; splitRight?: boolean }) => {
      const entry = findPinnedShelfEntry(path);
      if (entry) {
        openPinnedShelfEntry(entry, options);
      }
    },
    [openPinnedShelfEntry],
  );

  const handleSwitchLibraryTabPath = useCallback(
    (
      groupId: IdeTabGroupId,
      oldPath: string,
      nextPath: string,
      nextTitle: string,
      badge: string,
    ) => {
      lastLibraryPathRef.current = nextPath;
      if (oldPath === nextPath) return;
      setTabsState(prev => {
        const group = prev[groupId];
        const nextTabs = group.tabs.map(t =>
          t.path === oldPath
            ? { ...t, path: nextPath, name: nextTitle, badge, preview: false }
            : t,
        );
        return {
          ...prev,
          [groupId]: {
            ...group,
            tabs: nextTabs,
            activePath: group.activePath === oldPath ? nextPath : group.activePath,
          },
        };
      });
    },
    [],
  );

  const openPath = useCallback(
    (path: string, options?: { pin?: boolean; splitRight?: boolean; anchor?: string }) => {
      const pinned = findPinnedShelfEntry(path);
      if (pinned) {
        openPinnedShelfEntry(pinned, options);
        return;
      }
      const node = nodeByPath.get(path);
      if (node) {
        openVirtualNode(node, options);
      }
    },
    [nodeByPath, openPinnedShelfEntry, openVirtualNode],
  );

  const openSystemTab = useCallback((kind: 'services' | 'projects') => {
    setTabsState(prev =>
      openTab(
        prev,
        kind === 'services'
          ? { path: SERVICES_PATH, name: '算力与账号服务', kind: 'services' }
          : { path: PROJECTS_PATH, name: '云端项目管理', kind: 'projects' },
        { pin: true },
      ),
    );
  }, []);

  const openSpillViewerTab = useCallback(
    (spillUri: string, title?: string, totalRows?: number, splitRight = false) => {
      const safeKey = encodeURIComponent(spillUri);
      setTabsState(prev =>
        openTab(
          prev,
          {
            path: `__ide__/spill/${safeKey}`,
            name: title?.trim() || '归档详表',
            kind: 'spill-viewer',
            anchor: spillUri,
            ...(typeof totalRows === 'number' ? { badge: `${totalRows} 行` } : {}),
          },
          { pin: true, group: splitRight ? 'secondary' : undefined },
        ),
      );
    },
    [],
  );

  const handleToggleLockSection = useCallback(
    (sectionId: string) => {
      if (!sectionId) return;
      const secTitle = report.report.find(s => s.id === sectionId)?.title ?? sectionId;
      setLockedSectionIds(prev => {
        const next = new Set(prev);
        if (next.has(sectionId)) {
          next.delete(sectionId);
          showToast(`已解除“${secTitle}”章节锁定保护。`);
        } else {
          next.add(sectionId);
          showToast(`已锁定“${secTitle}”，后续全文骨架重塑或扩写将自动保留本节。`);
        }
        return next;
      });
    },
    [report.report, showToast],
  );

  // Sync URL hash deep links (#services, #workspace, #research/<stage>, #editor, #analysis, etc.)
  useEffect(() => {
    const syncHash = () => {
      const hash = window.location.hash;
      if (!hash) return;
      if (hash === '#services') {
        openSystemTab('services');
        return;
      }
      if (hash === '#workspace' || hash.startsWith('#workspace/')) {
        openSystemTab('projects');
        return;
      }
      const routeMap: Record<string, string> = {
        '#editor': VIRTUAL_FILE_PATHS.report,
        '#analysis': VIRTUAL_FILE_PATHS.dataset,
        '#design': VIRTUAL_FILE_PATHS.questionnaire,
        '#sampling': VIRTUAL_FILE_PATHS.sampling,
        '#defense': VIRTUAL_FILE_PATHS.defense,
        '#preflight': VIRTUAL_FILE_PATHS.exportBundle,
        '#diagnose': VIRTUAL_FILE_PATHS.references,
        '#cases': IDE_LIBRARY_PATHS.cases,
        '#resources': IDE_LIBRARY_PATHS.resources,
        '#rules': IDE_LIBRARY_PATHS.rules,
        '#canvas': IDE_LIBRARY_PATHS.canvas,
        '#silicon': IDE_LIBRARY_PATHS.silicon,
        '#exam': IDE_LIBRARY_PATHS.exam,
        '#shelf': IDE_ARTIFACT_SHELF_PATH,
        '#research/topic': VIRTUAL_FILE_PATHS.references,
        '#research/diagnosis': VIRTUAL_FILE_PATHS.references,
        '#research/literature': VIRTUAL_FILE_PATHS.references,
        '#research/questionnaire': VIRTUAL_FILE_PATHS.questionnaire,
        '#research/sampling': VIRTUAL_FILE_PATHS.sampling,
        '#research/quality': VIRTUAL_FILE_PATHS.dataset,
        '#research/analysis': VIRTUAL_FILE_PATHS.models,
        '#research/findings': VIRTUAL_FILE_PATHS.findings,
        '#research/report': VIRTUAL_FILE_PATHS.report,
        '#research/review': VIRTUAL_FILE_PATHS.exportBundle,
        '#research/export': VIRTUAL_FILE_PATHS.latex,
        '#research/defense': VIRTUAL_FILE_PATHS.defense,
      };
      const target = routeMap[hash];
      if (target) openPath(target, { pin: true });
    };
    syncHash();
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, [openPath, openSystemTab]);

  // Export actions (lazy-loaded on click!)
  const handleExport = useCallback(
    async (kind: IdeExportKind) => {
      if (exportingLabel) return;
      const labels: Record<IdeExportKind, string> = {
        'export-pdf': 'XeLaTeX 印刷终稿 PDF',
        'export-main-docx': 'Word 正本卷',
        'export-appendix-docx': '独立附录卷',
        'export-pptx': '路演演示稿',
        'export-interactive-html': '交互式可溯源活论文',
        'export-policy-brief': '政企两页决策内参',
        'export-latex': '自包含 LaTeX 编译包',
        'export-bundle-zip': '第十七届双卷交付包',
        'export-backup-json': '工程备份',
      };
      setExportingLabel(labels[kind]);
      try {
        if (kind === 'export-pdf') {
          const [{ compileFinalPdfViaBackend }, { downloadBlob }] = await Promise.all([
            import('@/lib/ide/pdf-export-client'),
            import('@/lib/editor-export'),
          ]);
          const compiled = await compileFinalPdfViaBackend(report);
          downloadBlob(compiled.pdfBlob, compiled.filename);
          const mb = (compiled.byteSize / (1024 * 1024)).toFixed(2);
          showToast(`已通过 XeLaTeX 编译导出印刷终稿 ${compiled.filename}（${mb} MB）。`);
          return;
        }
        if (kind === 'export-interactive-html') {
          const [{ buildInteractiveLivePaperHtml }, { downloadBlob, fileName }] = await Promise.all([
            import('@/lib/ide/interactive-paper-exporter'),
            import('@/lib/editor-export'),
          ]);
          const html = await buildInteractiveLivePaperHtml(report);
          const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
          const safe = fileName(report.title || '实证研究报告');
          downloadBlob(blob, `${safe}_交互活论文.html`);
          showToast('已导出单文件交互式可溯源活论文 (.html)，离线打开即可核验 SHA-256 证据回执。');
          return;
        }
        if (kind === 'export-policy-brief') {
          const [{ fetchAndBuildPolicyBriefHtml }, { downloadBlob, fileName }] = await Promise.all([
            import('@/lib/ide/interactive-paper-exporter'),
            import('@/lib/editor-export'),
          ]);
          const brief = await fetchAndBuildPolicyBriefHtml(report);
          const blob = new Blob([brief.html], { type: 'text/html;charset=utf-8' });
          const safe = fileName(report.title || '政企决策内参');
          downloadBlob(blob, `${safe}_政企两页内参.html`);
          showToast('已导出政企两页决策内参 (.html)，支持一键打印或另存 A4 PDF。');
          return;
        }
        if (kind === 'export-backup-json') {
          const { downloadBlob, fileName } = await import('@/lib/editor-export');
          const blob = new Blob([JSON.stringify(report, null, 2)], {
            type: 'application/json;charset=utf-8',
          });
          downloadBlob(blob, `${fileName(report.title || '研究项目')}_备份.json`);
          showToast('已导出工程 JSON 备份。');
          return;
        }
        if (kind === 'export-main-docx' || kind === 'export-appendix-docx') {
          const { buildDualVolumeDocx, downloadBlob } = await import('@/lib/editor-export');
          const dual = await buildDualVolumeDocx(report, report);
          if (kind === 'export-main-docx') {
            downloadBlob(dual.mainDocx, dual.mainFilename);
            showToast(`已导出 ${dual.mainFilename}`);
          } else {
            downloadBlob(dual.appendixDocx, dual.appendixFilename);
            showToast(`已导出 ${dual.appendixFilename}`);
          }
          return;
        }
        if (kind === 'export-pptx') {
          const { buildPptx, downloadBlob, fileName } = await import('@/lib/editor-export');
          const pptx = await buildPptx(report);
          downloadBlob(pptx, `${fileName(report.title || '研究路演')}.pptx`);
          showToast('已导出路演演示文稿 (.pptx)。');
          return;
        }
        if (kind === 'export-latex') {
          const [{ buildSelfContainedLatexZip }, { downloadBlob }] = await Promise.all([
            import('@/lib/ide/pdf-export-client'),
            import('@/lib/editor-export'),
          ]);
          const pkg = await buildSelfContainedLatexZip(report);
          downloadBlob(pkg.blob, pkg.filename);
          showToast(`已导出自包含 LaTeX 编译包（含 ${pkg.imageCount} 张图资源与一键脚本）。`);
          return;
        }
        if (kind === 'export-bundle-zip') {
          const [
            { buildCompetitionSubmissionZip },
            { default: JSZip },
            { downloadBlob },
            { buildInteractiveLivePaperHtml, fetchAndBuildPolicyBriefHtml },
            { compileFinalPdfViaBackend },
          ] = await Promise.all([
            import('@/lib/competition-submission-bundle'),
            import('jszip'),
            import('@/lib/editor-export'),
            import('@/lib/ide/interactive-paper-exporter'),
            import('@/lib/ide/pdf-export-client'),
          ]);
          const bundle = await buildCompetitionSubmissionZip(report, { questionnaire: design });
          const zip = await JSZip.loadAsync(bundle.zipBlob);
          const extras: string[] = [];

          // Embed standalone Interactive Live Paper HTML
          try {
            const liveHtml = await buildInteractiveLivePaperHtml(report);
            zip.file('05_交互式可溯源活论文.html', liveHtml);
            extras.push('交互活论文');
          } catch {
            // keep base bundle intact
          }

          // Embed 2-Page Executive Policy Brief HTML (stateless backend)
          try {
            const brief = await fetchAndBuildPolicyBriefHtml(report);
            zip.file('06_政企两页决策内参.html', brief.html);
            extras.push('政企两页内参');
          } catch {
            // keep base bundle intact
          }

          // Embed real compiled XeLaTeX PDF if backend TeX engine responds
          try {
            const compiled = await compileFinalPdfViaBackend(report);
            zip.file('00_参赛报告印刷终稿.pdf', await compiled.pdfBlob.arrayBuffer());
            extras.push('XeLaTeX 印刷 PDF');
          } catch {
            // graceful skip if compiler busy or unavailable
          }

          const masterBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
          downloadBlob(masterBlob, bundle.zipFilename);
          showToast(
            `已打包下载第十七届总决赛终极交付包（含双卷 DOCX + PPTX + 手卡${extras.length ? ` + ${extras.join(' + ')}` : ''}）。`,
          );
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : '导出未完成，请先在体检面板核对报告内容。');
      } finally {
        setExportingLabel(null);
      }
    },
    [exportingLabel, report, design, showToast],
  );

  const handleStageAutoHealReport = useCallback(
    (nextReport: EditorContent, labels: string[]) => {
      const candidate: IdeProjectSnapshot = { ...currentSnapshot, report: nextReport };
      const changeSet = computeWorkspaceChangeSet(currentSnapshot, candidate);
      if (changeSet.totalChanged === 0) {
        showToast('红队自愈检查完成：当前正文暂无差异需要应用。');
        return;
      }
      setStagedChange({
        messageId: `autoheal-${Date.now()}`,
        changeSet,
        candidate,
        acceptedPaths: new Set(),
        focusPath: changeSet.files[0]?.path,
      });
      setTabsState(prev =>
        openTab(
          prev,
          { path: DIFF_REVIEW_PATH, name: '变更审阅 (Diff)', kind: 'diff-review' },
          { pin: true },
        ),
      );
      showToast(`已生成红队自愈 Diff（修复 ${labels.length} 类问题），审阅后即可一键接受。`);
    },
    [currentSnapshot, openPath, showToast],
  );

  // Command palette items & handler
  const paletteItems = useMemo(
    () => buildCommandPaletteItems(tree.files, report.report),
    [tree.files, report.report],
  );

  const focusAgentComposer = useCallback(() => {
    setLeftDockOpen(true);
    setLeftDockView('agent');
    window.requestAnimationFrame(() => {
      composerRef.current?.focus();
    });
  }, []);

  // Global VS Code keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const key = event.key.toLowerCase();

      if (key === 'p') {
        event.preventDefault();
        setPaletteInitialQuery(event.shiftKey ? '>' : '');
        setPaletteOpen(true);
        return;
      }
      if (key === 'b' && !event.shiftKey) {
        event.preventDefault();
        setLeftDockOpen(v => !v);
        return;
      }
      if (key === 'l' && !event.shiftKey) {
        event.preventDefault();
        focusAgentComposer();
        return;
      }
      if (key === 'j' && !event.shiftKey) {
        event.preventDefault();
        setProblemsOpen(v => !v);
        return;
      }
      if (key === '\\') {
        event.preventDefault();
        setTabsState(prev => toggleSplitPane(prev));
        return;
      }
      if (key === 'w' && event.altKey) {
        event.preventDefault();
        setTabsState(prev => {
          const activeGroup = prev[prev.focusedGroup];
          return activeGroup.activePath ? closeTab(prev, activeGroup.activePath, prev.focusedGroup) : prev;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focusAgentComposer]);

  // Left Dock resize drag
  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = leftDockWidth;
    setResizingDock(true);

    const onMove = (moveEvent: PointerEvent) => {
      const next = Math.max(280, Math.min(460, startWidth + (moveEvent.clientX - startX)));
      setLeftDockWidth(next);
    };
    const onUp = () => {
      setResizingDock(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Commit candidate snapshot to project
  const flushSnapshotToMountedFolder = useCallback(async (snap: IdeProjectSnapshot) => {
    if (!folderSyncRef.current.isMounted || localSyncLockRef.current) return;
    localSyncLockRef.current = true;
    try {
      await folderSyncRef.current.writeAll(snap);
    } catch {
      /* Next edit or polling cycle reconciles transient disk lock */
    } finally {
      localSyncLockRef.current = false;
    }
  }, []);

  const commitSnapshotToWorkspace = useCallback(
    (next: IdeProjectSnapshot, options?: { skipDiskFlush?: boolean }) => {
      if (next.dataset !== undefined) {
        setAcceptedDataset(next.dataset);
      }
      if (next.design !== undefined) {
        setAcceptedDesign(next.design);
      }
      let usedApplyCandidate = false;
      if (next.design && reportSource.report) {
        const applied = applyCandidate(
          {
            blueprint: {
              id: 'ide-sync',
              slug: 'ide-sync',
              domainLabel: '实证调研',
              title: next.report.title,
              shortTitle: next.report.title,
              subtitle: next.report.subtitle,
              region: '',
              groupConstruct: '',
              groupA: '',
              groupB: '',
              statusConstruct: '',
              statusCategories: ['', '', '', ''],
              scaleConstruct: '',
              dimensions: [
                { code: 'Q3', short: '', question: '' },
                { code: 'Q4', short: '', question: '' },
                { code: 'Q5', short: '', question: '' },
                { code: 'Q6', short: '', question: '' },
                { code: 'Q7', short: '', question: '' },
              ],
              mechanismConstruct: '',
              mechanismQuestion: '',
              overallSatConstruct: '',
              overallSatQuestion: '',
              conversionConstruct: '',
              conversionQuestion: '',
              tierConstruct: '',
              tierQuestion: '',
              tierChoices: ['', '', '', ''],
              keywords: [],
              context: '',
            },
            design: next.design,
            dataset: next.dataset,
            report: next.report,
          },
          reportSource,
        );
        usedApplyCandidate = applied === 'applied';
      }
      if (!usedApplyCandidate) {
        setLiveReport(next.report);
      }
      if (!options?.skipDiskFlush && folderSyncRef.current.isMounted) {
        void flushSnapshotToMountedFolder(next);
      }
    },
    [applyCandidate, reportSource, setLiveReport, flushSnapshotToMountedFolder],
  );

  const handleUpdateReport = useCallback(
    (nextReport: EditorContent, message?: string) => {
      setLiveReport(nextReport);
      if (folderSyncRef.current.isMounted) {
        const nextSnap: IdeProjectSnapshot = {
          ...latestSnapshotRef.current,
          projectTitle: nextReport.title || latestSnapshotRef.current.projectTitle,
          report: nextReport,
        };
        void flushSnapshotToMountedFolder(nextSnap);
      }
      if (message?.trim()) {
        showToast(message.trim());
      }
    },
    [setLiveReport, flushSnapshotToMountedFolder, showToast],
  );

  const handleRunSingleOperator = useCallback(
    async (operatorId: string, label: string) => {
      if (!dataset?.table || dataset.table.rows.length < 4) {
        showToast('请先上传或导入有效问卷 CSV 数据后再运行 Python 单算子。');
        return;
      }
      showToast(`正在调用 Python 重算子「${label}」并渲染 180 DPI 出版级矢量图…`);
      try {
        const [{ runSingleBackendHeavyOperator, weaveHeavyEmpiricalIntoReport }, { selectDomainVisualPreset }] =
          await Promise.all([
            import('@/lib/ide/heavy-empirical-client'),
            import('@/lib/ide/report-visual-packager'),
          ]);
        const preset = selectDomainVisualPreset('', report.title || '');
        const palette = report.figurePalette
          ? [report.figurePalette.primary, report.figurePalette.secondary, report.figurePalette.opposite]
          : preset.pythonPalette;
        const outcome = await runSingleBackendHeavyOperator({
          csvText: serializeSurveyTableToCsv(dataset.table),
          operatorId,
          topic: report.title || '',
          palette,
        });
        if (!outcome.ok) {
          showToast(`单算子「${label}」暂未运行（${outcome.reason}）：请确认数据集具备该模型所需变量。`);
          return;
        }
        const woven = await weaveHeavyEmpiricalIntoReport({
          report,
          pack: outcome.pack,
          sourceName: dataset.name || '实证调研样本.csv',
          sourceHash: dataset.sourceHash || '0'.repeat(64),
          classification: 'user_provided',
        });
        handleUpdateReport(woven.report, `单算子「${label}」已重跑并热织入报告`);
        showToast(
          `已完成单算子「${label}」计算（新增 ${woven.addedResults.length} 项模型与 ${woven.addedIllustrations.length} 幅 180 DPI 插图），已热织入正文与台账。`,
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : `单算子「${label}」运行失败。`);
      }
    },
    [dataset, report, handleUpdateReport, showToast],
  );

  const handlePullLocalFolder = useCallback(
    async (silentIfUnchanged = false) => {
      if (!folderSyncRef.current.isMounted || running || localSyncLockRef.current) return;
      localSyncLockRef.current = true;
      if (!silentIfUnchanged) setLocalSyncBusy(true);
      try {
        const pulled = await folderSyncRef.current.pullExternalChanges(latestSnapshotRef.current);
        if (pulled.changed) {
          if (pulled.nextSnapshot.customNames) {
            setCustomNames(pulled.nextSnapshot.customNames);
            setTabsState(tabPrev => syncTabNames(tabPrev, pulled.nextSnapshot.customNames!));
          }
          latestSnapshotRef.current = pulled.nextSnapshot;
          commitSnapshotToWorkspace(pulled.nextSnapshot, { skipDiskFlush: true });
          await folderSyncRef.current.writeAll(pulled.nextSnapshot);
          showToast(`已从本地目录同步 ${pulled.changedFiles.length} 个外部修改文件。`);
        } else if (!silentIfUnchanged) {
          await folderSyncRef.current.writeAll(latestSnapshotRef.current);
          showToast(`本地目录“${folderSyncRef.current.directoryName}”已是最新同步状态。`);
        }
      } catch (err) {
        if (!silentIfUnchanged) {
          showToast(err instanceof Error ? err.message : '读取本地挂载目录失败，请重新授权挂载。');
        }
      } finally {
        localSyncLockRef.current = false;
        if (!silentIfUnchanged) setLocalSyncBusy(false);
      }
    },
    [running, commitSnapshotToWorkspace, showToast],
  );

  const handleMountLocalFolder = useCallback(async () => {
    if (!isLocalFolderSyncSupported()) {
      showToast('当前浏览器暂不支持直接挂载本地文件夹，建议使用 Chromium / Edge 浏览器或导出 JSON 工程备份。');
      return;
    }
    setLocalSyncBusy(true);
    try {
      const handle = await pickLocalDirectoryHandle();
      localSyncLockRef.current = true;
      try {
        folderSyncRef.current.attach(handle);
        const snap = latestSnapshotRef.current;
        const hasExisting = await folderSyncRef.current.hasExistingWorkspaceManifest();
        const isStarterBlank = snap.report.title === '我的市场调查研究' && !snap.dataset;

        if (hasExisting && isStarterBlank) {
          const pulled = await folderSyncRef.current.pullExternalChanges(snap);
          if (pulled.changed) {
            if (pulled.nextSnapshot.customNames) {
              setCustomNames(pulled.nextSnapshot.customNames);
              setTabsState(tabPrev => syncTabNames(tabPrev, pulled.nextSnapshot.customNames!));
            }
            latestSnapshotRef.current = pulled.nextSnapshot;
            commitSnapshotToWorkspace(pulled.nextSnapshot, { skipDiskFlush: true });
            await folderSyncRef.current.writeAll(pulled.nextSnapshot);
          } else {
            await folderSyncRef.current.writeAll(snap);
          }
        } else {
          await folderSyncRef.current.writeAll(snap);
        }
        setMountedFolderName(handle.name);
        showToast(`已挂载本地目录“${handle.name}”，桌面编辑器修改将自动双向同步。`);
      } finally {
        localSyncLockRef.current = false;
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      showToast(err instanceof Error ? err.message : '挂载本地文件夹未完成，请确认目录读写权限。');
    } finally {
      setLocalSyncBusy(false);
    }
  }, [commitSnapshotToWorkspace, showToast]);

  // Listen for cross-module "evix:attach-to-chat" events from ArtifactShelf / ResourceLibraryStudio
  useEffect(() => {
    const onAttachToChat = (event: Event) => {
      const detail = (event as CustomEvent<EvixChatAttachment[]>).detail;
      if (!Array.isArray(detail) || detail.length === 0) return;
      setComposerAttachments(prev => [...prev, ...detail].slice(0, 12));
      focusAgentComposer();
      showToast(`已将“${detail[0].name}”附带至对话输入框，点击文件名可直接重命名。`);
    };
    window.addEventListener(EVIX_ATTACH_TO_CHAT_EVENT, onAttachToChat);
    return () => window.removeEventListener(EVIX_ATTACH_TO_CHAT_EVENT, onAttachToChat);
  }, [focusAgentComposer, showToast]);

  // Debounced auto-flush when sub-panels (Questionnaire, References, Slides) mutate currentSnapshot
  useEffect(() => {
    if (!mountedFolderName || running) return;
    const timer = window.setTimeout(() => {
      void flushSnapshotToMountedFolder(currentSnapshot);
    }, 480);
    return () => window.clearTimeout(timer);
  }, [currentSnapshot, mountedFolderName, running, flushSnapshotToMountedFolder]);

  // Window focus + 2.5s external-edit polling while a local directory is mounted
  useEffect(() => {
    if (!mountedFolderName || running) return;
    const onFocus = () => {
      void handlePullLocalFolder(true);
    };
    window.addEventListener('focus', onFocus);
    const intervalId = window.setInterval(() => {
      void handlePullLocalFolder(true);
    }, 2500);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(intervalId);
    };
  }, [mountedFolderName, running, handlePullLocalFolder]);

  // Send message to autonomous Agent workflow (with 3-second Brief Contract interception for open-ended topics)
  const handleSendMessage = useCallback(
    async (
      prompt: string,
      attachments: readonly EvixChatAttachment[],
      extraOptions?: {
        bypassBriefCard?: boolean;
        appendUserMessage?: boolean;
        mode?: 'fast-rich' | 'deep-llm';
        effortLevel?: PrismEffortLevel;
        archetypeId?: string;
        customTitle?: string;
        selectionContext?: IdeSelectionContext;
      },
    ) => {
      const shouldAppendUser = extraOptions?.appendUserMessage ?? true;
      if (shouldAppendUser) {
        const userMsgId = `u-${Date.now().toString(36)}`;
        setMessages(prev => [
          ...prev,
          {
            id: userMsgId,
            role: 'user',
            text: prompt || `已附加 ${attachments.length} 个文件，请解析并生成工作区候选变更。`,
            attachments: [...attachments],
          },
        ]);
      }

      const isStarterWorkspace =
        currentSnapshot.report.title === '我的市场调查研究' && !currentSnapshot.dataset;

      if (
        !extraOptions?.bypassBriefCard &&
        !extraOptions?.selectionContext &&
        shouldShowBriefContractCard(prompt, attachments.length, isStarterWorkspace)
      ) {
        const cleanDefaultTitle = prompt
          .trim()
          .replace(/^(?:帮我做|请帮我做|帮我写|我想做|围绕|关于|针对|做一份|写一篇|起草一份)\s*/u, '')
          .replace(/(?:的调查研究|调查报告|市场调查|全流程成稿)$/u, '')
          .replace(/[“”"'【】「」『』]/gu, '')
          .trim()
          .slice(0, 46);
        const briefMsgId = `brief-${Date.now().toString(36)}`;
        setMessages(prev => [
          ...prev,
          {
            id: briefMsgId,
            role: 'assistant',
            text: '已为你匹配课题双段标题与国赛六大高分论证母型。确认下方定调契约后即可一键生成 43 节满血实证报告（含 91 幅矢量图表与 54 项统计模型），也可切换为普通问答：',
            briefContract: {
              rawPrompt: prompt.trim(),
              defaultTitle: cleanDefaultTitle || prompt.trim().slice(0, 42),
              status: 'pending',
            },
          },
        ]);
        return;
      }

      // Read text of stashed local CSV/JSON files
      const inputFiles: IdeAgentInputFile[] = [];
      for (const att of attachments) {
        const file = getStashedAttachmentFile(att.id);
        if (file && /\.(?:csv|tsv|json|txt|md)$/iu.test(file.name)) {
          try {
            const text = await file.text();
            inputFiles.push({ name: file.name, text });
          } catch {
            /* Skip unreadable local file */
          }
        }
      }

      const ctl = new AbortController();
      abortRunRef.current = ctl;
      const runStart = Date.now();
      const initialStep: IdeAgentStepTrace = {
        stepIndex: 1,
        totalSteps: 5,
        label: '解析研究指令与绑定工作区上下文',
        detail: inputFiles.length
          ? `已接入 ${inputFiles.map(f => f.name).join('、')} · 正在编排 26 阶实证流水线`
          : '正在匹配 205 篇国奖语料母型与统计检验链条',
        elapsedMs: 1,
        status: 'running',
      };
      setRunning(true);
      setRunStartedAt(runStart);
      setLiveStep(initialStep);
      setLiveSteps([initialStep]);

      try {
        const effectiveMode = extraOptions?.mode ?? composerExecutionMode;
        const effectiveEffort = extraOptions?.effortLevel ?? prismConfig.effortLevel;
        const result = await runIdeAgentWorkflow({
          prompt,
          snapshot: currentSnapshot,
          files: inputFiles,
          projectId,
          canCallBackendPlan: Boolean(isSignedIn && projectId),
          canCallBackendHarness: isSignedIn,
          isSignedIn,
          csrfToken,
          mode: effectiveMode,
          effortLevel: effectiveEffort,
          lockedSectionIds,
          archetypeId: extraOptions?.archetypeId,
          customTitle: extraOptions?.customTitle,
          selectionContext: extraOptions?.selectionContext,
          onProgress: step => {
            setLiveStep(step);
            setLiveSteps(prev => {
              const idx = prev.findIndex(item => item.stepIndex === step.stepIndex);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = step;
                return next;
              }
              return [...prev, step];
            });
          },
          signal: ctl.signal,
        });

        const isFastFullPipeline =
          effectiveMode !== 'deep-llm' &&
          !extraOptions?.selectionContext &&
          Boolean(result.candidate && /@全流程成稿/u.test(prompt));

        const assistantId = `a-${Date.now().toString(36)}`;
        setMessages(prev => [
          ...prev,
          {
            id: assistantId,
            role: 'assistant',
            text: result.assistantSummary,
            steps: result.steps,
            elapsedMs: result.elapsedMs,
            harnessTelemetry: result.harnessTelemetry,
            canDeepExpand: isFastFullPipeline,
            changeSet: result.changeSet,
            changeSetStatus: result.changeSet && result.changeSet.totalChanged > 0 ? 'pending' : undefined,
          },
        ]);

        if (result.candidate && result.changeSet && result.changeSet.totalChanged > 0) {
          setStagedChange({
            messageId: assistantId,
            changeSet: result.changeSet,
            candidate: result.candidate,
            acceptedPaths: new Set(),
            focusPath: result.changeSet.files[0]?.path,
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : '执行未完成，请核对输入文件或重试。';
        setMessages(prev => [
          ...prev,
          {
            id: `err-${Date.now().toString(36)}`,
            role: 'assistant',
            text: message,
          },
        ]);
      } finally {
        setRunning(false);
        setLiveStep(null);
        setLiveSteps([]);
        setRunStartedAt(null);
        abortRunRef.current = null;
      }
    },
    [currentSnapshot, projectId, isSignedIn, csrfToken, lockedSectionIds, composerExecutionMode, prismConfig.effortLevel],
  );

  const handleConfirmBriefContract = useCallback(
    (
      messageId: string,
      decision: {
        rawPrompt: string;
        customTitle: string;
        archetypeId: string;
        mode: 'fast-rich' | 'deep-llm';
      },
    ) => {
      setMessages(prev =>
        prev.map(m =>
          m.id === messageId && m.briefContract
            ? { ...m, briefContract: { ...m.briefContract, status: 'confirmed' } }
            : m,
        ),
      );
      void handleSendMessage(`@全流程成稿 ${decision.rawPrompt}`, [], {
        bypassBriefCard: true,
        appendUserMessage: false,
        customTitle: decision.customTitle,
        archetypeId: decision.archetypeId,
        mode: decision.mode,
      });
    },
    [handleSendMessage],
  );

  const handleFallbackBriefToQa = useCallback(
    (messageId: string, rawPrompt: string) => {
      setMessages(prev =>
        prev.map(m =>
          m.id === messageId && m.briefContract
            ? { ...m, briefContract: { ...m.briefContract, status: 'qa-only' } }
            : m,
        ),
      );
      void handleSendMessage(rawPrompt, [], {
        bypassBriefCard: true,
        appendUserMessage: false,
      });
    },
    [handleSendMessage],
  );

  const handleDeepExpandReport = useCallback(() => {
    focusAgentComposer();
    void handleSendMessage(
      '@深度学术扩写 请对当前报告所有未锁定章节执行深度逐章学术扩写与文献边界核验',
      [],
      {
        bypassBriefCard: true,
        mode: 'deep-llm',
      },
    );
  }, [focusAgentComposer, handleSendMessage]);

  const handlePaperSelectionAction = useCallback(
    (selection: PaperSelectionAction) => {
      if (selection.action === 'annotate') {
        const nextAnn: PaperAnnotation = {
          id: `ann-${Date.now().toString(36)}`,
          sectionId: selection.sectionId,
          quote: selection.text.slice(0, 180),
          note: '待结合实证统计口径与因果边界复核',
          status: 'open',
        };
        setPaperAnnotations(prev => [...prev, nextAnn]);
        showToast('已在 A4 页边添加批注标记，也可划词点击“学术改写”或“去模板味”直接局部精修。');
        return;
      }
      focusAgentComposer();
      const actionTitle =
        selection.action === 'qa'
          ? '评委质询'
          : selection.action === 'deai'
            ? '去模板味'
            : '学术改写';
      const snippet = selection.text.trim().slice(0, 56);
      void handleSendMessage(
        `纸面局部${actionTitle}：“${snippet}${selection.text.trim().length > 56 ? '…' : ''}”`,
        [],
        {
          bypassBriefCard: true,
          selectionContext: {
            sectionId: selection.sectionId,
            text: selection.text,
            action: selection.action,
          },
        },
      );
    },
    [focusAgentComposer, handleSendMessage, showToast],
  );

  const handleCatalogEvidenceJump = useCallback(
    (targetAttr: 'xref' | 'cite', targetId: string) => {
      if (targetAttr === 'cite') {
        openPath(VIRTUAL_FILE_PATHS.references, {
          pin: true,
          splitRight: true,
          anchor: targetId,
        });
        showToast('已在右侧分栏打开参考文献库溯源对应引证条目。');
        return;
      }
      if (targetId.startsWith('spill://')) {
        openSpillViewerTab(targetId, '统计归档详表', undefined, true);
        showToast('已在右侧分栏打开长表无损归档详表。');
        return;
      }
      let matchedEvidenceId = targetId;
      for (const sec of report.report) {
        const hitBlock = (sec.blocks ?? []).find(
          b => b.id === targetId || b.evidenceId === targetId,
        );
        if (hitBlock?.evidenceId) {
          matchedEvidenceId = hitBlock.evidenceId;
          break;
        }
      }
      const spills = listSpillDescriptors();
      const matchedSpill = spills.find(sp => sp.snapshotId === matchedEvidenceId);
      if (matchedSpill) {
        openSpillViewerTab(matchedSpill.uri, matchedSpill.title, matchedSpill.totalRows, true);
        showToast(`已在右侧分栏打开关联归档详表“${matchedSpill.title}”。`);
        return;
      }
      openPath(VIRTUAL_FILE_PATHS.models, {
        pin: true,
        splitRight: true,
        anchor: matchedEvidenceId,
      });
      showToast('已在右侧分栏打开统计模型快照溯源对应图表证据。');
    },
    [openPath, openSpillViewerTab, report.report, showToast],
  );

  const handleSelectCommand = useCallback(
    (item: CommandPaletteItem) => {
      switch (item.action) {
        case 'open-file':
          if (item.path) openPath(item.path, { pin: true, anchor: item.anchor });
          break;
        case 'open-library-cases':
          openPinnedByPath(IDE_LIBRARY_PATHS.cases, { pin: true });
          break;
        case 'open-library-resources':
          openPinnedByPath(IDE_LIBRARY_PATHS.resources, { pin: true });
          break;
        case 'open-library-rules':
          openPinnedByPath(IDE_LIBRARY_PATHS.rules, { pin: true });
          break;
        case 'open-library-canvas':
          openPinnedByPath(IDE_LIBRARY_PATHS.canvas, { pin: true });
          break;
        case 'open-library-silicon':
          openPinnedByPath(IDE_LIBRARY_PATHS.silicon, { pin: true });
          break;
        case 'open-library-exam':
          openPinnedByPath(IDE_LIBRARY_PATHS.exam, { pin: true });
          break;
        case 'open-artifact-shelf':
          openPinnedByPath(IDE_ARTIFACT_SHELF_PATH, { pin: true });
          break;
        case 'apply-award-skeleton':
          focusAgentComposer();
          void handleSendMessage(
            '@国赛范文骨架 请匹配最适获奖论证母型，重塑当前报告五步摘要、章节过渡桥、表文叙事节奏与四要素对策',
            [],
            { bypassBriefCard: true },
          );
          break;
        case 'search-verified-literature':
          focusAgentComposer();
          void handleSendMessage(
            '@选题与文献 请围绕当前研究课题检索经核验学术文献并织入 GB/T 7714 顺序编码引证',
            [],
            { bypassBriefCard: true },
          );
          break;
        case 'toggle-lock-section': {
          const activeReportTab = tabsState.primary.tabs.find(t => t.kind === 'report');
          const targetSectionId = activeReportTab?.anchor ?? report.report[0]?.id;
          if (targetSectionId) handleToggleLockSection(targetSectionId);
          break;
        }
        case 'mount-local-folder':
          void handleMountLocalFolder();
          break;
        case 'sync-local-folder':
          if (folderSyncRef.current.isMounted) {
            void handlePullLocalFolder(false);
          } else {
            void handleMountLocalFolder();
          }
          break;
        case 'run-audit':
          setProblemsOpen(true);
          showToast(`体检完成：${passedChecks}/${totalChecks} 项通过，基准分 ${benchmark.score}/100。`);
          break;
        case 'toggle-split':
          setTabsState(prev => toggleSplitPane(prev));
          break;
        case 'toggle-dual-dock':
          setDualDockOpen(v => !v);
          break;
        case 'toggle-problems':
          setProblemsOpen(v => !v);
          break;
        case 'focus-agent':
          focusAgentComposer();
          break;
        case 'toggle-theme':
          void import('@/components/workbench/shell-kit').then(m =>
            m.saveTheme(theme === 'dark' ? 'light' : 'dark'),
          );
          break;
        case 'open-projects':
          openSystemTab('projects');
          break;
        case 'open-services':
          openSystemTab('services');
          break;
        case 'export-main-docx':
        case 'export-appendix-docx':
        case 'export-pptx':
        case 'export-latex':
        case 'export-bundle-zip':
        case 'export-backup-json':
          void handleExport(item.action);
          break;
      }
    },
    [
      openPath,
      openPinnedByPath,
      focusAgentComposer,
      handleSendMessage,
      handleToggleLockSection,
      tabsState.primary.tabs,
      report.report,
      handleMountLocalFolder,
      handlePullLocalFolder,
      passedChecks,
      totalChecks,
      benchmark.score,
      showToast,
      theme,
      openSystemTab,
      handleExport,
    ],
  );

  const handleUploadLocalFiles = useCallback(
    async (files: FileList) => {
      const added = await attachmentsFromFiles(files, '本地上传');
      if (!added.length) return;
      setComposerAttachments(prev => [...prev, ...added].slice(0, 12));
      focusAgentComposer();
      showToast(`已导入 ${added.length} 个文件至对话区，点击发送或输入 @全流程成稿 即可开始。`);
    },
    [focusAgentComposer, showToast],
  );

  const handleRenameFile = useCallback((node: VirtualFileNode, nextName: string) => {
    setCustomNames(prev => {
      const updated = renameVirtualFileNode(prev, node.path, nextName, node.name);
      setTabsState(tabPrev => syncTabNames(tabPrev, updated));
      return updated;
    });
  }, []);

  const handleAttachNodeToAgent = useCallback(
    (node: VirtualFileNode) => {
      setComposerAttachments(prev =>
        [
          ...prev,
          {
            id: `node-${node.path}-${Date.now().toString(36)}`,
            name: node.name,
            category: (node.kind === 'dataset' ? 'dataset' : 'document') as EvixChatAttachment['category'],
            mime: 'application/json',
            origin: node.folderLabel,
            artifactId: node.path,
            excerpt: node.description,
          },
        ].slice(0, 12),
      );
      focusAgentComposer();
    },
    [focusAgentComposer],
  );

  const handleAttachPinnedToAgent = useCallback(
    (entry: IdePinnedShelfEntry) => {
      setComposerAttachments(prev =>
        [
          ...prev,
          {
            id: `pinned-${entry.path}-${Date.now().toString(36)}`,
            name: entry.name,
            category: entry.dragCategory,
            mime: 'application/json',
            origin: '00_优秀资料与素材库',
            artifactId: entry.path,
            excerpt: `${entry.badge} · ${entry.description}`,
          },
        ].slice(0, 12),
      );
      focusAgentComposer();
    },
    [focusAgentComposer],
  );

  const handleReviewChangeSet = useCallback((messageId: string, focusPath?: string) => {
    setStagedChange(prev =>
      prev && prev.messageId === messageId ? { ...prev, focusPath: focusPath ?? prev.focusPath } : prev,
    );
    setTabsState(prev =>
      openTab(
        prev,
        {
          path: DIFF_REVIEW_PATH,
          name: '变更审阅 (Diff)',
          kind: 'diff-review',
        },
        { pin: true },
      ),
    );
  }, []);

  const handleAcceptAllChangeSet = useCallback(
    (messageId?: string) => {
      if (!stagedChange || (messageId && stagedChange.messageId !== messageId)) return;
      const changedFiles = stagedChange.changeSet.files;
      const preferredTarget = changedFiles.some(f => f.path === VIRTUAL_FILE_PATHS.report)
        ? VIRTUAL_FILE_PATHS.report
        : changedFiles[0]?.path;
      commitSnapshotToWorkspace(stagedChange.candidate);
      setAcceptFlashTick(t => t + 1);
      const targetMsgId = stagedChange.messageId;
      setMessages(prev =>
        prev.map(m => (m.id === targetMsgId ? { ...m, changeSetStatus: 'accepted' } : m)),
      );
      setStagedChange(null);
      setTabsState(prev => closeTab(prev, DIFF_REVIEW_PATH, 'primary'));
      if (preferredTarget) {
        openPath(preferredTarget, { pin: true });
      }
      setDualDockOpen(true);
      showToast('已全部采纳变更并写入当前项目。');
    },
    [stagedChange, commitSnapshotToWorkspace, openPath, showToast],
  );

  const handleAcceptSingleDiff = useCallback(
    (kind: VirtualFileKind, path: string) => {
      if (!stagedChange) return;
      const merged = applySingleFileChangeToSnapshot(
        currentSnapshot,
        stagedChange.candidate,
        kind,
      );
      commitSnapshotToWorkspace(merged);
      const nextAccepted = new Set(stagedChange.acceptedPaths);
      nextAccepted.add(path);
      const allDone = stagedChange.changeSet.files.every(f => nextAccepted.has(f.path));
      if (allDone) {
        const targetMsgId = stagedChange.messageId;
        setMessages(prev =>
          prev.map(m => (m.id === targetMsgId ? { ...m, changeSetStatus: 'accepted' } : m)),
        );
        setStagedChange(null);
        setTabsState(prev => closeTab(prev, DIFF_REVIEW_PATH, 'primary'));
        showToast('全部候选文件均已采纳写入。');
      } else {
        setStagedChange({ ...stagedChange, acceptedPaths: nextAccepted });
        showToast('已采纳当前文件变更。');
      }
    },
    [stagedChange, currentSnapshot, commitSnapshotToWorkspace, showToast],
  );

  const handleDiscardDiff = useCallback(() => {
    if (!stagedChange) return;
    const targetMsgId = stagedChange.messageId;
    setMessages(prev =>
      prev.map(m => (m.id === targetMsgId ? { ...m, changeSetStatus: 'discarded' } : m)),
    );
    setStagedChange(null);
    setTabsState(prev => closeTab(prev, DIFF_REVIEW_PATH, 'primary'));
    showToast('已放弃本次候选变更，当前项目保持不变。');
  }, [stagedChange, showToast]);

  const modifiedPaths = useMemo(() => {
    const set = new Set<string>();
    if (stagedChange) {
      for (const f of stagedChange.changeSet.files) {
        if (!stagedChange.acceptedPaths.has(f.path)) set.add(f.path);
      }
    }
    return set;
  }, [stagedChange]);

  const activePrimaryPath = tabsState.primary.activePath;
  const activePrimaryAnchor =
    tabsState.primary.tabs.find(t => t.path === activePrimaryPath)?.anchor ?? null;
  const activeFocusedGroup = tabsState[tabsState.focusedGroup];
  const activeFocusedTab =
    activeFocusedGroup.tabs.find(t => t.path === activeFocusedGroup.activePath) ??
    tabsState.primary.tabs.find(t => t.path === tabsState.primary.activePath) ??
    null;

  const navValue = useMemo<WorkbenchNav>(
    () => ({
      section:
        activeFocusedTab?.kind === 'library' &&
        resolveLibrarySubTabFromPath(activeFocusedTab.path) === 'canvas'
          ? 'canvas'
          : 'editor',
      openFromCanvas: (target: Section) => {
        const map: Partial<Record<Section, string>> = {
          editor: VIRTUAL_FILE_PATHS.report,
          analysis: VIRTUAL_FILE_PATHS.dataset,
          design: VIRTUAL_FILE_PATHS.questionnaire,
          sampling: VIRTUAL_FILE_PATHS.sampling,
          defense: VIRTUAL_FILE_PATHS.defense,
          preflight: VIRTUAL_FILE_PATHS.exportBundle,
          diagnose: VIRTUAL_FILE_PATHS.references,
          cases: IDE_LIBRARY_PATHS.cases,
          rules: IDE_LIBRARY_PATHS.rules,
          canvas: IDE_LIBRARY_PATHS.canvas,
          silicon: IDE_LIBRARY_PATHS.silicon,
          exam: IDE_LIBRARY_PATHS.exam,
        };
        const path = map[target];
        if (path) openPath(path, { pin: true });
      },
      showWorkbench: () => {
        openPath(VIRTUAL_FILE_PATHS.report, { pin: true });
      },
      canvasFocus: null,
    }),
    [activeFocusedTab, openPath],
  );

  const draftOwner = session?.authenticated && session.user?.id ? session.user.id : 'guest';

  const reviewerName = session?.authenticated && session.user?.email
    ? session.user.email
    : '课题组本地成员';

  const handleToggleTheme = (event: ReactMouseEvent<HTMLButtonElement>) => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    switchTheme(nextTheme, event);
    const nextPalette = nextTheme === 'dark' ? 'obsidian' : 'alabaster';
    const nextCfg: PrismOpticalConfig = { ...prismConfig, palette: nextPalette };
    setPrismConfig(nextCfg);
    savePrismOpticalConfig(nextCfg);
  };

  const modelsCount = report.quality?.results.length ?? 0;
  const chartsCount = useMemo(
    () => report.report.flatMap(s => s.blocks ?? []).filter(b => b.kind === 'chart').length,
    [report.report],
  );
  const tablesCount = useMemo(
    () => report.report.flatMap(s => s.blocks ?? []).filter(b => b.kind === 'table').length,
    [report.report],
  );
  const refsCount = report.references?.length ?? 0;

  return (
    <ThemeProvider value={theme}>
      <WorkbenchNavProvider value={navValue}>
        <div
          className={styles.ideRoot}
          data-theme={theme}
          data-prism-palette={prismConfig.palette}
          data-prism-accent={prismConfig.accent}
          data-prism-radius={prismConfig.radiusTier}
          data-prism-aura={prismConfig.horizonAura ? 'on' : 'off'}
          data-prism-rim={prismConfig.pointerRim ? 'on' : 'off'}
          data-prism-glass={prismConfig.smokedGlass ? 'on' : 'off'}
          data-prism-dark-paper={prismConfig.darkPaperComfort ? 'on' : 'off'}
          data-prism-wallpaper={prismConfig.wallpaperPreset}
          style={
            {
              '--prism-aura-opacity': String(prismConfig.auraIntensity / 100),
              '--prism-conv-overlay': String(prismConfig.convOverlay / 100),
            } as CSSProperties
          }
          data-testid="evix-research-ide"
        >
          {prismConfig.wallpaperPreset !== 'none' && (
            <>
              <div
                className={`${styles.prismWallpaperLayer} ${
                  prismConfig.wallpaperPreset === 'aurora-grid'
                    ? styles.wpAuroraGrid
                    : prismConfig.wallpaperPreset === 'paper-atelier'
                      ? styles.wpPaperAtelier
                      : prismConfig.wallpaperPreset === 'jade-mist'
                        ? styles.wpJadeMist
                        : prismConfig.wallpaperPreset === 'amber-dusk'
                          ? styles.wpAmberDusk
                          : ''
                }`}
                style={{
                  opacity: prismConfig.wallpaperOpacity / 100,
                  filter: prismConfig.wallpaperBlur > 0 ? `blur(${prismConfig.wallpaperBlur}px)` : undefined,
                  backgroundImage:
                    prismConfig.wallpaperPreset === 'custom' && prismConfig.customWallpaperDataUrl
                      ? `url(${prismConfig.customWallpaperDataUrl})`
                      : undefined,
                }}
                aria-hidden="true"
                data-testid="evix-prism-wallpaper-layer"
              />
              <div className={styles.prismWallpaperScrim} aria-hidden="true" />
            </>
          )}
          <div className={styles.ideMain}>
            <IdeActivityBar
              leftDockOpen={leftDockOpen}
              leftDockView={leftDockView}
              activeTabKind={activeFocusedTab?.kind ?? null}
              dualDockOpen={dualDockOpen}
              problemsOpen={problemsOpen}
              problemCount={errorCount}
              theme={theme}
              onSelectLeftView={view => {
                if (focusChatMode) {
                  setFocusChatMode(false);
                  setLeftDockOpen(true);
                  setLeftDockView(view);
                  return;
                }
                if (leftDockOpen && leftDockView === view) {
                  setLeftDockOpen(false);
                } else {
                  setLeftDockOpen(true);
                  setLeftDockView(view);
                }
              }}
              onOpenLibrary={() => {
                setFocusChatMode(false);
                openPinnedByPath(lastLibraryPathRef.current, { pin: true });
              }}
              onOpenArtifactShelf={() => {
                setFocusChatMode(false);
                openPinnedByPath(IDE_ARTIFACT_SHELF_PATH, { pin: true });
              }}
              onOpenKnowledge={() => knowledge.openSearch()}
              onOpenAnalysis={() => {
                setFocusChatMode(false);
                openPath(VIRTUAL_FILE_PATHS.models, { pin: true });
              }}
              onToggleProblems={() => setProblemsOpen(v => !v)}
              onToggleDualDock={() => {
                setFocusChatMode(false);
                setDualDockOpen(v => !v);
              }}
              onToggleTheme={handleToggleTheme}
              onOpenServices={() => {
                setFocusChatMode(false);
                openSystemTab('services');
              }}
            />

            {focusChatMode ? (
              <main className={styles.ideFocusChatMain} aria-label="专注对话画布">
                <IdePrismRippleCanvas
                  palette={prismConfig.palette}
                  accent={prismConfig.accent}
                  intensity={prismConfig.auraIntensity}
                  enabled={prismConfig.rippleMatrix}
                  className={styles.prismRippleCanvas}
                />
                <div className={styles.prismHorizonLayer} aria-hidden="true" />
                <div className={styles.ideFocusChatShell}>
                  <aside className={styles.focusChatRail} aria-label="专注对话专题导航">
                    <div className={styles.focusRailHead}>
                      <strong>专题对话空间</strong>
                      <button
                        type="button"
                        className={styles.focusRailNewBtn}
                        onClick={() => {
                          abortRunRef.current?.abort();
                          setMessages([]);
                          setStagedChange(null);
                        }}
                      >
                        ＋ 新话题
                      </button>
                    </div>
                    <div className={styles.focusRailGroup}>
                      <span className={styles.focusRailLabel}>快捷专题与瞬问</span>
                      <button
                        type="button"
                        className={styles.focusRailItem}
                        onClick={() =>
                          setComposerDraftSeed({
                            id: Date.now(),
                            text: '/btw 什么是 HC3 异方差稳健标准误，国赛怎么汇报最加分？',
                          })
                        }
                      >
                        /btw HC3 稳健标准误怎么报
                      </button>
                      <button
                        type="button"
                        className={styles.focusRailItem}
                        onClick={() =>
                          setComposerDraftSeed({
                            id: Date.now(),
                            text: '/btw 65 页红线和横截面因果边界怎么守？',
                          })
                        }
                      >
                        /btw 65 页红线与因果边界
                      </button>
                      <button
                        type="button"
                        className={styles.focusRailItem}
                        onClick={() => openPrismDock('periodic')}
                      >
                        打开 31 阶实证模型周期表 ↗
                      </button>
                    </div>
                    {messages.filter(m => m.role === 'user').length > 0 && (
                      <div className={styles.focusRailGroup}>
                        <span className={styles.focusRailLabel}>当前会话提问记录</span>
                        {messages
                          .filter(m => m.role === 'user')
                          .slice(-6)
                          .map((m, idx) => (
                            <span key={m.id} className={styles.focusRailHistory}>
                              {idx + 1}. {m.text.slice(0, 26) || '上传实测数据'}
                            </span>
                          ))}
                      </div>
                    )}
                    <button
                      type="button"
                      className={styles.focusRailDockBtn}
                      onClick={() => openPrismDock('appearance')}
                    >
                      外观 · 壁纸 · 桌宠设置 (Alt+Shift+P)
                    </button>
                  </aside>
                  <div className={styles.ideFocusChatContainer}>
                    <IdeAgentPane
                      projectTitle={tree.projectTitle}
                      messages={messages}
                      running={running}
                      liveStep={liveStep}
                      liveSteps={liveSteps}
                      runStartedAt={runStartedAt}
                      nodes={tree.files}
                      reportSections={report.report}
                      composerRef={composerRef}
                      attachments={composerAttachments}
                      onAttachmentsChange={setComposerAttachments}
                      activeTabTitle={activeFocusedTab?.name ?? null}
                      activeSectionTitle={
                        activeFocusedTab?.anchor
                          ? report.report.find(s => s.id === activeFocusedTab.anchor)?.title ?? null
                          : null
                      }
                      datasetName={dataset?.name ?? null}
                      sampleRowsCount={dataset?.table.rows.length ?? 0}
                      modelsCount={modelsCount}
                      chartsCount={chartsCount}
                      juryScore={benchmark.score}
                      lockedSectionCount={lockedSectionIds.size}
                      pendingChangeCount={stagedChange?.changeSet.totalChanged ?? 0}
                      isSignedIn={isSignedIn}
                      focusChatMode={true}
                      onToggleFocusChat={() => setFocusChatMode(false)}
                      estimatedPages={estimatedPages}
                      prismConfig={prismConfig}
                      onChangePrismConfig={handleChangePrismConfig}
                      onOpenPrismDock={openPrismDock}
                      onSendMessage={(p, atts) => {
                        void handleSendMessage(p, atts);
                      }}
                      onStopRun={() => abortRunRef.current?.abort()}
                      onNewThread={() => {
                        abortRunRef.current?.abort();
                        setMessages([]);
                        setStagedChange(null);
                      }}
                      onOpenProjects={() => {
                        setFocusChatMode(false);
                        openSystemTab('projects');
                      }}
                      onOpenLibrary={() => {
                        setFocusChatMode(false);
                        openPinnedByPath(IDE_LIBRARY_PATHS.cases, { pin: true });
                      }}
                      onReviewChangeSet={(messageId, focusPath) => {
                        setFocusChatMode(false);
                        handleReviewChangeSet(messageId, focusPath);
                      }}
                      onAcceptAllChangeSet={messageId => {
                        setFocusChatMode(false);
                        handleAcceptAllChangeSet(messageId);
                      }}
                      onOpenSpillRef={(ref: IdeSpillDescriptor) => {
                        setFocusChatMode(false);
                        openSpillViewerTab(ref.uri, ref.title, ref.totalRows);
                      }}
                      onConfirmBriefContract={handleConfirmBriefContract}
                      onFallbackBriefToQa={handleFallbackBriefToQa}
                      onDeepExpandUnlocks={handleDeepExpandReport}
                      executionMode={composerExecutionMode}
                      onToggleExecutionMode={nextMode => setExecutionModeOverride(nextMode)}
                      draftSeed={composerDraftSeed}
                    />
                  </div>
                </div>
              </main>
            ) : (
              <>
                {leftDockOpen && (
                  <aside
                    className={styles.leftDock}
                    style={{ width: leftDockWidth }}
                    aria-label={leftDockView === 'agent' ? '研究助手侧栏' : '项目资源管理器'}
                  >
                    {leftDockView === 'agent' ? (
                      <IdeAgentPane
                        projectTitle={tree.projectTitle}
                        messages={messages}
                        running={running}
                        liveStep={liveStep}
                        liveSteps={liveSteps}
                        runStartedAt={runStartedAt}
                        nodes={tree.files}
                        reportSections={report.report}
                        composerRef={composerRef}
                        attachments={composerAttachments}
                        onAttachmentsChange={setComposerAttachments}
                        activeTabTitle={activeFocusedTab?.name ?? null}
                        activeSectionTitle={
                          activeFocusedTab?.anchor
                            ? report.report.find(s => s.id === activeFocusedTab.anchor)?.title ?? null
                            : null
                        }
                        datasetName={dataset?.name ?? null}
                        sampleRowsCount={dataset?.table.rows.length ?? 0}
                        modelsCount={modelsCount}
                        chartsCount={chartsCount}
                        juryScore={benchmark.score}
                        lockedSectionCount={lockedSectionIds.size}
                        pendingChangeCount={stagedChange?.changeSet.totalChanged ?? 0}
                        isSignedIn={isSignedIn}
                        focusChatMode={false}
                        onToggleFocusChat={() => setFocusChatMode(true)}
                        estimatedPages={estimatedPages}
                        prismConfig={prismConfig}
                        onChangePrismConfig={handleChangePrismConfig}
                        onOpenPrismDock={openPrismDock}
                        onSendMessage={(p, atts) => {
                          void handleSendMessage(p, atts);
                        }}
                        onStopRun={() => abortRunRef.current?.abort()}
                        onNewThread={() => {
                          abortRunRef.current?.abort();
                          setMessages([]);
                          setStagedChange(null);
                        }}
                        onOpenProjects={() => openSystemTab('projects')}
                        onOpenLibrary={() => openPinnedByPath(IDE_LIBRARY_PATHS.cases, { pin: true })}
                        onReviewChangeSet={handleReviewChangeSet}
                        onAcceptAllChangeSet={handleAcceptAllChangeSet}
                        onOpenSpillRef={(ref: IdeSpillDescriptor) =>
                          openSpillViewerTab(ref.uri, ref.title, ref.totalRows)
                        }
                        onConfirmBriefContract={handleConfirmBriefContract}
                        onFallbackBriefToQa={handleFallbackBriefToQa}
                        onDeepExpandUnlocks={handleDeepExpandReport}
                        executionMode={composerExecutionMode}
                        onToggleExecutionMode={nextMode => setExecutionModeOverride(nextMode)}
                        draftSeed={composerDraftSeed}
                      />
                    ) : (
                  <IdeExplorerPane
                    tree={tree}
                    activePath={activePrimaryPath}
                    activeAnchor={activePrimaryAnchor}
                    modifiedPaths={modifiedPaths}
                    localFolderName={mountedFolderName}
                    localSyncBusy={localSyncBusy}
                    onMountLocalFolder={() => {
                      void handleMountLocalFolder();
                    }}
                    onPullLocalFolder={() => {
                      void handlePullLocalFolder(false);
                    }}
                    onOpenFile={openVirtualNode}
                    onOpenPinnedEntry={openPinnedShelfEntry}
                    onAttachPinnedEntry={handleAttachPinnedToAgent}
                    onRenameFile={handleRenameFile}
                    onAttachToAgent={handleAttachNodeToAgent}
                    onUploadLocalFiles={files => {
                      void handleUploadLocalFiles(files);
                    }}
                    onOpenProjects={() => openSystemTab('projects')}
                  />
                )}
                <div
                  className={`${styles.resizeHandle} ${resizingDock ? styles.resizeHandleActive : ''}`}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="拖动调整左侧栏宽度"
                  onPointerDown={handleResizePointerDown}
                />
              </aside>
            )}

            <main className={styles.centerColumn} aria-label="中央实证编辑画布">
              <IdeEditorCanvas
                tabsState={tabsState}
                panels={panels}
                report={report}
                design={design}
                owner={draftOwner}
                projectId={projectId}
                reviewerName={reviewerName}
                currentSnapshot={currentSnapshot}
                pendingChangeSet={stagedChange?.changeSet ?? null}
                pendingCandidate={stagedChange?.candidate ?? null}
                diffFocusPath={stagedChange?.focusPath}
                acceptedDiffPaths={stagedChange?.acceptedPaths ?? new Set()}
                running={running}
                liveStep={liveStep}
                liveSteps={liveSteps}
                runStartedAt={runStartedAt}
                acceptFlashTick={acceptFlashTick}
                onSelectTab={(path, group: IdeTabGroupId) => {
                  setTabsState(prev => {
                    const target = prev[group];
                    return {
                      ...prev,
                      focusedGroup: group,
                      [group]: { ...target, activePath: path },
                    };
                  });
                }}
                onPinTab={(path, group) => setTabsState(prev => pinTab(prev, path, group))}
                onCloseTab={(path, group) => setTabsState(prev => closeTab(prev, path, group))}
                onFocusGroup={group => setTabsState(prev => focusGroup(prev, group))}
                onToggleSplit={() => setTabsState(prev => toggleSplitPane(prev))}
                onSelectAnchor={(path, anchor) => setTabsState(prev => setTabAnchor(prev, path, anchor))}
                onUpdateReport={handleUpdateReport}
                onOpenSection={sectionId =>
                  openPath(VIRTUAL_FILE_PATHS.report, { pin: true, anchor: sectionId })
                }
                onRunPrompt={promptText => {
                  focusAgentComposer();
                  void handleSendMessage(promptText, [], { bypassBriefCard: true });
                }}
                onApplyArtifact={applyArtifact}
                onOpenLibraryHub={() => openPinnedByPath(lastLibraryPathRef.current, { pin: true })}
                onSwitchLibraryTabPath={handleSwitchLibraryTabPath}
                onFocusAgent={focusAgentComposer}
                onStartTopicBrief={() => {
                  focusAgentComposer();
                  setComposerDraftSeed({
                    id: Date.now(),
                    text: '围绕城市社区适老化助餐服务满意度做一份第十七届国赛实证调研报告',
                  });
                }}
                onOpenQuickOpen={() => {
                  setPaletteInitialQuery('');
                  setPaletteOpen(true);
                }}
                onOpenCommandPalette={() => {
                  setPaletteInitialQuery('>');
                  setPaletteOpen(true);
                }}
                onDropLocalFiles={files => {
                  void handleUploadLocalFiles(files);
                }}
                onAcceptAllDiff={() => handleAcceptAllChangeSet()}
                onAcceptSingleDiff={handleAcceptSingleDiff}
                onDiscardDiff={handleDiscardDiff}
                lockedSectionIds={lockedSectionIds}
                onToggleLockSection={handleToggleLockSection}
                estimatedPages={estimatedPages}
                onStageAutoHealReport={handleStageAutoHealReport}
                onRunSingleOperator={handleRunSingleOperator}
                onExportPptx={() => void handleExport('export-pptx')}
                onOpenDefense={() => openPath(VIRTUAL_FILE_PATHS.defense, { pin: true })}
                paperAnnotations={paperAnnotations}
                onPaperSelectionAction={handlePaperSelectionAction}
                onCatalogEvidenceJump={handleCatalogEvidenceJump}
                onDeepExpandReport={handleDeepExpandReport}
                prismConfig={prismConfig}
              />

              {problemsOpen && (
                <IdeProblemsDrawer
                  problems={problems}
                  running={running}
                  onSelectProblem={problem => {
                    openPath(problem.targetPath, {
                      pin: true,
                      anchor: problem.targetAnchor,
                    });
                  }}
                  onQuickFixProblem={problem => {
                    if (!problem.quickFixPrompt) return;
                    focusAgentComposer();
                    void handleSendMessage(problem.quickFixPrompt, [], { bypassBriefCard: true });
                  }}
                  onBatchQuickFix={fixable => {
                    const labels = fixable
                      .slice(0, 5)
                      .map(p => p.label)
                      .join('、');
                    const needsFullPipeline = fixable.some(p =>
                      p.quickFixPrompt?.startsWith('@全流程成稿'),
                    );
                    const batchPrompt = needsFullPipeline
                      ? `@全流程成稿 请批量补齐实证模型、原生矢量图表、规范文献与双卷附录，重点修复：${labels}`
                      : `@国赛范文骨架 请针对体检待改进项（${labels}）执行批量骨架精修、边界补齐与规范对齐`;
                    focusAgentComposer();
                    void handleSendMessage(batchPrompt, [], { bypassBriefCard: true });
                  }}
                  onClose={() => setProblemsOpen(false)}
                />
              )}
            </main>

            {dualDockOpen && (
              <aside className={styles.rightDock} aria-label="右侧项目文件树与章节大纲">
                <IdeExplorerPane
                  tree={tree}
                  activePath={activePrimaryPath}
                  activeAnchor={activePrimaryAnchor}
                  modifiedPaths={modifiedPaths}
                  localFolderName={mountedFolderName}
                  localSyncBusy={localSyncBusy}
                  onMountLocalFolder={() => {
                    void handleMountLocalFolder();
                  }}
                  onPullLocalFolder={() => {
                    void handlePullLocalFolder(false);
                  }}
                  onOpenFile={openVirtualNode}
                  onOpenPinnedEntry={openPinnedShelfEntry}
                  onAttachPinnedEntry={handleAttachPinnedToAgent}
                  onRenameFile={handleRenameFile}
                  onAttachToAgent={handleAttachNodeToAgent}
                  onUploadLocalFiles={files => {
                    void handleUploadLocalFiles(files);
                  }}
                  onOpenProjects={() => openSystemTab('projects')}
                />
              </aside>
            )}
              </>
            )}
          </div>

          <IdeStatusBar
            isCloudSynced={Boolean(session?.authenticated && projectId)}
            localFolderName={mountedFolderName}
            errorCount={errorCount}
            warningCount={warningCount}
            passedChecks={passedChecks}
            totalChecks={totalChecks}
            juryScore={benchmark.score}
            mainChars={mainChars}
            estimatedPages={estimatedPages}
            pageLimit={MAIN_PAGE_LIMIT}
            modelsCount={modelsCount}
            chartsCount={chartsCount}
            tablesCount={tablesCount}
            refsCount={refsCount}
            running={running}
            prismConfig={prismConfig}
            onChangePrismConfig={handleChangePrismConfig}
            onOpenPrismDock={openPrismDock}
            onNotify={showToast}
            onOpenModels={() => {
              setFocusChatMode(false);
              openPath(VIRTUAL_FILE_PATHS.models, { pin: true });
            }}
            exportingLabel={exportingLabel}
            onMountOrSyncLocalFolder={() => {
              if (mountedFolderName) {
                void handlePullLocalFolder(false);
              } else {
                void handleMountLocalFolder();
              }
            }}
            onToggleProblems={() => setProblemsOpen(v => !v)}
            onOpenPreflight={() => openPath(VIRTUAL_FILE_PATHS.exportBundle, { pin: true })}
            onOpenServices={() => openSystemTab('services')}
            byokActiveLabel={sovereignByok?.model ?? null}
            onOpenModelVault={() => setModelVaultOpen(true)}
            onExport={kind => {
              void handleExport(kind);
            }}
          />

          <IdeModelVaultPopover
            open={modelVaultOpen}
            onClose={() => setModelVaultOpen(false)}
            onChanged={cfg => {
              setSovereignByok(cfg);
              showToast(
                cfg
                  ? `已启用主权 BYOK 算力：${cfg.label}（零数据库入库）`
                  : '已清除会话内自带 API Key。',
              );
            }}
            onOpenHostedServices={() => openSystemTab('services')}
          />

          {paletteOpen && (
            <IdeCommandPalette
              key={paletteInitialQuery}
              initialQuery={paletteInitialQuery}
              items={paletteItems}
              onClose={() => setPaletteOpen(false)}
              onSelect={handleSelectCommand}
            />
          )}

          {prismDockOpen && (
            <IdePrismDock
              open={prismDockOpen}
              initialTab={prismDockTab}
              config={prismConfig}
              results={report.quality?.results ?? []}
              onClose={() => setPrismDockOpen(false)}
              onChange={handleChangePrismConfig}
              onInspectModel={resultId => {
                setFocusChatMode(false);
                openPath(VIRTUAL_FILE_PATHS.models, { pin: true, anchor: resultId });
              }}
              onDispatchPrompt={prompt => {
                setComposerDraftSeed({ id: Date.now(), text: prompt });
                focusAgentComposer();
              }}
              onRunSingleOperator={handleRunSingleOperator}
              onNotify={showToast}
            />
          )}

          {toastText && (
            <div className={styles.toastBanner} role="status" aria-live="polite">
              {toastText}
            </div>
          )}
        </div>
      </WorkbenchNavProvider>
    </ThemeProvider>
  );
}
