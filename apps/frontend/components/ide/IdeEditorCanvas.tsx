'use client';

import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type {
  PaperAnnotation,
  PaperSectionDiff,
  PaperSelectionAction,
} from '@/components/editors/ReportPaper';
import { Icon } from '@/components/agent/icons';
import CaliperSeal from '@/components/motion/CaliperSeal';
import type { WorkbenchPanel } from '@/components/workbench/nav-context';
import type { ArtifactRecord } from '@/lib/agent/artifact-library';
import {
  parseEditorContent,
  sectionProseText,
  type EditorContent,
  type ReportSection,
} from '@/lib/editor-model';
import { appendEvidenceAppendixSections } from '@/lib/evidence-appendices';
import type { IdeAgentStepTrace } from '@/lib/ide/ide-agent-runner';
import {
  DEFAULT_PRISM_CONFIG,
  type PrismOpticalConfig,
} from '@/lib/ide/prism-appearance';
import {
  type IdeProjectSnapshot,
  type VirtualFileKind,
  type WorkspaceChangeSet,
} from '@/lib/ide/project-fs';
import type { IdeTab, IdeTabGroup, IdeTabGroupId, IdeTabsState } from '@/lib/ide/workspace-tabs';
import type { Questionnaire } from '@/lib/questionnaire';
import { referenceNumbers, type ReferenceEntry } from '@/lib/references';
import { defaultProjectVisualStyle } from '@/lib/report-figure-schema';
import { reportPart } from '@/lib/report-format';
import IdeDiffReviewTab from './IdeDiffReviewTab';
import styles from './IdeWorkbench.module.css';

const ReportPaper = dynamic(() => import('@/components/editors/ReportPaper'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在渲染 A4 报告纸面…</p>,
});
const LatexWorkbench = dynamic(() => import('@/components/editors/LatexWorkbench'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在载入 CTeX 排版编辑器…</p>,
});
const IdeCoverFrameStudio = dynamic(() => import('./IdeCoverFrameStudio'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在载入封面装帧与透明 A4 页框工坊…</p>,
});
const IdeJuryCourtPanel = dynamic(() => import('./IdeJuryCourtPanel'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在载入国赛红队盲审法庭…</p>,
});
const IdeDefenseArenaTab = dynamic(() => import('./IdeDefenseArenaTab'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在载入总决赛靶向答辩攻防竞技场…</p>,
});
const IdeSlidesDeckStudio = dynamic(() => import('./IdeSlidesDeckStudio'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在载入 16:9 总决赛 10 页路演幻灯片工坊…</p>,
});
const ReferencesPanel = dynamic(() => import('@/components/editors/ReferencesPanel'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在载入参考文献库…</p>,
});
const EvidenceAppendicesPanel = dynamic(() => import('@/components/editors/EvidenceAppendicesPanel'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在载入独立附录编排…</p>,
});
const IdeSpillViewerTab = dynamic(() => import('./IdeSpillViewerTab'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在载入长表无损归档详表…</p>,
});
const IdeLibraryHubTab = dynamic(() => import('./IdeLibraryHubTab'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在载入优秀案例与科研资料库…</p>,
});
const IdeModelsLedgerTab = dynamic(() => import('./IdeModelsLedgerTab'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在载入已锁定实证模型台账…</p>,
});
const IdePrismRippleCanvas = dynamic(() => import('./IdePrismRippleCanvas'), {
  ssr: false,
});
const IdeArtifactShelfTab = dynamic(() => import('./IdeArtifactShelfTab'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在载入项目产出物与素材架…</p>,
});

type Props = {
  tabsState: IdeTabsState;
  panels: Record<WorkbenchPanel, ReactNode>;
  report: EditorContent;
  design: Questionnaire | null;
  owner: string;
  projectId: string | null;
  reviewerName: string;
  currentSnapshot: IdeProjectSnapshot;
  pendingChangeSet: WorkspaceChangeSet | null;
  pendingCandidate: IdeProjectSnapshot | null;
  diffFocusPath?: string;
  acceptedDiffPaths: ReadonlySet<string>;
  running?: boolean;
  liveStep?: IdeAgentStepTrace | null;
  liveSteps?: readonly IdeAgentStepTrace[];
  runStartedAt?: number | null;
  acceptFlashTick?: number;
  onSelectTab: (path: string, group: IdeTabGroupId) => void;
  onPinTab: (path: string, group: IdeTabGroupId) => void;
  onCloseTab: (path: string, group: IdeTabGroupId) => void;
  onFocusGroup: (group: IdeTabGroupId) => void;
  onToggleSplit: () => void;
  onSelectAnchor: (path: string, anchor: string) => void;
  onUpdateReport: (next: EditorContent, message?: string) => void;
  onOpenSection: (sectionId: string) => void;
  onRunPrompt: (prompt: string) => void;
  onApplyArtifact: (record: ArtifactRecord, sectionId: string | null) => { ok: boolean; reason?: string };
  onOpenLibraryHub: () => void;
  onSwitchLibraryTabPath?: (group: IdeTabGroupId, oldPath: string, nextPath: string, nextTitle: string, badge: string) => void;
  onFocusAgent: () => void;
  onStartTopicBrief?: () => void;
  onOpenQuickOpen: () => void;
  onOpenCommandPalette: () => void;
  onDropLocalFiles: (files: FileList) => void;
  onAcceptAllDiff: () => void;
  onAcceptSingleDiff: (kind: VirtualFileKind, path: string) => void;
  onDiscardDiff: () => void;
  lockedSectionIds: ReadonlySet<string>;
  onToggleLockSection: (sectionId: string) => void;
  paperAnnotations: readonly PaperAnnotation[];
  onPaperSelectionAction: (selection: PaperSelectionAction) => void;
  onCatalogEvidenceJump: (targetAttr: 'xref' | 'cite', targetId: string) => void;
  onDeepExpandReport: () => void;
  estimatedPages?: number;
  onStageAutoHealReport?: (nextReport: EditorContent, labels: string[]) => void;
  onRunSingleOperator?: (operatorId: string, label: string) => Promise<void> | void;
  onExportPptx?: () => void;
  onOpenDefense?: () => void;
  prismConfig?: PrismOpticalConfig;
};

function computeInlinePaperDiffs(
  baseReport: EditorContent,
  candidateReport: EditorContent | null,
  lockedIds: ReadonlySet<string>,
): PaperSectionDiff[] {
  if (!candidateReport) return [];
  const baseById = new Map(baseReport.report.map(s => [s.id, s]));
  const candById = new Map(candidateReport.report.map(s => [s.id, s]));
  const splitLines = (sec: ReportSection | undefined): string[] =>
    sec
      ? sectionProseText(sec)
          .split(/\r\n|\r|\n/u)
          .map(l => l.trim())
          .filter(Boolean)
      : [];

  const out: PaperSectionDiff[] = [];
  for (const candSec of candidateReport.report) {
    const baseSec = baseById.get(candSec.id);
    const a = splitLines(baseSec);
    const b = splitLines(candSec);
    const sameText = a.length === b.length && a.every((line, idx) => line === b[idx]);
    const sameBlocks = (baseSec?.blocks?.length ?? 0) === (candSec.blocks?.length ?? 0);
    if (baseSec && sameText && sameBlocks && baseSec.title === candSec.title) continue;

    const chunks: PaperSectionDiff['chunks'] = [];
    const maxLen = Math.max(a.length, b.length);
    let totalChanged = 0;
    for (let i = 0; i < maxLen; i += 1) {
      if (a[i] === b[i]) continue;
      totalChanged += 1;
      if (chunks.length >= 6) continue;
      if (i < a.length && i < b.length) {
        chunks.push({ kind: 'changed', index: i, before: a[i], after: b[i] });
      } else if (i < a.length) {
        chunks.push({ kind: 'removed', index: i, before: a[i] });
      } else {
        chunks.push({ kind: 'added', index: i, after: b[i] });
      }
    }
    if (totalChanged === 0 && !sameBlocks) {
      totalChanged = Math.abs((candSec.blocks?.length ?? 0) - (baseSec?.blocks?.length ?? 0)) || 1;
      chunks.push({
        kind: 'added',
        index: 0,
        after: `新增或更新图表与内容块（共 ${candSec.blocks?.length ?? 0} 项）`,
      });
    }
    out.push({
      sectionId: candSec.id,
      title: candSec.title,
      mode: 'candidate',
      changeType: baseSec ? 'updated' : 'added',
      chunks,
      totalChanged: Math.max(1, totalChanged),
      locked: lockedIds.has(candSec.id),
    });
  }

  for (const baseSec of baseReport.report) {
    if (!candById.has(baseSec.id)) {
      const a = splitLines(baseSec);
      out.push({
        sectionId: baseSec.id,
        title: baseSec.title,
        mode: 'candidate',
        changeType: 'removed',
        chunks: a.slice(0, 4).map((line, index) => ({ kind: 'removed', index, before: line })),
        totalChanged: Math.max(1, a.length),
        locked: lockedIds.has(baseSec.id),
      });
    }
  }
  return out;
}

function panelKeyForTab(kind: VirtualFileKind): WorkbenchPanel | null {
  switch (kind) {
    case 'questionnaire':
      return 'design';
    case 'sampling':
      return 'sampling';
    case 'dataset':
    case 'models':
      return 'analysis';
    case 'findings':
    case 'slides':
      return 'editor';
    case 'defense':
      return 'defense';
    case 'export-bundle':
      return 'preflight';
    case 'services':
      return 'services';
    case 'projects':
      return 'workspace';
    default:
      return null;
  }
}

export default function IdeEditorCanvas({
  tabsState,
  panels,
  report,
  design,
  owner,
  projectId,
  reviewerName,
  currentSnapshot,
  pendingChangeSet,
  pendingCandidate,
  diffFocusPath,
  acceptedDiffPaths,
  running = false,
  liveStep = null,
  liveSteps = [],
  runStartedAt = null,
  acceptFlashTick = 0,
  onSelectTab,
  onPinTab,
  onCloseTab,
  onFocusGroup,
  onToggleSplit,
  onSelectAnchor,
  onUpdateReport,
  onOpenSection,
  onRunPrompt,
  onApplyArtifact,
  onOpenLibraryHub,
  onSwitchLibraryTabPath,
  onFocusAgent,
  onStartTopicBrief,
  onOpenQuickOpen,
  onOpenCommandPalette,
  onDropLocalFiles,
  onAcceptAllDiff,
  onAcceptSingleDiff,
  onDiscardDiff,
  lockedSectionIds,
  onToggleLockSection,
  paperAnnotations,
  onPaperSelectionAction,
  onCatalogEvidenceJump,
  onDeepExpandReport,
  estimatedPages = 35,
  onStageAutoHealReport,
  onRunSingleOperator,
  onExportPptx,
  onOpenDefense,
  prismConfig = DEFAULT_PRISM_CONFIG,
}: Props) {
  const [reportViewMode, setReportViewMode] = useState<'paper' | 'studio' | 'paper-diff'>('paper');
  const [refSubMode, setRefSubMode] = useState<'bib' | 'diagnose'>('bib');
  const [dropActive, setDropActive] = useState(false);
  const [forgeElapsedMs, setForgeElapsedMs] = useState(0);
  const [paperFlashActive, setPaperFlashActive] = useState(false);
  const emptyFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!running || !runStartedAt) {
      setForgeElapsedMs(0);
      return;
    }
    setForgeElapsedMs(Math.max(100, Date.now() - runStartedAt));
    const timer = window.setInterval(() => {
      setForgeElapsedMs(Math.max(100, Date.now() - runStartedAt));
    }, 100);
    return () => window.clearInterval(timer);
  }, [running, runStartedAt]);

  useEffect(() => {
    if (acceptFlashTick <= 0) return;
    setPaperFlashActive(true);
    const timer = window.setTimeout(() => setPaperFlashActive(false), 1200);
    return () => window.clearTimeout(timer);
  }, [acceptFlashTick]);

  const forgeProgressPct = running
    ? Math.min(
        96,
        Math.max(
          16,
          Math.round(
            (((liveStep?.stepIndex ?? 1) - (liveStep?.status === 'done' ? 0 : 0.35)) /
              Math.max(1, liveStep?.totalSteps ?? 5)) *
              100,
          ),
        ),
      )
    : 0;

  const hasPendingReportDiff = Boolean(
    pendingCandidate &&
      pendingChangeSet?.files.some(f => f.kind === 'report' && !acceptedDiffPaths.has(f.path)),
  );
  const effectiveReportViewMode =
    reportViewMode === 'paper-diff' && !hasPendingReportDiff ? 'paper' : reportViewMode;

  const paperDiffs = useMemo(
    () =>
      hasPendingReportDiff
        ? computeInlinePaperDiffs(report, pendingCandidate?.report ?? null, lockedSectionIds)
        : [],
    [hasPendingReportDiff, report, pendingCandidate, lockedSectionIds],
  );

  const refState = useMemo(() => {
    const refs = report.references ?? [];
    const { numbers, uncited: uncitedEntries } = referenceNumbers(report);
    const uncited = new Set(uncitedEntries.map(r => r.id));
    const legacyRefSec = report.report.find(s => reportPart(s.title) === 'references');
    return { refs, numbers, uncited, legacy: legacyRefSec?.body ?? '' };
  }, [report]);

  const visualStyle = report.visualStyle ?? defaultProjectVisualStyle();

  const handleEmptyDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDropActive(false);
    if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
      onDropLocalFiles(event.dataTransfer.files);
    }
  };

  const renderTabBody = (tab: IdeTab, groupId: IdeTabGroupId) => {
    const primaryActive = tabsState.primary.tabs.find(t => t.path === tabsState.primary.activePath);
    const primaryPanelKey = primaryActive ? panelKeyForTab(primaryActive.kind) : null;
    const thisPanelKey = panelKeyForTab(tab.kind);
    const sharesStatefulPanelWithPrimary =
      groupId === 'secondary' &&
      thisPanelKey !== null &&
      (thisPanelKey === primaryPanelKey ||
        (primaryActive?.kind === 'report' && effectiveReportViewMode === 'studio' && thisPanelKey === 'editor'));

    if (tab.kind === 'diff-review') {
      return (
        <IdeDiffReviewTab
          changeSet={pendingChangeSet}
          candidate={pendingCandidate}
          current={currentSnapshot}
          initialFocusPath={diffFocusPath}
          acceptedPaths={acceptedDiffPaths}
          onAcceptAll={onAcceptAllDiff}
          onAcceptSingleFile={onAcceptSingleDiff}
          onDiscard={onDiscardDiff}
        />
      );
    }

    if (tab.kind === 'spill-viewer') {
      const spillUri = tab.anchor || decodeURIComponent(tab.path.replace(/^__ide__\/spill\//u, ''));
      return <IdeSpillViewerTab spillUri={spillUri} fallbackTitle={tab.name} />;
    }

    if (tab.kind === 'library') {
      return (
        <IdeLibraryHubTab
          tabPath={tab.path}
          panels={panels}
          report={report}
          onCommitReport={onUpdateReport}
          onOpenSection={onOpenSection}
          onRunPrompt={onRunPrompt}
          onSwitchLibraryPath={(nextPath, nextTitle, badge) =>
            onSwitchLibraryTabPath?.(groupId, tab.path, nextPath, nextTitle, badge)
          }
        />
      );
    }

    if (tab.kind === 'artifact-shelf') {
      return (
        <IdeArtifactShelfTab
          owner={owner}
          projectId={projectId}
          report={report}
          pendingCandidateReport={pendingCandidate?.report ?? null}
          pendingChangeSetId={pendingChangeSet?.id}
          activeSectionId={
            tabsState.primary.tabs.find(t => t.kind === 'report')?.anchor ??
            report.report[0]?.id ??
            null
          }
          onApplyArtifact={onApplyArtifact}
          onCommitReport={onUpdateReport}
          onSendPrompt={onRunPrompt}
          onFocusAgent={onFocusAgent}
          onCloseTab={() => onCloseTab(tab.path, groupId)}
        />
      );
    }

    if (tab.kind === 'report') {
      if (effectiveReportViewMode === 'studio' && groupId === 'primary') {
        return <div className={styles.paneInnerPad}>{panels.editor}</div>;
      }
      const showingOnPaperDiff =
        effectiveReportViewMode === 'paper-diff' &&
        groupId === 'primary' &&
        Boolean(pendingCandidate?.report);
      return (
        <div className={`${styles.paneInnerPad} ${styles.reportPaperHost}`}>
          <ReportPaper
            content={showingOnPaperDiff && pendingCandidate ? pendingCandidate.report : report}
            activeSectionId={tab.anchor ?? null}
            onPick={sectionId => onSelectAnchor(tab.path, sectionId)}
            label={showingOnPaperDiff ? '报告正文 A4 原位差异审阅' : '报告正文 A4 纸面预览'}
            annotations={paperAnnotations}
            onSelectionAction={onPaperSelectionAction}
            onCatalogClick={onCatalogEvidenceJump}
            sectionDiffs={showingOnPaperDiff ? paperDiffs : undefined}
            onToggleDiffLock={onToggleLockSection}
            onApplyRevisionDiff={showingOnPaperDiff ? onAcceptAllDiff : undefined}
            onKeepRevisionDiff={showingOnPaperDiff ? onDiscardDiff : undefined}
          />
        </div>
      );
    }

    if (tab.kind === 'latex') {
      return (
        <div className={styles.paneInnerPad}>
          <LatexWorkbench
            content={report}
            onChange={onUpdateReport}
            projectId={projectId ?? undefined}
          />
        </div>
      );
    }

    if (tab.kind === 'references') {
      if (refSubMode === 'diagnose' && groupId === 'primary') {
        return <div className={styles.paneInnerPad}>{panels.diagnose}</div>;
      }
      const updateReferences = (nextRefs: ReferenceEntry[]) => {
        try {
          onUpdateReport(parseEditorContent({ ...report, references: nextRefs }));
        } catch {
          onUpdateReport({ ...report, references: nextRefs });
        }
      };
      return (
        <div className={styles.paneInnerPad}>
          <ReferencesPanel
            references={refState.refs}
            numbers={refState.numbers}
            uncited={refState.uncited}
            legacy={refState.legacy}
            onChange={updateReferences}
            onImport={entries => updateReferences([...refState.refs, ...entries])}
          />
        </div>
      );
    }

    if (tab.kind === 'page-art') {
      return (
        <div className={styles.paneInnerPad}>
          <IdeCoverFrameStudio
            report={report}
            visualStyle={visualStyle}
            reviewerName={reviewerName}
            onUpdateReport={onUpdateReport}
          />
        </div>
      );
    }

    if (tab.kind === 'appendices') {
      const appendSections = (sections: ReportSection[]): boolean => {
        try {
          onUpdateReport(appendEvidenceAppendixSections(report, sections));
          return true;
        } catch {
          return false;
        }
      };
      const appendSingle = (section: ReportSection): boolean => {
        try {
          const kept = report.report.filter(s => s.id !== section.id);
          onUpdateReport(parseEditorContent({ ...report, report: [...kept, section] }));
          return true;
        } catch {
          return false;
        }
      };
      return (
        <div className={styles.paneInnerPad}>
          <EvidenceAppendicesPanel
            content={report}
            questionnaire={design}
            projectId={projectId ?? undefined}
            onApply={appendSections}
            onAppendPolicyBrief={appendSingle}
            onAppendComplianceLedger={appendSingle}
            onAppendTriangulation={appendSingle}
            onAppendCitationProvenance={appendSingle}
          />
        </div>
      );
    }

    if (sharesStatefulPanelWithPrimary) {
      return (
        <div className={`${styles.paneInnerPad} ${styles.reportPaperHost}`}>
          <ReportPaper
            content={report}
            activeSectionId={tab.anchor ?? null}
            label="右侧同步预览"
          />
        </div>
      );
    }

    if (tab.kind === 'models') {
      return (
        <IdeModelsLedgerTab
          report={report}
          analysisStudio={panels.analysis}
          initialResultId={tab.anchor ?? null}
          onJumpToSection={sectionId => onOpenSection(sectionId)}
          onDispatchPrompt={onRunPrompt}
          onRunSingleOperator={onRunSingleOperator}
        />
      );
    }

    if (tab.kind === 'slides') {
      return (
        <div className={styles.paneInnerPad}>
          <IdeSlidesDeckStudio
            report={report}
            onUpdateReport={onUpdateReport}
            onExportPptx={onExportPptx}
            onOpenDefense={onOpenDefense}
          />
        </div>
      );
    }

    if (tab.kind === 'defense') {
      return (
        <div className={styles.paneInnerPad}>
          <IdeDefenseArenaTab
            report={report}
            questionnaire={design}
            onOpenSection={onOpenSection}
          />
          {panels.defense}
        </div>
      );
    }

    if (tab.kind === 'export-bundle') {
      return (
        <div className={styles.paneInnerPad}>
          <IdeJuryCourtPanel
            report={report}
            questionnaire={design}
            estimatedPages={estimatedPages}
            onOpenSection={onOpenSection}
            onStageAutoHeal={(nextReport, labels) => {
              if (onStageAutoHealReport) {
                onStageAutoHealReport(nextReport, labels);
              } else {
                onUpdateReport(nextReport, `红队自愈已修复 ${labels.length} 项`);
              }
            }}
          />
          {panels.preflight}
        </div>
      );
    }

    if (thisPanelKey) {
      return <div className={styles.paneInnerPad}>{panels[thisPanelKey]}</div>;
    }

    return (
      <div className={styles.paneInnerPad}>
        <ReportPaper content={report} activeSectionId={tab.anchor ?? null} />
      </div>
    );
  };

  const handleRimMove = (e: ReactMouseEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--prism-mx', `${e.clientX - rect.left}px`);
    e.currentTarget.style.setProperty('--prism-my', `${e.clientY - rect.top}px`);
  };

  const renderGroup = (group: IdeTabGroup) => {
    const activeTab = group.tabs.find(t => t.path === group.activePath) ?? group.tabs[0] ?? null;
    const isSecondary = group.id === 'secondary';
    const activeSectionTitle =
      activeTab?.anchor
        ? report.report.find(s => s.id === activeTab.anchor)?.title
        : undefined;

    if (!activeTab) {
      return (
        <div
          className={`${styles.paneGroup} ${isSecondary ? styles.paneGroupSecondary : ''}`}
          onMouseDown={() => onFocusGroup(group.id)}
        >
          <div
            className={`${styles.emptyCanvas} ${dropActive ? styles.emptyDropActive : ''}`}
            onDragOver={e => {
              if (e.dataTransfer?.types?.includes('Files')) {
                e.preventDefault();
                setDropActive(true);
              }
            }}
            onDragLeave={() => setDropActive(false)}
            onDrop={handleEmptyDrop}
          >
            <input
              ref={emptyFileInputRef}
              type="file"
              aria-label="选择本地问卷 CSV 数据或工程 JSON 备份"
              accept=".csv,.tsv,.json,.txt,.md,.png,.jpg,.jpeg,.webp,.svg"
              multiple
              hidden
              onChange={e => {
                if (e.target.files && e.target.files.length > 0) {
                  onDropLocalFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />

            <IdePrismRippleCanvas
              palette={prismConfig.palette}
              accent={prismConfig.accent}
              intensity={prismConfig.auraIntensity}
              enabled={prismConfig.rippleMatrix}
              className={styles.prismRippleCanvas}
            />
            <div className={styles.prismHorizonLayer} aria-hidden="true" />
            <div className={styles.emptyCanvasScroll} data-testid="evix-welcome-scroll">
              <div className={styles.welcomeStage}>
              <div className={styles.welcomeEyebrow}>
                <span className={styles.welcomeEyebrowDot} aria-hidden="true" />
                <span>证见 EVI-X · 光学实证调研与国赛排印工坊</span>
              </div>

              <h1 className={styles.emptyTitle}>把真实调查数据，锻造成出版级实证报告</h1>

              <div className={styles.welcomeCaliperWrap}>
                <CaliperSeal mode="spine" />
              </div>

              <div className={styles.welcomeBento} aria-label="实证引擎状态与能力池">
                <div
                  className={`${styles.welcomeBentoCard} ${styles.prismRimSurface}`}
                  onMouseMove={handleRimMove}
                >
                  <div className={styles.bentoHead}>
                    <span className={styles.bentoTitle}>31 阶实证完备度矩阵</span>
                    <span className={styles.bentoSub}>
                      {report.quality?.results.length
                        ? `已锁定 ${report.quality.results.length} 项`
                        : '31 阶引擎待命'}
                    </span>
                  </div>
                  <div className={styles.activityMatrix} aria-hidden="true">
                    {Array.from({ length: 36 }, (_, i) => {
                      const lockedCount = report.quality?.results.length ?? 0;
                      const lv =
                        lockedCount > 0
                          ? i < lockedCount
                            ? i % 3 === 0
                              ? styles.matrixCellL3
                              : styles.matrixCellL2
                            : styles.matrixCellL1
                          : (i * 7 + 3) % 11 < 3
                            ? styles.matrixCellL3
                            : (i * 5 + 1) % 7 < 3
                              ? styles.matrixCellL2
                              : (i + 2) % 3 === 0
                                ? styles.matrixCellL1
                                : '';
                      return <span key={i} className={`${styles.matrixCell} ${lv}`} />;
                    })}
                  </div>
                  <div className={styles.bentoStatRow}>
                    <span className={styles.bentoBigNum}>
                      {report.quality?.results.length
                        ? `${report.quality.results.length} 项模型已锁定`
                        : '0 积分 · 秒级直出'}
                    </span>
                    <span className={styles.bentoSub}>四阶质控 → HC3 → 文本 NLP</span>
                  </div>
                </div>

                <div
                  className={`${styles.welcomeBentoCard} ${styles.prismRimSurface}`}
                  onMouseMove={handleRimMove}
                >
                  <div className={styles.bentoHead}>
                    <span className={styles.bentoTitle}>国赛资料库与实证能力池</span>
                    <span className={styles.bentoSub}>实时就绪</span>
                  </div>
                  <div className={styles.bentoPoolList}>
                    <div className={styles.bentoPoolRow}>
                      <div className={styles.bentoPoolMeta}>
                        <span>历届国奖真封面与脉络档案馆</span>
                        <strong>204 篇 · 仅脉络</strong>
                      </div>
                      <div className={styles.bentoPoolTrack}>
                        <span className={styles.bentoPoolFill} style={{ width: '100%' }} />
                      </div>
                    </div>
                    <div className={styles.bentoPoolRow}>
                      <div className={styles.bentoPoolMeta}>
                        <span>本地实证计量、矢量图与三线表</span>
                        <strong>31 阶 · 19 图</strong>
                      </div>
                      <div className={styles.bentoPoolTrack}>
                        <span className={styles.bentoPoolFill} style={{ width: '96%' }} />
                      </div>
                    </div>
                    <div className={styles.bentoPoolRow}>
                      <div className={styles.bentoPoolMeta}>
                        <span>县域图鉴与双卷排印导出引擎</span>
                        <strong>2,845 县 · DOCX/TeX</strong>
                      </div>
                      <div className={styles.bentoPoolTrack}>
                        <span className={styles.bentoPoolFill} style={{ width: '100%' }} />
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className={styles.welcomeGrid}>
                <button
                  type="button"
                  className={`${styles.welcomeCard} ${styles.prismRimSurface}`}
                  onMouseMove={handleRimMove}
                  onClick={() => emptyFileInputRef.current?.click()}
                >
                  <span className={`${styles.welcomeCardIcon} ${styles.welcomeCardToneEmerald}`} aria-hidden="true">
                    <svg viewBox="0 0 24 24" width={19} height={19} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" fill="currentColor" fillOpacity="0.12" />
                      <path d="M3.5 9.5h17M9.5 9.5v10M15.2 14.5l-2.2-2.2-2.2 2.2M13 12.3V17" />
                    </svg>
                  </span>
                  <span className={styles.welcomeCardBody}>
                    <span className={styles.welcomeCardTitle}>导入真实问卷 CSV</span>
                    <span className={styles.welcomeCardDesc}>
                      一键执行四阶质控、31 阶实证计量与全套矢量图起草
                    </span>
                  </span>
                  <span className={styles.welcomeCardArrow} aria-hidden="true">›</span>
                </button>

                <button
                  type="button"
                  className={`${styles.welcomeCard} ${styles.prismRimSurface}`}
                  onMouseMove={handleRimMove}
                  onClick={() => (onStartTopicBrief ? onStartTopicBrief() : onFocusAgent())}
                >
                  <span className={`${styles.welcomeCardIcon} ${styles.welcomeCardToneTeal}`} aria-hidden="true">
                    <svg viewBox="0 0 24 24" width={19} height={19} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 3.8 18.4 7.5v9L12 20.2l-6.4-3.7v-9L12 3.8Z" fill="currentColor" fillOpacity="0.12" />
                      <path d="M12 8.2v7.6M8.2 12h7.6" />
                    </svg>
                  </span>
                  <span className={styles.welcomeCardBody}>
                    <span className={styles.welcomeCardTitle}>零数据 3 秒课题定调</span>
                    <span className={styles.welcomeCardDesc}>
                      输入课题方向，自动匹配双段标题与六大母型
                    </span>
                  </span>
                  <span className={styles.welcomeCardArrow} aria-hidden="true">›</span>
                </button>

                <button
                  type="button"
                  className={`${styles.welcomeCard} ${styles.prismRimSurface}`}
                  onMouseMove={handleRimMove}
                  onClick={onOpenLibraryHub}
                >
                  <span className={`${styles.welcomeCardIcon} ${styles.welcomeCardToneGold}`} aria-hidden="true">
                    <Icon name="page-grid" size={19} variant="duotone" />
                  </span>
                  <span className={styles.welcomeCardBody}>
                    <span className={styles.welcomeCardTitle}>205 篇获奖范文与图表库</span>
                    <span className={styles.welcomeCardDesc}>
                      拆解国奖结构，一键插入三线表与县域图鉴
                    </span>
                  </span>
                  <span className={styles.welcomeCardArrow} aria-hidden="true">›</span>
                </button>

                <button
                  type="button"
                  className={`${styles.welcomeCard} ${styles.prismRimSurface}`}
                  onMouseMove={handleRimMove}
                  onClick={onOpenCommandPalette}
                >
                  <span className={`${styles.welcomeCardIcon} ${styles.welcomeCardToneIndigo}`} aria-hidden="true">
                    <svg viewBox="0 0 24 24" width={19} height={19} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="10.8" cy="10.8" r="6.2" fill="currentColor" fillOpacity="0.12" />
                      <path d="m15.4 15.4 4.4 4.4M8.6 10.8h4.4M10.8 8.6v4.4" />
                    </svg>
                  </span>
                  <span className={styles.welcomeCardBody}>
                    <span className={styles.welcomeCardTitle}>快速检索与命令面板</span>
                    <span className={styles.welcomeCardDesc}>
                      直达任意章节、双卷合规体检、分屏对照与一键导出
                    </span>
                  </span>
                  <span className={styles.welcomeCardArrow} aria-hidden="true">›</span>
                </button>
              </div>

              <button
                type="button"
                className={styles.welcomeDropZone}
                onClick={() => emptyFileInputRef.current?.click()}
              >
                <svg viewBox="0 0 20 20" width={15} height={15} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M10 13.5V4.5M6.5 8 10 4.5 13.5 8M4 14.5v1a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5v-1" />
                </svg>
                <span>拖入 .csv 问卷数据或 .json 工程备份，即刻启动四阶质控与 31 阶实证建模</span>
              </button>

              <div className={styles.shortcutTable}>
                <button type="button" className={styles.shortcutRowBtn} onClick={onFocusAgent}>
                  <span>聚焦侧栏对话</span>
                  <kbd className={styles.kbd}>Ctrl+L</kbd>
                </button>
                <button type="button" className={styles.shortcutRowBtn} onClick={onOpenQuickOpen}>
                  <span>快速打开文件</span>
                  <kbd className={styles.kbd}>Ctrl+P</kbd>
                </button>
                <button type="button" className={styles.shortcutRowBtn} onClick={onOpenCommandPalette}>
                  <span>命令面板</span>
                  <kbd className={styles.kbd}>Ctrl+Shift+P</kbd>
                </button>
              </div>
            </div>
            </div>
          </div>
        </div>
      );
    }

    const folderSegment =
      activeTab.kind === 'spill-viewer'
        ? '长表无损归档'
        : activeTab.kind === 'library' || activeTab.kind === 'artifact-shelf'
          ? '00_优秀资料与素材库'
          : activeTab.path.includes('/') && !activeTab.path.startsWith('__ide__/')
            ? activeTab.path.split('/')[0]
            : '工作区视图';

    return (
      <div
        className={`${styles.paneGroup} ${isSecondary ? styles.paneGroupSecondary : ''}`}
        onMouseDown={() => onFocusGroup(group.id)}
      >
        <div className={styles.tabBar} role="tablist" aria-label={isSecondary ? '右侧分屏标签栏' : '主编辑器标签栏'}>
          <div className={styles.tabStrip}>
            {group.tabs.map(tab => {
              const active = tab.path === activeTab.path;
              return (
                <div
                  key={tab.path}
                  className={`${styles.tabItem} ${active ? styles.tabItemActive : ''}`}
                  onDoubleClick={() => onPinTab(tab.path, group.id)}
                  title={tab.preview ? `${tab.name}（预览标签，双击固定）` : tab.name}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`${styles.tabTitleBtn} ${tab.preview ? styles.tabPreviewTitle : ''}`}
                    onClick={() => onSelectTab(tab.path, group.id)}
                  >
                    {tab.name}
                  </button>
                  {tab.dirty && <span className={styles.dirtyDot} aria-label="未保存修改" />}
                  <button
                    type="button"
                    className={styles.tabCloseBtn}
                    aria-label={`关闭标签 ${tab.name}`}
                    onClick={e => {
                      e.stopPropagation();
                      onCloseTab(tab.path, group.id);
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>

          <div className={styles.tabBarActions}>
            {!isSecondary && (
              <button
                type="button"
                className={styles.iconBtn}
                aria-label={tabsState.splitOpen ? '关闭分屏对比' : '向右分屏对比'}
                title={tabsState.splitOpen ? '关闭分屏' : '向右分屏对比 (Ctrl+\\)'}
                onClick={onToggleSplit}
              >
                ◫
              </button>
            )}
          </div>
        </div>

        <div className={styles.breadcrumbBar}>
          <div className={styles.breadcrumbPath}>
            <span>{folderSegment}</span>
            <span aria-hidden="true">›</span>
            <strong style={{ color: 'var(--ide-text)', fontWeight: 500 }}>{activeTab.name}</strong>
            {activeSectionTitle && (
              <>
                <span aria-hidden="true">›</span>
                <span>{activeSectionTitle}</span>
              </>
            )}
          </div>

          <div className={styles.dockActions}>
            {activeTab.kind === 'report' && !isSecondary && (
              <>
                <div className={styles.segmentedControl} role="group" aria-label="报告视图模式">
                  <button
                    type="button"
                    aria-pressed={effectiveReportViewMode === 'paper'}
                    className={`${styles.segmentedBtn} ${effectiveReportViewMode === 'paper' ? styles.segmentedBtnActive : ''}`}
                    onClick={() => setReportViewMode('paper')}
                  >
                    A4 纸面预览
                  </button>
                  <button
                    type="button"
                    aria-pressed={effectiveReportViewMode === 'studio'}
                    className={`${styles.segmentedBtn} ${effectiveReportViewMode === 'studio' ? styles.segmentedBtnActive : ''}`}
                    onClick={() => setReportViewMode('studio')}
                  >
                    写作工坊
                  </button>
                  {hasPendingReportDiff && (
                    <button
                      type="button"
                      aria-pressed={effectiveReportViewMode === 'paper-diff'}
                      className={`${styles.segmentedBtn} ${effectiveReportViewMode === 'paper-diff' ? styles.segmentedBtnActive : ''}`}
                      onClick={() => setReportViewMode('paper-diff')}
                    >
                      原位审阅 ({paperDiffs.length})
                    </button>
                  )}
                </div>
                {(() => {
                  const lockTargetId = activeTab.anchor ?? report.report[0]?.id ?? null;
                  if (!lockTargetId) return null;
                  const isLocked = lockedSectionIds.has(lockTargetId);
                  return (
                    <button
                      type="button"
                      className={`${styles.toolbarActionBtn} ${isLocked ? styles.sectionLockBtnActive : ''}`}
                      aria-label="锁定或解锁当前章节防止覆盖"
                      aria-pressed={isLocked}
                      title={
                        isLocked
                          ? '当前章节已锁定，整篇重塑与扩写时自动保持零改动'
                          : '锁定当前章节，防止后续整篇重塑或扩写覆盖本节'
                      }
                      onClick={() => onToggleLockSection(lockTargetId)}
                    >
                      <svg viewBox="0 0 16 16" width={12} height={12} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
                        {isLocked ? (
                          <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
                        ) : (
                          <path d="M5.5 7V5a2.5 2.5 0 0 1 4.6-1.3" />
                        )}
                      </svg>
                      <span>{isLocked ? '已锁定章节' : '锁定当前章节'}</span>
                    </button>
                  );
                })()}
                <button
                  type="button"
                  className={styles.toolbarGoldBtn}
                  title="对未锁定章节执行深度学术扩写与文献核验"
                  onClick={onDeepExpandReport}
                >
                  <svg viewBox="0 0 16 16" width={12} height={12} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M8 2.2 9.8 6.2 13.8 8 9.8 9.8 8 13.8 6.2 9.8 2.2 8 6.2 6.2 8 2.2Z" />
                  </svg>
                  <span>深度扩写</span>
                </button>
              </>
            )}
            {activeTab.kind === 'references' && !isSecondary && (
              <div className={styles.segmentedControl} role="group" aria-label="文献视图模式">
                <button
                  type="button"
                  aria-pressed={refSubMode === 'bib'}
                  className={`${styles.segmentedBtn} ${refSubMode === 'bib' ? styles.segmentedBtnActive : ''}`}
                  onClick={() => setRefSubMode('bib')}
                >
                  参考文献库
                </button>
                <button
                  type="button"
                  aria-pressed={refSubMode === 'diagnose'}
                  className={`${styles.segmentedBtn} ${refSubMode === 'diagnose' ? styles.segmentedBtnActive : ''}`}
                  onClick={() => setRefSubMode('diagnose')}
                >
                  选题与文献诊断
                </button>
              </div>
            )}
          </div>
        </div>

        <div
          className={`${styles.paneContent} ${
            activeTab.kind === 'report' && (isSecondary || effectiveReportViewMode !== 'studio')
              ? styles.paperDeskCanvas
              : ''
          } ${paperFlashActive ? styles.paperSealFlash : ''}`}
        >
          <div key={activeTab.path} className={styles.paneRevealWrap}>
            {renderTabBody(activeTab, group.id)}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className={styles.editorArea}>
      {running && (
        <div
          className={styles.centerForgeBanner}
          data-testid="ide-center-forge-bar"
          role="status"
          aria-live="polite"
        >
          <div className={styles.centerForgeScanline} aria-hidden="true" />
          <div className={styles.centerForgeLeft}>
            <span className={styles.centerForgeSpinner} aria-hidden="true" />
            <span className={styles.centerForgeStageTag}>
              步骤 {liveStep?.stepIndex ?? 1}/{liveStep?.totalSteps ?? 5}
            </span>
            <strong className={styles.centerForgeTitle}>
              {liveStep?.label ?? '正在编排 26 阶实证调研与排印引擎'}
            </strong>
            <span className={styles.centerForgeDetail}>
              {liveStep?.detail ?? '四阶质控 → 信效度 → OLS/Logistic → 显性 IPA → A4 排印'}
            </span>
          </div>
          <div className={styles.centerForgeRight}>
            <span className={styles.centerForgeCount}>
              已完成 {liveSteps.filter(s => s.status === 'done').length} 阶
            </span>
            <span className={styles.centerForgeTimer}>
              {((forgeElapsedMs || liveStep?.elapsedMs || 100) / 1000).toFixed(1)}s
            </span>
            <span className={styles.centerForgeBarTrack} aria-hidden="true">
              <span
                className={styles.centerForgeBarFill}
                style={{ width: `${forgeProgressPct}%` }}
              />
            </span>
          </div>
        </div>
      )}
      {renderGroup(tabsState.primary)}
      {tabsState.splitOpen && renderGroup(tabsState.secondary)}
    </div>
  );
}
