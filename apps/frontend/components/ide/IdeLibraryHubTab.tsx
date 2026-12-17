'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState, type ReactNode } from 'react';
import { Icon, type EvixIconId } from '@/components/agent/icons';
import type { WorkbenchPanel } from '@/components/workbench/nav-context';
import { serializeEvixDragAsset } from '@/lib/agent/chat-attachments';
import type { EditorContent } from '@/lib/editor-model';
import { AWARD_CORPUS_ARCHETYPES } from '@/lib/ide/award-corpus-skeletons';
import {
  IDE_LIBRARY_PATHS,
  resolveLibrarySubTabFromPath,
  type IdeLibrarySubTabId,
} from '@/lib/ide/project-fs';
import styles from './IdeWorkbench.module.css';

const ResourceLibraryStudio = dynamic(
  () => import('@/components/agent/studios/ResourceLibraryStudio'),
  {
    ssr: false,
    loading: () => (
      <p role="status" className={styles.paneInnerPad}>
        正在载入科研图表、三线表与 2,845 县域图鉴库…
      </p>
    ),
  },
);

type LibraryTabSpec = {
  id: IdeLibrarySubTabId;
  label: string;
  tabTitle: string;
  badge: string;
  path: string;
  icon: EvixIconId;
};

const LIBRARY_SUB_TABS: readonly LibraryTabSpec[] = [
  {
    id: 'cases',
    label: '获奖优秀范文库 (205篇)',
    tabTitle: '历届获奖优秀范文库',
    badge: '205 篇',
    path: IDE_LIBRARY_PATHS.cases,
    icon: 'page-grid',
  },
  {
    id: 'resources',
    label: '图表·三线表·2845县域图鉴库',
    tabTitle: '图表·三线表·县域图鉴库',
    badge: '图鉴库',
    path: IDE_LIBRARY_PATHS.resources,
    icon: 'chart-studio',
  },
  {
    id: 'rules',
    label: '国赛评分红线库',
    tabTitle: '国赛评分细则与红线库',
    badge: '五维评分',
    path: IDE_LIBRARY_PATHS.rules,
    icon: 'compliance',
  },
  {
    id: 'canvas',
    label: '研究逻辑画布',
    tabTitle: '研究逻辑与变量画布',
    badge: '画布',
    path: IDE_LIBRARY_PATHS.canvas,
    icon: 'cooccurrence',
  },
  {
    id: 'silicon',
    label: '硅基预调研',
    tabTitle: '硅基预调研演练',
    badge: '预调研',
    path: IDE_LIBRARY_PATHS.silicon,
    icon: 'silicon',
  },
  {
    id: 'exam',
    label: '网考真题库',
    tabTitle: '网考真题演练题库',
    badge: '真题库',
    path: IDE_LIBRARY_PATHS.exam,
    icon: 'causal-scale',
  },
];

export type IdeLibraryHubTabProps = {
  tabPath: string;
  panels: Record<WorkbenchPanel, ReactNode>;
  report: EditorContent;
  onCommitReport: (next: EditorContent, message?: string) => void;
  onOpenSection: (sectionId: string) => void;
  onRunPrompt: (prompt: string) => void;
  onSwitchLibraryPath?: (nextPath: string, nextTitle: string, badge: string) => void;
};

export default function IdeLibraryHubTab({
  tabPath,
  panels,
  report,
  onCommitReport,
  onOpenSection,
  onRunPrompt,
  onSwitchLibraryPath,
}: IdeLibraryHubTabProps) {
  const pathSubTab = resolveLibrarySubTabFromPath(tabPath);
  const [overrideState, setOverrideState] = useState<{
    sourcePath: string;
    subTab: IdeLibrarySubTabId;
  } | null>(null);

  const activeSubTab: IdeLibrarySubTabId =
    overrideState && overrideState.sourcePath === tabPath ? overrideState.subTab : pathSubTab;

  const activeSpec =
    LIBRARY_SUB_TABS.find(item => item.id === activeSubTab) ?? LIBRARY_SUB_TABS[0];

  useEffect(() => {
    const onApplySkeleton = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        title?: string;
        archetypeLabel?: string;
        methods?: string[];
        outline?: string[];
      }>).detail;
      if (!detail?.title) return;
      const mList = (detail.methods ?? []).slice(0, 4).join('、') || '信效度、回归、IPA与聚类';
      onRunPrompt(
        `@全流程成稿 参考历届获奖报告《${detail.title}》的“${detail.archetypeLabel ?? '国奖高分母型'}”结构与统计方法链拓扑（${mList}；仅借鉴方法阶梯与章节逻辑，严格原创不复制原文），基于我当前上传的数据执行 48 阶自适应实证建模与国赛规范成稿`,
      );
    };
    window.addEventListener('evix:apply-case-skeleton', onApplySkeleton);
    return () => window.removeEventListener('evix:apply-case-skeleton', onApplySkeleton);
  }, [onRunPrompt]);

  const handleSelectSubTab = (spec: LibraryTabSpec) => {
    setOverrideState({ sourcePath: tabPath, subTab: spec.id });
    onSwitchLibraryPath?.(spec.path, spec.tabTitle, spec.badge);
  };

  return (
    <div className={styles.libraryHubWrap} data-testid="ide-library-hub">
      <div
        className={styles.libraryHubSubBar}
        role="tablist"
        aria-label="优秀案例与科研资料库分类"
      >
        {LIBRARY_SUB_TABS.map(spec => {
          const selected = spec.id === activeSubTab;
          return (
            <button
              key={spec.id}
              type="button"
              role="tab"
              aria-selected={selected}
              className={`${styles.librarySubTabBtn} ${selected ? styles.librarySubTabBtnActive : ''}`}
              onClick={() => handleSelectSubTab(spec)}
            >
              <Icon name={spec.icon} size={15} variant="duotone" />
              <span>{spec.label}</span>
            </button>
          );
        })}
      </div>

      <div
        className={styles.libraryHubBody}
        role="tabpanel"
        aria-label={activeSpec.label}
      >
        {activeSubTab === 'cases' && (
          <div className={styles.paneInnerPad}>
            <section
              className={styles.archetypeStripWrap}
              data-testid="ide-award-archetype-strip"
              aria-label="六大获奖范文论证母型"
            >
              <div className={styles.archetypeStripHead}>
                <h3 className={styles.archetypeStripTitle}>
                  <Icon name="page-grid" size={15} variant="duotone" />
                  <span>205 篇获奖范文提炼 · 六大高分论证母型（点击套用骨架或拖入对话）</span>
                </h3>
              </div>

              <div className={styles.archetypeGrid}>
                {AWARD_CORPUS_ARCHETYPES.map(arch => {
                  const ladderPreview = arch.chapterLadder.join(' → ');
                  return (
                    <article
                      key={arch.id}
                      className={styles.archetypeCard}
                      draggable
                      onDragStart={e => {
                        serializeEvixDragAsset(e.dataTransfer, {
                          name: `${arch.name}.md`,
                          category: 'document',
                          mime: 'text/markdown',
                          origin: '获奖优秀范文库',
                          artifactId: `award-archetype:${arch.id}`,
                          excerpt: `${arch.name}（${arch.applicableDomains}）：${ladderPreview}`,
                        });
                      }}
                      title={`适用领域：${arch.applicableDomains}（可拖入左侧对话输入框作为参考卡片）`}
                    >
                      <div>
                        <div className={styles.archetypeBadgeRow}>
                          <span className={styles.archetypeBadge}>
                            <Icon name="literature" size={12} variant="duotone" />
                            <span>{arch.badge}</span>
                          </span>
                          <span className={styles.archetypeDomains}>{arch.applicableDomains}</span>
                        </div>
                        <h4 className={styles.archetypeName}>{arch.name}</h4>
                        <p className={styles.archetypeLadder}>{ladderPreview}</p>
                      </div>

                      <button
                        type="button"
                        data-testid={`award-method-chain-${arch.id}`}
                        className={styles.archetypeApplyBtn}
                        aria-label={`借鉴${arch.name}方法链到当前工作区`}
                        onClick={() =>
                          onRunPrompt?.(
                            `@全流程成稿 参考“${arch.name}”方法链拓扑（${ladderPreview}；仅借鉴结构与统计链路，零原文复制），为当前工作区重塑章节过渡桥、48 阶高阶实证分析与四要素可量化施策矩阵`,
                          )
                        }
                      >
                        借鉴此方法链到当前工作区 ›
                      </button>
                    </article>
                  );
                })}
              </div>
            </section>

            {panels.cases}
          </div>
        )}
        {activeSubTab === 'resources' && (
          <div className={styles.paneInnerPad}>
            <ResourceLibraryStudio
              content={report}
              onUpdateReport={(next, msg) => onCommitReport(next, msg)}
              onJumpToSection={onOpenSection}
              onSendPrompt={onRunPrompt}
            />
          </div>
        )}
        {activeSubTab === 'rules' && (
          <div className={styles.paneInnerPad}>{panels.rules}</div>
        )}
        {activeSubTab === 'canvas' && (
          <div className={styles.libraryCanvasHost}>{panels.canvas}</div>
        )}
        {activeSubTab === 'silicon' && (
          <div className={styles.paneInnerPad}>{panels.silicon}</div>
        )}
        {activeSubTab === 'exam' && (
          <div className={styles.paneInnerPad}>{panels.exam}</div>
        )}
      </div>
    </div>
  );
}
