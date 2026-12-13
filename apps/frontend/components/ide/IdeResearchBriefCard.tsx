'use client';

import { useState } from 'react';
import { Icon } from '@/components/agent/icons';
import {
  AWARD_CORPUS_ARCHETYPES,
  matchAwardArchetype,
  type AwardArchetypeId,
} from '@/lib/ide/award-corpus-skeletons';
import styles from './IdeWorkbench.module.css';

export type IdeBriefContractDecision = {
  rawPrompt: string;
  customTitle: string;
  archetypeId: AwardArchetypeId;
  mode: 'fast-rich' | 'deep-llm';
};

export type IdeResearchBriefCardProps = {
  rawPrompt: string;
  defaultTitle: string;
  defaultArchetypeId?: string;
  defaultMode?: 'fast-rich' | 'deep-llm';
  status: 'pending' | 'confirmed' | 'qa-only';
  disabled?: boolean;
  onConfirm: (decision: IdeBriefContractDecision) => void;
  onQuestionOnly: () => void;
};

function composeDualTitle(baseTopic: string, subtitleScope: string): string {
  const cleanMain = baseTopic.split('——')[0].trim() || '实证市场调查研究';
  const mainWithSuffix = /(?:调查|研究|分析|评估|诊断)$/u.test(cleanMain)
    ? cleanMain
    : `${cleanMain}调查研究`;
  return `${mainWithSuffix} ——${subtitleScope}`;
}

export default function IdeResearchBriefCard({
  rawPrompt,
  defaultTitle,
  defaultArchetypeId,
  defaultMode = 'fast-rich',
  status,
  disabled = false,
  onConfirm,
  onQuestionOnly,
}: IdeResearchBriefCardProps) {
  const initialArch = matchAwardArchetype(defaultArchetypeId || `${rawPrompt} ${defaultTitle}`);
  const [archetypeId, setArchetypeId] = useState<AwardArchetypeId>(initialArch.id);
  const [customTitle, setCustomTitle] = useState<string>(() =>
    defaultTitle.includes('——')
      ? defaultTitle
      : composeDualTitle(defaultTitle, initialArch.subtitleScope),
  );
  const [titleEditedManually, setTitleEditedManually] = useState(false);
  const [mode, setMode] = useState<'fast-rich' | 'deep-llm'>(defaultMode);

  const activeArch =
    AWARD_CORPUS_ARCHETYPES.find(a => a.id === archetypeId) ?? AWARD_CORPUS_ARCHETYPES[0];
  const locked = disabled || status !== 'pending';

  const handleSelectArchetype = (nextId: AwardArchetypeId) => {
    setArchetypeId(nextId);
    const nextArch = AWARD_CORPUS_ARCHETYPES.find(a => a.id === nextId);
    if (nextArch && !titleEditedManually) {
      const mainStem = customTitle.split('——')[0].trim() || defaultTitle;
      setCustomTitle(composeDualTitle(mainStem, nextArch.subtitleScope));
    }
  };

  return (
    <section
      className={styles.briefContractCard}
      data-testid="ide-brief-contract-card"
      aria-label="研究定调契约卡"
    >
      <div className={styles.briefContractHead}>
        <span className={styles.briefContractBadge}>
          <Icon name="causal-scale" size={13} variant="duotone" />
          <span>研究定调契约卡 · 3 秒确认即可成稿</span>
        </span>
        <span className={styles.briefContractState}>
          {status === 'confirmed'
            ? '已确认成稿'
            : status === 'qa-only'
              ? '已转为问答'
              : '待确认'}
        </span>
      </div>

      <div className={styles.briefFieldGroup}>
        <label className={styles.briefFieldLabel} htmlFor={`brief-title-${rawPrompt.length}`}>
          双段式课题主副标题
        </label>
        <input
          id={`brief-title-${rawPrompt.length}`}
          type="text"
          aria-label="研究课题主副标题"
          className={styles.briefTitleInput}
          value={customTitle}
          disabled={locked}
          onChange={e => {
            setCustomTitle(e.target.value);
            setTitleEditedManually(true);
          }}
        />
      </div>

      <div className={styles.briefFieldGroup}>
        <span className={styles.briefFieldLabel}>国赛六大论证母型（已按领域自动匹配）</span>
        <div className={styles.briefArchetypePills} role="group" aria-label="选择国赛论证母型">
          {AWARD_CORPUS_ARCHETYPES.map(arch => {
            const active = arch.id === archetypeId;
            return (
              <button
                key={arch.id}
                type="button"
                aria-pressed={active}
                disabled={locked}
                className={`${styles.briefPillBtn} ${active ? styles.briefPillBtnActive : ''}`}
                title={`${arch.applicableDomains}：${arch.chapterLadder.join(' → ')}`}
                onClick={() => handleSelectArchetype(arch.id)}
              >
                {arch.name.replace(/母型$/u, '')}
              </button>
            );
          })}
        </div>
        <p className={styles.briefLadderHint}>
          章节阶梯：{activeArch.chapterLadder.join(' → ')}
        </p>
      </div>

      <div className={styles.briefFieldGroup}>
        <span className={styles.briefFieldLabel}>成稿执行深度</span>
        <div className={styles.briefModeRow} role="group" aria-label="成稿执行深度">
          <button
            type="button"
            aria-pressed={mode === 'fast-rich'}
            disabled={locked}
            className={`${styles.briefModeBtn} ${mode === 'fast-rich' ? styles.briefModeBtnActive : ''}`}
            onClick={() => setMode('fast-rich')}
          >
            极速满血成稿 · 43节+91图表
          </button>
          <button
            type="button"
            aria-pressed={mode === 'deep-llm'}
            disabled={locked}
            className={`${styles.briefModeBtn} ${mode === 'deep-llm' ? styles.briefModeBtnActive : ''}`}
            onClick={() => setMode('deep-llm')}
          >
            深度逐章扩写 · 含文献核验
          </button>
        </div>
      </div>

      <div className={styles.briefActionRow}>
        <button
          type="button"
          className={styles.btnPrimary}
          disabled={locked}
          onClick={() =>
            onConfirm({
              rawPrompt,
              customTitle: customTitle.trim() || defaultTitle,
              archetypeId,
              mode,
            })
          }
        >
          确认定调并生成全稿
        </button>
        <button
          type="button"
          className={styles.btnSecondary}
          disabled={locked}
          onClick={onQuestionOnly}
        >
          仅作对话问答
        </button>
      </div>
    </section>
  );
}
