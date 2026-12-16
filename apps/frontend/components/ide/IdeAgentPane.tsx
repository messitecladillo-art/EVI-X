'use client';

import dynamic from 'next/dynamic';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
  type SetStateAction,
} from 'react';
import { Icon } from '@/components/agent/icons';
import {
  attachmentsFromFiles,
  extractDroppedChatAttachments,
  hasEvixOrFileDrag,
  type EvixChatAttachment,
} from '@/lib/agent/chat-attachments';
import type { ReportSection } from '@/lib/editor-model';
import type { IdeSpillDescriptor } from '@/lib/ide/browser-spill-store';
import type { IdeAgentStepTrace, IdeHarnessTelemetry } from '@/lib/ide/ide-agent-runner';
import { IDE_SKILLS, matchAtMentions, type AtMentionItem } from '@/lib/ide/ide-commands';
import {
  DEFAULT_PRISM_CONFIG,
  PRISM_EFFORT_LEVELS,
  answerBtwSideQuestion,
  enhanceResearchPromptLocally,
  loadSavedComposerDraft,
  saveComposerDraft,
  type BtwAnswer,
  type PrismDockTabId,
  type PrismEffortLevel,
  type PrismOpticalConfig,
} from '@/lib/ide/prism-appearance';
import type { VirtualFileKind, VirtualFileNode, WorkspaceChangeSet } from '@/lib/ide/project-fs';
import styles from './IdeWorkbench.module.css';

const ComposerAttachmentBar = dynamic(
  () => import('@/components/agent/ComposerAttachmentBar'),
  { ssr: false },
);
const IdeResearchBriefCard = dynamic(() => import('./IdeResearchBriefCard'), {
  ssr: false,
});
const IdePixelCompanions = dynamic(() => import('./IdePixelCompanions'), {
  ssr: false,
});
const IdeEffortOpticalSlider = dynamic(() => import('./IdeEffortOpticalSlider'), {
  ssr: false,
});

export type IdeBriefContractSpec = {
  rawPrompt: string;
  defaultTitle: string;
  defaultArchetypeId?: string;
  status: 'pending' | 'confirmed' | 'qa-only';
};

export type IdeChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachments?: EvixChatAttachment[];
  steps?: IdeAgentStepTrace[];
  elapsedMs?: number;
  harnessTelemetry?: IdeHarnessTelemetry;
  briefContract?: IdeBriefContractSpec;
  canDeepExpand?: boolean;
  changeSet?: WorkspaceChangeSet | null;
  changeSetStatus?: 'pending' | 'accepted' | 'discarded';
};

type Props = {
  projectTitle: string;
  messages: readonly IdeChatMessage[];
  running: boolean;
  liveStep: IdeAgentStepTrace | null;
  liveSteps?: readonly IdeAgentStepTrace[];
  runStartedAt?: number | null;
  nodes: readonly VirtualFileNode[];
  reportSections: readonly ReportSection[];
  composerRef: RefObject<HTMLTextAreaElement | null>;
  attachments: readonly EvixChatAttachment[];
  onAttachmentsChange: Dispatch<SetStateAction<EvixChatAttachment[]>>;
  activeTabTitle?: string | null;
  activeSectionTitle?: string | null;
  datasetName?: string | null;
  sampleRowsCount?: number;
  modelsCount?: number;
  chartsCount?: number;
  juryScore?: number;
  lockedSectionCount?: number;
  pendingChangeCount?: number;
  isSignedIn?: boolean;
  onSendMessage: (prompt: string, attachments: readonly EvixChatAttachment[]) => void;
  onStopRun: () => void;
  onNewThread: () => void;
  onOpenProjects: () => void;
  onOpenLibrary?: () => void;
  onReviewChangeSet: (messageId: string, focusPath?: string) => void;
  onAcceptAllChangeSet: (messageId: string) => void;
  onOpenSpillRef?: (ref: IdeSpillDescriptor) => void;
  onConfirmBriefContract?: (
    messageId: string,
    decision: {
      rawPrompt: string;
      customTitle: string;
      archetypeId: string;
      mode: 'fast-rich' | 'deep-llm';
    },
  ) => void;
  onFallbackBriefToQa?: (messageId: string, rawPrompt: string) => void;
  onDeepExpandUnlocks?: () => void;
  executionMode?: 'fast-rich' | 'deep-llm';
  onToggleExecutionMode?: (next: 'fast-rich' | 'deep-llm') => void;
  focusChatMode?: boolean;
  onToggleFocusChat?: () => void;
  estimatedPages?: number;
  prismConfig?: PrismOpticalConfig;
  onChangePrismConfig?: (next: PrismOpticalConfig) => void;
  onOpenPrismDock?: (tab?: PrismDockTabId) => void;
  draftSeed?: { id: number; text: string } | null;
};

const PIPELINE_STAGES = [
  { idx: '01', label: '选题' },
  { idx: '02', label: '问卷' },
  { idx: '03', label: '抽样' },
  { idx: '04', label: '检验' },
  { idx: '05', label: '成文' },
] as const;

const EXECUTION_STAGES = [
  { idx: '01', label: '载入' },
  { idx: '02', label: '质控' },
  { idx: '03', label: '建模' },
  { idx: '04', label: '成稿' },
  { idx: '05', label: '体检' },
] as const;

function fileKindDotColor(kind: VirtualFileKind): string {
  switch (kind) {
    case 'references':
      return '#7C3AED';
    case 'questionnaire':
    case 'sampling':
      return '#2563EB';
    case 'dataset':
      return '#059669';
    case 'models':
    case 'findings':
      return '#D97706';
    case 'report':
    case 'appendices':
      return '#0D6E68';
    case 'latex':
      return '#DC2626';
    case 'page-art':
      return '#E11D48';
    case 'slides':
    case 'defense':
      return '#B8862D';
    default:
      return '#64748B';
  }
}

function renderDiffStatBlocks(addedChars: number, removedChars: number) {
  const add = Math.max(0, addedChars);
  const del = Math.max(0, removedChars);
  const total = add + del;
  const blocks: Array<'add' | 'del' | 'neutral'> = [];
  if (total === 0) {
    for (let i = 0; i < 5; i += 1) blocks.push('neutral');
  } else {
    let addCount = Math.round((add / total) * 5);
    let delCount = Math.round((del / total) * 5);
    if (add > 0 && addCount === 0) addCount = 1;
    if (del > 0 && delCount === 0) delCount = 1;
    while (addCount + delCount > 5) {
      if (addCount >= delCount) addCount -= 1;
      else delCount -= 1;
    }
    for (let i = 0; i < addCount; i += 1) blocks.push('add');
    for (let i = 0; i < delCount; i += 1) blocks.push('del');
    while (blocks.length < 5) blocks.push('neutral');
  }
  return (
    <span className={styles.diffStatBlocks} aria-hidden="true">
      {blocks.map((kind, idx) => (
        <span
          key={idx}
          className={
            kind === 'add'
              ? styles.diffBlockAdd
              : kind === 'del'
                ? styles.diffBlockDel
                : styles.diffBlockNeutral
          }
        />
      ))}
    </span>
  );
}

function formatSeconds(ms?: number): string {
  if (!ms || ms < 100) return '0.1 秒';
  return `${(ms / 1000).toFixed(1)} 秒`;
}

export default function IdeAgentPane({
  projectTitle,
  messages,
  running,
  liveStep,
  liveSteps = [],
  runStartedAt = null,
  nodes,
  reportSections,
  composerRef,
  attachments,
  onAttachmentsChange,
  activeTabTitle = null,
  activeSectionTitle = null,
  datasetName = null,
  sampleRowsCount = 0,
  modelsCount = 0,
  chartsCount = 0,
  juryScore = 0,
  lockedSectionCount = 0,
  pendingChangeCount = 0,
  isSignedIn = false,
  onSendMessage,
  onStopRun,
  onNewThread,
  onOpenProjects,
  onOpenLibrary,
  onReviewChangeSet,
  onAcceptAllChangeSet,
  onOpenSpillRef,
  onConfirmBriefContract,
  onFallbackBriefToQa,
  onDeepExpandUnlocks,
  executionMode = 'fast-rich',
  onToggleExecutionMode,
  focusChatMode = false,
  onToggleFocusChat,
  estimatedPages = 0,
  prismConfig = DEFAULT_PRISM_CONFIG,
  onChangePrismConfig,
  onOpenPrismDock,
  draftSeed = null,
}: Props) {
  const [draft, setDraft] = useState('');
  const [dropActive, setDropActive] = useState(false);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [expandedChangeSets, setExpandedChangeSets] = useState<Record<string, boolean>>({});
  const [liveNowMs, setLiveNowMs] = useState(0);
  const [typingTick, setTypingTick] = useState(0);
  const [btwCard, setBtwCard] = useState<BtwAnswer | null>(null);
  const [activeTurnIdx, setActiveTurnIdx] = useState(-1);
  const [enhancedFlash, setEnhancedFlash] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamEndRef = useRef<HTMLDivElement>(null);
  const turnRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastDraftSeedIdRef = useRef<number | null>(null);
  const draftHydratedRef = useRef(false);

  // Hydrate persisted composer draft once on mount (Draft Guard)
  useEffect(() => {
    if (draftHydratedRef.current) return;
    draftHydratedRef.current = true;
    if (prismConfig.draftGuardEnabled) {
      const saved = loadSavedComposerDraft();
      if (saved) setDraft(saved);
    }
  }, [prismConfig.draftGuardEnabled]);

  useEffect(() => {
    if (!prismConfig.draftGuardEnabled) return;
    const timer = window.setTimeout(() => saveComposerDraft(draft), 260);
    return () => window.clearTimeout(timer);
  }, [draft, prismConfig.draftGuardEnabled]);

  const userTurns = useMemo(
    () => messages.filter(m => m.role === 'user'),
    [messages],
  );

  const jumpToTurn = (index: number) => {
    const target = userTurns[index];
    if (!target) return;
    setActiveTurnIdx(index);
    turnRefs.current[target.id]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  // Global Alt+ArrowUp / Alt+ArrowDown turn navigation
  useEffect(() => {
    if (!prismConfig.outlineRailEnabled || userTurns.length < 2) return;
    const onAltJump = (e: globalThis.KeyboardEvent) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      const base = activeTurnIdx < 0 ? userTurns.length - 1 : activeTurnIdx;
      const next =
        e.key === 'ArrowUp'
          ? Math.max(0, base - 1)
          : Math.min(userTurns.length - 1, base + 1);
      jumpToTurn(next);
    };
    window.addEventListener('keydown', onAltJump);
    return () => window.removeEventListener('keydown', onAltJump);
  }, [prismConfig.outlineRailEnabled, userTurns, activeTurnIdx]);

  useEffect(() => {
    if (!running || !runStartedAt) {
      setLiveNowMs(0);
      return;
    }
    setLiveNowMs(Math.max(100, Date.now() - runStartedAt));
    const timer = window.setInterval(() => {
      setLiveNowMs(Math.max(100, Date.now() - runStartedAt));
    }, 100);
    return () => window.clearInterval(timer);
  }, [running, runStartedAt]);

  const activeStageNumber = running
    ? Math.max(1, Math.min(5, liveStep?.stepIndex ?? 1))
    : modelsCount > 0
      ? 5
      : sampleRowsCount > 0
        ? 3
        : 1;

  const liveProgressPct = running
    ? Math.min(
        96,
        Math.max(
          14,
          Math.round(
            (((liveStep?.stepIndex ?? 1) - (liveStep?.status === 'done' ? 0 : 0.4)) /
              Math.max(1, liveStep?.totalSteps ?? 5)) *
              100,
          ),
        ),
      )
    : 0;

  useEffect(() => {
    if (draftSeed && draftSeed.id !== lastDraftSeedIdRef.current) {
      lastDraftSeedIdRef.current = draftSeed.id;
      setDraft(draftSeed.text);
      setMentionDismissed(false);
      composerRef.current?.focus();
    }
  }, [draftSeed, composerRef]);

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, liveStep?.stepIndex, liveSteps.length, running]);

  // Detect active @ or / trigger at the end of draft
  const triggerState = useMemo(() => {
    const atMatch = /(?:^|\s)(@[^\s]*)$/u.exec(draft);
    if (atMatch) {
      return { mode: 'at' as const, token: atMatch[1], query: atMatch[1].slice(1) };
    }
    const slashMatch = /(?:^|\s)(\/[^\s]*)$/u.exec(draft);
    if (slashMatch) {
      return { mode: 'slash' as const, token: slashMatch[1], query: slashMatch[1].slice(1) };
    }
    return null;
  }, [draft]);

  const mentionItems = useMemo<AtMentionItem[]>(() => {
    if (!triggerState || mentionDismissed) return [];
    if (triggerState.mode === 'slash') {
      const q = triggerState.query.toLowerCase();
      return IDE_SKILLS.filter(
        s => !q || s.label.toLowerCase().includes(q) || s.description.toLowerCase().includes(q),
      ).map(s => ({
        kind: 'skill',
        id: `slash:${s.id}`,
        label: s.mention,
        detail: s.description,
        insertText: `${s.mention} `,
      }));
    }
    return matchAtMentions(triggerState.query, nodes, reportSections);
  }, [triggerState, mentionDismissed, nodes, reportSections]);

  const activeMentionIdx = mentionItems.length ? Math.min(mentionIdx, mentionItems.length - 1) : 0;

  const insertMention = (item: AtMentionItem) => {
    if (!triggerState) return;
    const cut = draft.lastIndexOf(triggerState.token);
    if (cut < 0) return;
    const next = `${draft.slice(0, cut)}${item.insertText}`;
    setDraft(next);
    setMentionIdx(0);
    setMentionDismissed(false);
    composerRef.current?.focus();
  };

  const handleSubmit = () => {
    const trimmed = draft.trim();
    if ((!trimmed && attachments.length === 0) || running) return;
    // Ephemeral /btw side-question — answers in floating popover without polluting thread
    if (/^\/btw(?:\s|$)/iu.test(trimmed)) {
      setBtwCard(
        answerBtwSideQuestion(trimmed, {
          modelsCount,
          estimatedPages,
          juryScore,
          sampleRows: sampleRowsCount,
        }),
      );
      setDraft('');
      setMentionDismissed(false);
      return;
    }
    onSendMessage(trimmed, attachments);
    setDraft('');
    saveComposerDraft('');
    onAttachmentsChange([]);
    setMentionDismissed(false);
  };

  const handleEnhanceDraft = () => {
    const next = enhanceResearchPromptLocally(draft, Boolean(datasetName));
    if (!next) return;
    setDraft(next);
    setEnhancedFlash(true);
    window.setTimeout(() => setEnhancedFlash(false), 900);
    composerRef.current?.focus();
  };

  const handleEffortLevelChange = (nextLevel: PrismEffortLevel) => {
    onChangePrismConfig?.({ ...prismConfig, effortLevel: nextLevel });
    const spec = PRISM_EFFORT_LEVELS.find(item => item.id === nextLevel);
    if (spec && onToggleExecutionMode) {
      onToggleExecutionMode(spec.executionMode);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionItems.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMentionIdx(i => (i + 1) % mentionItems.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMentionIdx(i => (i - 1 + mentionItems.length) % mentionItems.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        insertMention(mentionItems[activeMentionIdx]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMentionDismissed(true);
        return;
      }
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      handleSubmit();
    }
  };

  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    if (!hasEvixOrFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    setDropActive(false);
    const extracted = await extractDroppedChatAttachments(event.dataTransfer);
    if (extracted.length) {
      onAttachmentsChange(prev => [...prev, ...extracted].slice(0, 12));
      composerRef.current?.focus();
    }
  };

  const handleLocalFilePick = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const added = await attachmentsFromFiles(files, '本地文件');
    if (added.length) {
      onAttachmentsChange(prev => [...prev, ...added].slice(0, 12));
      composerRef.current?.focus();
    }
  };

  return (
    <>
      <header className={styles.dockHeader}>
        <button
          type="button"
          className={styles.dockTitleBtn}
          onClick={onOpenProjects}
          title={`当前项目：${projectTitle}`}
        >
          <span
            className={`${styles.dockLiveLed} ${running ? styles.dockLiveLedActive : pendingChangeCount > 0 ? styles.dockLiveLedGold : ''}`}
            aria-hidden="true"
          />
          <span className={styles.dockTitleText}>{projectTitle}</span>
        </button>

        <div className={styles.dockActions}>
          {onToggleFocusChat && (
            <div className={styles.focusModeSwitch} role="group" aria-label="工作台与专注对话模式切换">
              <button
                type="button"
                data-testid="ide-mode-studio"
                aria-pressed={!focusChatMode}
                className={!focusChatMode ? styles.focusModeBtnActive : styles.focusModeBtn}
                onClick={() => {
                  if (focusChatMode) onToggleFocusChat();
                }}
              >
                工作台
              </button>
              <button
                type="button"
                data-testid="ide-focus-chat-toggle"
                aria-pressed={focusChatMode}
                className={focusChatMode ? styles.focusModeBtnActive : styles.focusModeBtn}
                onClick={() => {
                  if (!focusChatMode) onToggleFocusChat();
                }}
              >
                专注对话
              </button>
            </div>
          )}
          <span className={styles.dockTelemetryChip} aria-live="polite">
            {running
              ? `${formatSeconds(liveNowMs || liveStep?.elapsedMs)}`
              : pendingChangeCount > 0
                ? `待审 ${pendingChangeCount}`
                : modelsCount > 0
                  ? `${modelsCount}阶·${juryScore}分`
                  : '31阶'}
          </span>
          <button
            type="button"
            className={styles.iconBtn}
            title="新建研究对话"
            onClick={onNewThread}
          >
            ＋ 新对话
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            title="导入 .csv 问卷数据、研究图片或 .json 工程备份"
            onClick={() => fileInputRef.current?.click()}
          >
            导入
          </button>
          <input
            ref={fileInputRef}
            type="file"
            aria-label="选择要附带到对话的本地文件"
            accept=".csv,.tsv,.json,.txt,.md,.png,.jpg,.jpeg,.webp,.svg,.docx,.pdf"
            multiple
            hidden
            onChange={e => {
              void handleLocalFilePick(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      </header>

      <div
        className={styles.agentStream}
        aria-label="研究助手对话记录"
        onDragOver={e => {
          if (hasEvixOrFileDrag(e.dataTransfer)) {
            e.preventDefault();
            setDropActive(true);
          }
        }}
        onDragLeave={e => {
          const related = e.relatedTarget as Node | null;
          if (!related || !e.currentTarget.contains(related)) {
            setDropActive(false);
          }
        }}
        onDrop={e => {
          void handleDrop(e);
        }}
      >
        {messages.length === 0 ? (
          <div className={styles.agentWelcome}>
            <div className={styles.miniPipelineRail} role="list" aria-label="实证调研五阶段流程">
              {PIPELINE_STAGES.map((stage, sIdx) => {
                const stepNo = sIdx + 1;
                const isDone = stepNo < activeStageNumber;
                const isCurrent = stepNo === activeStageNumber;
                return (
                  <div
                    key={stage.idx}
                    className={`${styles.miniPipelineStep} ${isCurrent ? styles.miniPipelineStepActive : ''} ${isDone ? styles.miniPipelineStepDone : ''}`}
                    role="listitem"
                  >
                    <span className={styles.miniPipelineIdx}>{stage.idx}</span>
                    <span className={styles.miniPipelineLabel}>{stage.label}</span>
                  </div>
                );
              })}
            </div>
            <div className={styles.agentWelcomeHead}>
              <h2 className={styles.agentWelcomeTitle}>实证调研助手就绪</h2>
              <span className={styles.agentEngineBadge}>
                <span className={styles.agentEnginePulse} aria-hidden="true" />
                <span>31 阶实证引擎在线</span>
              </span>
            </div>
            <p className={styles.agentWelcomeDesc}>
              拖入原始调查数据 (.csv)、配图素材或资料库卡片，输入 @ 调用核心研究能力。全部改动先进入差异审阅卡片，经你确认后才写入项目。
            </p>
            {onOpenLibrary && (
              <button
                type="button"
                className={styles.libraryHeroBtn}
                onClick={onOpenLibrary}
              >
                <Icon name="page-grid" size={16} variant="duotone" />
                <span>浏览 205 篇获奖范文与图表资料库 ›</span>
              </button>
            )}
            <div className={styles.starterList}>
              <button
                type="button"
                className={`${styles.starterBtn} ${styles.starterToneTeal}`}
                onClick={() => {
                  setDraft('@全流程成稿 请对当前数据执行四阶清洗、统计建模并生成报告候选变更');
                  composerRef.current?.focus();
                }}
              >
                <span className={styles.starterContent}>
                  <span className={styles.starterTitle}>@全流程成稿 一键清洗、建模并起草</span>
                  <span className={styles.starterMeta}>四阶质控 · 31 阶计量 · 开放文本 NLP · 帕累托 · 双卷 CTeX</span>
                </span>
                <span className={styles.starterChevron} aria-hidden="true">›</span>
              </button>
              <button
                type="button"
                className={`${styles.starterBtn} ${styles.starterToneIndigo}`}
                onClick={() => {
                  setDraft('@问卷设计 请围绕我的研究主题构建构念量表与质量陷阱题');
                  composerRef.current?.focus();
                }}
              >
                <span className={styles.starterContent}>
                  <span className={styles.starterTitle}>@问卷设计 构建高信度调查问卷</span>
                  <span className={styles.starterMeta}>资格筛选 · 李克特量表 · 反向校验 · 注意力题</span>
                </span>
                <span className={styles.starterChevron} aria-hidden="true">›</span>
              </button>
              <button
                type="button"
                className={`${styles.starterBtn} ${styles.starterToneGold}`}
                onClick={() => {
                  setDraft('@国赛范文骨架 请匹配最适获奖论证母型重塑五步摘要、章节过渡桥与四要素对策');
                  composerRef.current?.focus();
                }}
              >
                <span className={styles.starterContent}>
                  <span className={styles.starterTitle}>@国赛范文骨架 套用 205 篇获奖论证母型</span>
                  <span className={styles.starterMeta}>六大高分母型 · 五步单页摘要 · 去模板味表文叙事</span>
                </span>
                <span className={styles.starterChevron} aria-hidden="true">›</span>
              </button>
              <button
                type="button"
                className={`${styles.starterBtn} ${styles.starterToneEmerald}`}
                onClick={() => {
                  setDraft('@国赛精修润色 请检查全报告统计符号、因果边界与学术表述');
                  composerRef.current?.focus();
                }}
              >
                <span className={styles.starterContent}>
                  <span className={styles.starterTitle}>@国赛精修润色 审查全文边界与表达</span>
                  <span className={styles.starterMeta}>横截面关联约束 · 统计格式 · 双卷规范</span>
                </span>
                <span className={styles.starterChevron} aria-hidden="true">›</span>
              </button>
            </div>
          </div>
        ) : (
          messages.map(msg => {
            if (msg.role === 'user') {
              return (
                <div
                  key={msg.id}
                  ref={el => {
                    turnRefs.current[msg.id] = el;
                  }}
                  className={styles.msgUser}
                >
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className={styles.msgChips}>
                      {msg.attachments.map(att => (
                        <span key={att.id} className={styles.chip}>
                          <span className={styles.chipLabel}>{att.name}</span>
                        </span>
                      ))}
                    </div>
                  )}
                  {msg.text && <span>{msg.text}</span>}
                </div>
              );
            }

            const cs = msg.changeSet;
            const csStatus = msg.changeSetStatus ?? 'pending';

            return (
              <div key={msg.id} className={styles.msgAssistant}>
                {msg.steps && msg.steps.length > 0 && (
                  <details className={styles.traceDisclosure}>
                    <summary className={styles.traceSummary}>
                      <span>
                        已完成 {msg.steps.length} 步 · 用时 {formatSeconds(msg.elapsedMs)} ›
                      </span>
                    </summary>
                    <ul className={styles.traceList}>
                      {msg.steps.map(step => (
                        <li key={step.stepIndex} className={styles.traceStepItem}>
                          <span>
                            {step.stepIndex}. {step.label}
                          </span>
                          <span>{step.detail}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}

                <p className={styles.msgBody}>{msg.text}</p>

                {msg.briefContract && (
                  <IdeResearchBriefCard
                    rawPrompt={msg.briefContract.rawPrompt}
                    defaultTitle={msg.briefContract.defaultTitle}
                    defaultArchetypeId={msg.briefContract.defaultArchetypeId}
                    defaultMode={executionMode}
                    status={msg.briefContract.status}
                    disabled={running}
                    onConfirm={decision => onConfirmBriefContract?.(msg.id, decision)}
                    onQuestionOnly={() =>
                      onFallbackBriefToQa?.(msg.id, msg.briefContract!.rawPrompt)
                    }
                  />
                )}

                {msg.harnessTelemetry && (
                  <div className={styles.harnessStrip} data-testid="ide-harness-strip">
                    <div className={styles.harnessBadges}>
                      <span className={styles.harnessBadge}>
                        单轮条件编排 {msg.harnessTelemetry.subCallCount} 项检验
                      </span>
                      <span className={styles.harnessBadge}>
                        签发 {msg.harnessTelemetry.snapshotIds.length} 项快照
                      </span>
                      <span className={styles.harnessBadge}>
                        {msg.harnessTelemetry.prefixCachePreserved ? '前缀缓存已锁定' : '常规上下文'}
                      </span>
                      <span className={styles.harnessBadge}>
                        {msg.harnessTelemetry.receiptAuditPassed ? '结果指纹已核验' : '待复核'}
                      </span>
                      {msg.harnessTelemetry.specialistLoraRoutes &&
                        msg.harnessTelemetry.specialistLoraRoutes.length > 0 && (
                          <span className={styles.harnessBadge}>
                            专项语料路由 {msg.harnessTelemetry.specialistLoraRoutes.length} 项
                          </span>
                        )}
                    </div>

                    {msg.harnessTelemetry.spillRefs.length > 0 && (
                      <div className={styles.harnessSpillList}>
                        {msg.harnessTelemetry.spillRefs.map(ref => (
                          <button
                            key={ref.uri}
                            type="button"
                            className={styles.spillRefBtn}
                            onClick={() => onOpenSpillRef?.(ref)}
                          >
                            <span>
                              查看归档详表 · {ref.title} ({ref.totalRows} 行) ›
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {cs && cs.totalChanged > 0 && (() => {
                  const isExpanded = Boolean(expandedChangeSets[msg.id]);
                  const hasHiddenFiles = cs.files.length > 5;
                  const visibleFiles = hasHiddenFiles && !isExpanded ? cs.files.slice(0, 5) : cs.files;
                  const hiddenCount = cs.files.length - visibleFiles.length;
                  return (
                    <div className={styles.changeSetCard} data-testid="ide-changeset-card">
                      <div className={styles.changeSetHead}>
                        <div className={styles.changeSetStats}>
                          <span>变更 {cs.totalChanged} 个文件</span>
                          <span className={styles.statAdd}>+{cs.totalAddedChars}</span>
                          <span className={styles.statDel}>-{cs.totalRemovedChars}</span>
                        </div>
                        <span className={styles.changeSetStatus}>
                          {csStatus === 'accepted'
                            ? '已采纳'
                            : csStatus === 'discarded'
                              ? '已放弃'
                              : '待审阅'}
                        </span>
                      </div>

                      <div className={styles.changeSetFiles}>
                        {visibleFiles.map(file => (
                          <button
                            key={file.path}
                            type="button"
                            className={styles.changeSetFileBtn}
                            onClick={() => onReviewChangeSet(msg.id, file.path)}
                          >
                            <span className={styles.changeSetFileLeft}>
                              <span
                                className={styles.fileKindDot}
                                style={{ backgroundColor: fileKindDotColor(file.kind) }}
                                aria-hidden="true"
                              />
                              <span className={styles.fileName}>{file.name}</span>
                            </span>
                            <span className={styles.changeSetFileRight}>
                              <span className={styles.statAdd}>+{file.addedChars}</span>
                              {file.removedChars > 0 && (
                                <span className={styles.statDel}>-{file.removedChars}</span>
                              )}
                              {renderDiffStatBlocks(file.addedChars, file.removedChars)}
                            </span>
                          </button>
                        ))}
                      </div>

                      {hasHiddenFiles && (
                        <button
                          type="button"
                          className={styles.changeSetExpandBtn}
                          onClick={() =>
                            setExpandedChangeSets(prev => ({ ...prev, [msg.id]: !isExpanded }))
                          }
                        >
                          {isExpanded ? '收起部分文件 ▴' : `展开其余 ${hiddenCount} 个文件 ▾`}
                        </button>
                      )}

                      <div className={styles.changeSetActions}>
                        <button
                          type="button"
                          className={styles.btnSecondary}
                          onClick={() => onReviewChangeSet(msg.id)}
                        >
                          审阅变更
                        </button>
                        <button
                          type="button"
                          className={styles.btnPrimary}
                          disabled={csStatus !== 'pending'}
                          onClick={() => onAcceptAllChangeSet(msg.id)}
                        >
                          {csStatus === 'accepted' ? '已写入项目' : '全部采纳'}
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {msg.canDeepExpand && onDeepExpandUnlocks && (
                  <button
                    type="button"
                    className={styles.deepExpandCtaBtn}
                    disabled={running}
                    onClick={onDeepExpandUnlocks}
                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                  >
                    <Icon name="spark-gold" size={14} variant="duotone" />
                    <span>深度扩写未锁定章节</span>
                  </button>
                )}
              </div>
            );
          })
        )}

        {running && (
          <section
            className={styles.liveTheaterCard}
            data-testid="ide-execution-theater"
            role="status"
            aria-live="polite"
            aria-label="研究引擎实时执行编排"
          >
            <div className={styles.liveTheaterHead}>
              <div className={styles.liveTheaterOrb} aria-hidden="true">
                <svg className={styles.liveOrbOuter} viewBox="0 0 36 36" width={34} height={34} fill="none">
                  <polygon
                    points="18,2.5 31.4,10.2 31.4,25.8 18,33.5 4.6,25.8 4.6,10.2"
                    stroke="var(--ide-accent)"
                    strokeWidth="1.4"
                    strokeDasharray="10 5"
                  />
                </svg>
                <svg className={styles.liveOrbInner} viewBox="0 0 36 36" width={34} height={34} fill="none">
                  <circle
                    cx="18"
                    cy="18"
                    r="9.5"
                    stroke="var(--ide-gold)"
                    strokeWidth="1.5"
                    strokeDasharray="18 14"
                    strokeLinecap="round"
                  />
                </svg>
                <span className={styles.liveOrbCore} />
              </div>

              <div className={styles.liveTheaterMeta}>
                <div className={styles.liveTheaterTitleRow}>
                  <strong className={styles.liveTheaterTitle}>
                    {liveStep?.label ?? '正在启动 26 阶实证调研引擎'}
                  </strong>
                  <span className={styles.liveTheaterTimer}>
                    {formatSeconds(liveNowMs || liveStep?.elapsedMs)}
                  </span>
                </div>
                <p className={styles.liveTheaterDetail}>
                  {liveStep?.detail ?? '解析工作区上下文、准备四阶质控与计量流水线…'}
                </p>
              </div>
            </div>

            <div className={styles.liveProgressTrack} aria-hidden="true">
              <div
                className={styles.liveProgressFill}
                style={{ width: `${liveProgressPct}%` }}
              />
            </div>

            <div className={styles.liveStagePills} aria-hidden="true">
              {EXECUTION_STAGES.map((stage, idx) => {
                const num = idx + 1;
                const current = Math.max(1, Math.min(5, liveStep?.stepIndex ?? 1));
                const done = num < current || (num === current && liveStep?.status === 'done');
                const active = num === current && liveStep?.status !== 'done';
                return (
                  <span
                    key={stage.idx}
                    className={`${styles.liveStagePill} ${done ? styles.liveStagePillDone : ''} ${active ? styles.liveStagePillActive : ''}`}
                  >
                    <span>{done ? '✓' : stage.idx}</span>
                    <span>{stage.label}</span>
                  </span>
                );
              })}
            </div>

            {liveSteps.length > 0 && (
              <ul className={styles.liveStepFeed}>
                {liveSteps.map(step => (
                  <li
                    key={`${step.stepIndex}-${step.status}`}
                    className={`${styles.liveStepItem} ${step.status === 'done' ? styles.liveStepDone : styles.liveStepRunning}`}
                  >
                    <span className={styles.liveStepBadge} aria-hidden="true">
                      {step.status === 'done' ? '✓' : '●'}
                    </span>
                    <span className={styles.liveStepBody}>
                      <span className={styles.liveStepLabel}>
                        {step.stepIndex}/{step.totalSteps} · {step.label}
                      </span>
                      <span className={styles.liveStepDetail}>{step.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        <div ref={streamEndRef} />

        {prismConfig.outlineRailEnabled && userTurns.length >= 2 && (
          <nav
            className={styles.convOutlineRail}
            data-testid="evix-conv-outline-rail"
            aria-label="对话轮次大纲导轨 (Alt+↑/↓)"
          >
            <div className={styles.convOutlineTicks}>
              {userTurns.map((turn, idx) => (
                <button
                  key={turn.id}
                  type="button"
                  className={idx === activeTurnIdx ? styles.convTickActive : styles.convTick}
                  title={`第 ${idx + 1} 轮：${turn.text.slice(0, 40)}`}
                  onClick={() => jumpToTurn(idx)}
                />
              ))}
            </div>
            <div className={styles.convOutlinePop}>
              <div className={styles.convOutlineHead}>
                <span>会话提问大纲 ({userTurns.length} 轮)</span>
                <kbd>Alt+↑/↓</kbd>
              </div>
              {userTurns.map((turn, idx) => (
                <button
                  key={turn.id}
                  type="button"
                  className={idx === activeTurnIdx ? styles.convOutlineItemActive : styles.convOutlineItem}
                  onClick={() => jumpToTurn(idx)}
                >
                  <span>{String(idx + 1).padStart(2, '0')}</span>
                  <em>{turn.text.slice(0, 36) || '附加数据研究'}</em>
                </button>
              ))}
            </div>
          </nav>
        )}
      </div>

      <div
        className={styles.composerWrap}
        onDragOver={e => {
          if (hasEvixOrFileDrag(e.dataTransfer)) {
            e.preventDefault();
            setDropActive(true);
          }
        }}
        onDragLeave={e => {
          const related = e.relatedTarget as Node | null;
          if (!related || !e.currentTarget.contains(related)) {
            setDropActive(false);
          }
        }}
        onDrop={e => {
          void handleDrop(e);
        }}
      >
        {mentionItems.length > 0 && (
          <div className={styles.mentionPopover} role="listbox" aria-label="快捷引用与能力列表">
            {mentionItems.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === activeMentionIdx}
                className={`${styles.mentionItem} ${idx === activeMentionIdx ? styles.mentionItemActive : ''}`}
                onMouseDown={e => {
                  e.preventDefault();
                  insertMention(item);
                }}
              >
                <span className={styles.mentionLabel}>{item.label}</span>
                <span className={styles.mentionDetail}>{item.detail}</span>
              </button>
            ))}
          </div>
        )}

        {btwCard && (
          <div className={styles.btwCard} data-testid="evix-btw-card" role="status" aria-live="polite">
            <div className={styles.btwHead}>
              <div className={styles.btwHeadLeft}>
                <span className={styles.btwTag}>/btw · {btwCard.tag}</span>
                <strong>{btwCard.title}</strong>
              </div>
              <button
                type="button"
                className={styles.btwClose}
                aria-label="关闭侧边瞬问卡片"
                onClick={() => setBtwCard(null)}
              >
                ×
              </button>
            </div>
            <p className={styles.btwBody}>{btwCard.answer}</p>
          </div>
        )}

        <div
          className={`${styles.composerBox} ${dropActive ? styles.composerDropActive : ''} ${running ? styles.composerRunning : ''} ${enhancedFlash ? styles.composerEnhancedFlash : ''}`}
        >
          <IdePixelCompanions
            enabled={prismConfig.companionsEnabled}
            roster={prismConfig.companionsRoster}
            stacked={prismConfig.companionsStacked}
            running={running}
            typingTick={typingTick}
            modelsCount={modelsCount}
            onToggleStack={() =>
              onChangePrismConfig?.({
                ...prismConfig,
                companionsStacked: !prismConfig.companionsStacked,
              })
            }
          />
          <div className={styles.composerTelemetryBar} data-testid="ide-composer-telemetry">
            <button
              type="button"
              className={styles.composerCtxPill}
              title="点击将当前文件或数据引用插入输入框"
              onClick={() => {
                const token = datasetName
                  ? `@${datasetName.replace(/\s+/g, '')} `
                  : activeTabTitle
                    ? `@${activeTabTitle} `
                    : '@全流程成稿 ';
                setDraft(prev => (prev.includes(token.trim()) ? prev : `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${token}`));
                composerRef.current?.focus();
              }}
            >
              <Icon
                name={datasetName ? 'dataset' : activeTabTitle ? 'editorial' : 'prism'}
                size={12}
                variant="duotone"
              />
              <span className={styles.composerCtxText}>
                {datasetName
                  ? `${datasetName} · n=${sampleRowsCount}`
                  : activeTabTitle
                    ? `${activeTabTitle}${activeSectionTitle ? ` · ${activeSectionTitle}` : ''}`
                    : '未载入数据 · 支持拖入 CSV / 零数据定调'}
              </span>
            </button>

            <div className={styles.composerVitalsGroup}>
              {modelsCount > 0 ? (
                <span className={styles.composerVitalTag} title={`已登记 ${modelsCount} 项计量模型与 ${chartsCount} 幅矢量图`}>
                  <span>{modelsCount} 模型</span>
                  <span aria-hidden="true">·</span>
                  <span>{chartsCount} 图</span>
                  {lockedSectionCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>锁 {lockedSectionCount} 节</span>
                    </>
                  )}
                </span>
              ) : (
                <span
                  className={`${styles.composerEngineStatus} ${executionMode === 'deep-llm' ? styles.composerEngineDeep : ''}`}
                >
                  <span className={styles.composerEngineDot} aria-hidden="true" />
                  <span>
                    {prismConfig.effortLevel === 'champion'
                      ? isSignedIn
                        ? '国赛满血 · 40 阶计量 + 云端深写'
                        : '国赛满血 · 40 阶出版级出图'
                      : prismConfig.effortLevel === 'deep'
                        ? isSignedIn
                          ? '深度模式 · 重型计量 + 云端深写'
                          : '深度模式 · 37 阶出版级出图'
                        : prismConfig.effortLevel === 'balanced'
                          ? '均衡模式 · Python 稳健复核'
                          : '极速模式 · 本地 31 阶直出'}
                  </span>
                </span>
              )}
            </div>
          </div>

          {(attachments.length > 0 || dropActive) && (
            <div className={styles.composerAttachments}>
              <ComposerAttachmentBar
                attachments={attachments}
                dragging={dropActive}
                setAttachments={onAttachmentsChange}
                onPickFiles={() => fileInputRef.current?.click()}
              />
            </div>
          )}

          <textarea
            ref={composerRef}
            className={styles.composerInput}
            aria-label="向研究助手输入研究指令"
            placeholder="输入研究课题或 @ 调用能力，拖入 .csv 问卷、配图或资料库卡片即刻启动…"
            value={draft}
            onChange={e => {
              setDraft(e.target.value);
              setTypingTick(t => t + 1);
              setMentionDismissed(false);
              setMentionIdx(0);
            }}
            onKeyDown={handleKeyDown}
          />

          <div className={styles.composerFooter}>
            <div className={styles.composerHints}>
              <button
                type="button"
                className={styles.composerActionPill}
                title="插入 @ 快捷能力或文件引用"
                onClick={() => {
                  setDraft(prev => (prev.endsWith(' ') || !prev ? `${prev}@` : `${prev} @`));
                  setMentionDismissed(false);
                  composerRef.current?.focus();
                }}
              >
                <Icon name="spark-gold" size={12} variant="duotone" />
                <span>引用</span>
              </button>
              <button
                type="button"
                className={styles.composerActionPill}
                title="附加本地 CSV、图片或 JSON 文件"
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon name="folder-sync" size={12} variant="duotone" />
                <span>文件</span>
              </button>
              {prismConfig.promptEnhancerEnabled && (
                <button
                  type="button"
                  data-testid="evix-prompt-enhancer-btn"
                  className={styles.composerActionPill}
                  disabled={!draft.trim()}
                  title="一键将当前草稿扩写为国赛级结构化实证指令（本地零费用）"
                  onClick={handleEnhanceDraft}
                >
                  <Icon name="prism" size={12} variant="duotone" />
                  <span>增强</span>
                </button>
              )}
            </div>

            <div className={styles.composerRightActions}>
              {onChangePrismConfig ? (
                <IdeEffortOpticalSlider
                  level={prismConfig.effortLevel}
                  onChange={handleEffortLevelChange}
                  onOpenPeriodic={onOpenPrismDock ? () => onOpenPrismDock('periodic') : undefined}
                />
              ) : (
                onToggleExecutionMode && (
                  <div className={styles.modeTogglePill} role="group" aria-label="成稿执行模式">
                    <button
                      type="button"
                      aria-pressed={executionMode === 'fast-rich'}
                      className={`${styles.modeToggleBtn} ${executionMode === 'fast-rich' ? styles.modeToggleBtnActive : ''}`}
                      title="极速满血模式：约 1 秒直出 31 阶实证统计、全套矢量图表与规范底稿（0 积分）"
                      onClick={() => onToggleExecutionMode('fast-rich')}
                    >
                      <Icon name="modeling" size={12} variant="duotone" />
                      <span>极速</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={executionMode === 'deep-llm'}
                      className={`${styles.modeToggleBtn} ${executionMode === 'deep-llm' ? styles.modeToggleBtnDeepActive : ''}`}
                      title="深度学术模式：先算 31 阶统计锁定数字，再并发执行 8 章节学术深扩与双语文献核验"
                      onClick={() => onToggleExecutionMode('deep-llm')}
                    >
                      <Icon name="prism" size={12} variant="duotone" />
                      <span>深度</span>
                    </button>
                  </div>
                )
              )}

              {running ? (
                <button type="button" className={styles.btnStopLive} onClick={onStopRun}>
                  <span className={styles.stopSquare} aria-hidden="true" />
                  <span>停止</span>
                </button>
              ) : (
                <button
                  type="button"
                  className={styles.btnSendLive}
                  disabled={!draft.trim() && attachments.length === 0}
                  onClick={handleSubmit}
                >
                  <span>发送</span>
                  <Icon name="arrow-up-right" size={13} variant="outline" />
                </button>
              )}
            </div>
          </div>

          <div className={styles.composerCapabilityStrip}>
            <span className={styles.composerCapDesc}>
              {running
                ? `正在运行：${liveStep?.label ?? '初始化研究编排'} (${formatSeconds(liveNowMs || liveStep?.elapsedMs)})`
                : prismConfig.effortLevel === 'champion'
                  ? '国赛满血：31 阶本地 + Python 9 阶重型出图 · 支持 /btw 瞬问'
                  : prismConfig.effortLevel === 'deep'
                    ? '深度：31 阶 + Python 6 阶重型出图 · 支持 /btw 瞬问'
                    : prismConfig.effortLevel === 'balanced'
                      ? '均衡：31 阶 + Python 核心稳健复核 · 支持 /btw 瞬问'
                      : '极速：31 阶计量 · 0 积分 · 支持 /btw 瞬问'}
            </span>
            <span className={styles.composerRingTelemetry} title={`实证模型锁定率 ${Math.min(100, Math.round((modelsCount / 31) * 100))}%`}>
              <svg viewBox="0 0 18 18" width={14} height={14} aria-hidden="true">
                <circle cx="9" cy="9" r="6.5" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.2" />
                <circle
                  cx="9"
                  cy="9"
                  r="6.5"
                  fill="none"
                  stroke="var(--ide-accent)"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeDasharray="40.84"
                  strokeDashoffset={40.84 - (40.84 * Math.min(31, modelsCount)) / 31}
                  transform="rotate(-90 9 9)"
                />
              </svg>
              <span>{Math.min(100, Math.round((modelsCount / 31) * 100))}%</span>
              <span className={styles.composerShortcutHint}>Enter ↵</span>
            </span>
          </div>
        </div>
      </div>
    </>
  );
}
