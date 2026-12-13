'use client';

import dynamic from 'next/dynamic';
import { useMemo, useState, type DragEvent, type ReactNode } from 'react';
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
  applyReportFrame,
  parseEditorContent,
  sectionProseText,
  type EditorContent,
  type ReportSection,
} from '@/lib/editor-model';
import { appendEvidenceAppendixSections } from '@/lib/evidence-appendices';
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
const ReportFramePanel = dynamic(() => import('@/components/editors/ReportFramePanel'), {
  ssr: false,
  loading: () => <p role="status" className={styles.paneInnerPad}>正在载入页框与配色设置…</p>,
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
}: Props) {
  const [reportViewMode, setReportViewMode] = useState<'paper' | 'studio' | 'paper-diff'>('paper');
  const [refSubMode, setRefSubMode] = useState<'bib' | 'diagnose'>('bib');
  const [dropActive, setDropActive] = useState(false);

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
        <div className={styles.paneInnerPad}>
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
          <ReportFramePanel
            frame={report.reportFrame}
            visualStyle={visualStyle}
            reviewer={reviewerName}
            onApply={frame => {
              try {
                onUpdateReport(applyReportFrame(report, frame));
              } catch {
                /* Keep existing frame on validation error */
              }
            }}
            onPalette={style => {
              try {
                onUpdateReport(parseEditorContent({ ...report, version: 3, visualStyle: style }));
              } catch {
                onUpdateReport({ ...report, version: 3, visualStyle: style });
              }
            }}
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
        <div className={styles.paneInnerPad}>
          <ReportPaper
            content={report}
            activeSectionId={tab.anchor ?? null}
            label="右侧同步预览"
          />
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
            <CaliperSeal mode="spine" compact />
            <h1 className={styles.emptyTitle}>证见 EVI-X 实证调研工作台</h1>
            <button
              type="button"
              className={styles.libraryHeroBtn}
              onClick={onOpenLibraryHub}
            >
              <Icon name="page-grid" size={16} variant="duotone" />
              <span>浏览优秀范文与图表资料库</span>
            </button>
            <div className={styles.shortcutTable}>
              <button type="button" className={styles.shortcutRowBtn} onClick={onFocusAgent}>
                聚焦侧栏对话
              </button>
              <kbd className={styles.kbd}>Ctrl+L</kbd>
              <button type="button" className={styles.shortcutRowBtn} onClick={onOpenQuickOpen}>
                快速打开文件
              </button>
              <kbd className={styles.kbd}>Ctrl+P</kbd>
              <button type="button" className={styles.shortcutRowBtn} onClick={onOpenCommandPalette}>
                命令面板
              </button>
              <kbd className={styles.kbd}>Ctrl+Shift+P</kbd>
            </div>
            <p className={styles.emptyDropHint}>
              拖入问卷数据 .csv 或工程备份 .json 即可一键开始
            </p>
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
                <button
                  type="button"
                  className={styles.iconBtn}
                  onClick={() => setReportViewMode('paper')}
                  style={{ fontWeight: effectiveReportViewMode === 'paper' ? 600 : 400 }}
                >
                  A4 纸面预览
                </button>
                <button
                  type="button"
                  className={styles.iconBtn}
                  onClick={() => setReportViewMode('studio')}
                  style={{ fontWeight: effectiveReportViewMode === 'studio' ? 600 : 400 }}
                >
                  写作工坊
                </button>
                {hasPendingReportDiff && (
                  <button
                    type="button"
                    className={`${styles.iconBtn} ${effectiveReportViewMode === 'paper-diff' ? styles.reportDiffPillActive : ''}`}
                    onClick={() => setReportViewMode('paper-diff')}
                  >
                    原位审阅 ({paperDiffs.length})
                  </button>
                )}
                {(() => {
                  const lockTargetId = activeTab.anchor ?? report.report[0]?.id ?? null;
                  if (!lockTargetId) return null;
                  const isLocked = lockedSectionIds.has(lockTargetId);
                  return (
                    <button
                      type="button"
                      className={`${styles.iconBtn} ${isLocked ? styles.sectionLockBtnActive : ''}`}
                      aria-label="锁定或解锁当前章节防止覆盖"
                      aria-pressed={isLocked}
                      title={
                        isLocked
                          ? '当前章节已锁定，整篇重塑与扩写时自动保持零改动'
                          : '锁定当前章节，防止后续整篇重塑或扩写覆盖本节'
                      }
                      onClick={() => onToggleLockSection(lockTargetId)}
                    >
                      {isLocked ? '已锁定章节' : '锁定当前章节'}
                    </button>
                  );
                })()}
                <button
                  type="button"
                  className={styles.iconBtn}
                  title="对未锁定章节执行深度学术扩写与文献核验"
                  onClick={onDeepExpandReport}
                >
                  ✨ 深度扩写
                </button>
              </>
            )}
            {activeTab.kind === 'references' && !isSecondary && (
              <>
                <button
                  type="button"
                  className={styles.iconBtn}
                  onClick={() => setRefSubMode('bib')}
                  style={{ fontWeight: refSubMode === 'bib' ? 600 : 400 }}
                >
                  参考文献库
                </button>
                <button
                  type="button"
                  className={styles.iconBtn}
                  onClick={() => setRefSubMode('diagnose')}
                  style={{ fontWeight: refSubMode === 'diagnose' ? 600 : 400 }}
                >
                  选题与文献诊断
                </button>
              </>
            )}
          </div>
        </div>

        <div className={styles.paneContent}>{renderTabBody(activeTab, group.id)}</div>
      </div>
    );
  };

  return (
    <div className={styles.editorArea}>
      {renderGroup(tabsState.primary)}
      {tabsState.splitOpen && renderGroup(tabsState.secondary)}
    </div>
  );
}
