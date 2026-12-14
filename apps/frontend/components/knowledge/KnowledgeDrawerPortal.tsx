'use client';

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useHostedSession } from '@/components/hosted/HostedSession';
import { NAV_ITEMS, NavIcon, navHref, useThemePreference } from '@/components/workbench/shell-kit';
import type { KnowledgeContext, KnowledgeEntry, KnowledgeSearchHit } from '@/lib/knowledge/types';
import type useKnowledgeAccount from './useKnowledgeAccount';
import type { KnowledgeBundle } from './knowledge-bundle';
import styles from './Knowledge.module.css';

const KnowledgeEntryView = lazy(() => import('./KnowledgeEntryView'));
const KnowledgeGuideView = lazy(() => import('./KnowledgeGuideView'));
const KnowledgeLookupPanel = lazy(() => import('./KnowledgeLookupPanel'));
const KnowledgeProjectReferences = lazy(() => import('./KnowledgeProjectReferences'));
const KnowledgeRecognition = lazy(() => import('./KnowledgeRecognition'));

export type KnowledgeGuideSelection = { kind: 'method' | 'material'; id: string };

export type KnowledgeDrawerPortalProps = {
  pathname: string;
  visible: boolean;
  shown: boolean;
  obscured: boolean;
  commandOpen: boolean;
  focusSearchToken: number;
  ready: boolean;
  bundle: KnowledgeBundle | null;
  entries: KnowledgeEntry[];
  domains: Readonly<Record<string, string>>;
  context: KnowledgeContext;
  favorites: string[];
  selectedId: string;
  guide: KnowledgeGuideSelection | null;
  account: ReturnType<typeof useKnowledgeAccount>;
  loadBundle: () => Promise<KnowledgeBundle>;
  search: (query: string) => Promise<KnowledgeSearchHit[]>;
  recognize: (text: string) => Promise<KnowledgeSearchHit[]>;
  toggleFavorite: (entryId: string) => void;
  onSelectEntry: (id: string) => void;
  onClearSelectedEntry: () => void;
  onClearGuide: () => void;
  onCloseDrawer: () => void;
  onCloseCommand: () => void;
  onRestoreCommandFocus: () => void;
  onPickEntryFromCommand: (entryId: string) => void;
  onPickGuideFromCommand: (kind: 'method' | 'material', id: string) => void;
  onCaptureExternalFocus: (active: HTMLElement, rootClassName: string) => void;
  afterComposition: (action: () => void) => void;
  isComposing: () => boolean;
};

const EMPTY_ENTRIES: KnowledgeEntry[] = [];

export default function KnowledgeDrawerPortal({
  pathname,
  visible,
  shown,
  obscured,
  commandOpen,
  focusSearchToken,
  ready,
  bundle,
  entries,
  domains,
  context,
  favorites,
  selectedId,
  guide,
  account,
  loadBundle,
  search,
  recognize,
  toggleFavorite,
  onSelectEntry,
  onClearSelectedEntry,
  onClearGuide,
  onCloseDrawer,
  onCloseCommand,
  onRestoreCommandFocus,
  onPickEntryFromCommand,
  onPickGuideFromCommand,
  onCaptureExternalFocus,
  afterComposition,
  isComposing,
}: KnowledgeDrawerPortalProps) {
  const auth = useHostedSession();
  const theme = useThemePreference(pathname === '/agent' ? 'light' : undefined);
  const { updatePrefs } = account;

  const [mode, setMode] = useState<'float' | 'pinned' | 'reading'>(() => account.state.preferences.mode ?? 'float');
  const [query, setQuery] = useState(() => account.state.preferences.query ?? '');
  const [hits, setHits] = useState<KnowledgeSearchHit[]>([]);
  const [notice, setNotice] = useState('');
  const [searching, setSearching] = useState(false);
  const [recognitionOpen, setRecognitionOpen] = useState(false);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(() => {
    const prefs = account.state.preferences;
    if (typeof window !== 'undefined' && prefs.x !== undefined && prefs.y !== undefined) {
      return {
        x: Math.max(12, prefs.x * Math.max(1, window.innerWidth - 400)),
        y: Math.max(12, prefs.y * Math.max(1, window.innerHeight - 560)),
      };
    }
    return null;
  });
  const [commandQuery, setCommandQuery] = useState('');
  const [commandHits, setCommandHits] = useState<KnowledgeSearchHit[]>([]);
  const [commandIndex, setCommandIndex] = useState(0);
  const [commandScope, setCommandScope] = useState<'all' | 'function' | 'entry' | 'guide'>('all');
  const [entryTabs, setEntryTabs] = useState<Record<string, string>>({});

  const searchInput = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const commandInput = useRef<HTMLInputElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const restoredPreferences = useRef(account.status !== 'loading');
  const changedPreferences = useRef(false);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const searchSequence = useRef(0);
  const commandSequence = useRef(0);

  const selected = useMemo(() => entries.find(entry => entry.id === selectedId), [entries, selectedId]);
  const recommendations = useMemo(
    () => (bundle ? bundle.recommendKnowledge(bundle.entries, context, 3) : EMPTY_ENTRIES),
    [bundle, context],
  );

  useEffect(() => {
    const prefs = account.state.preferences;
    if (prefs.scrollEntryId && prefs.scrollTop !== undefined && !scrollPositions.current.has(prefs.scrollEntryId)) {
      scrollPositions.current.set(prefs.scrollEntryId, prefs.scrollTop);
    }
    if (restoredPreferences.current || account.status === 'loading') return;
    restoredPreferences.current = true;
    if (changedPreferences.current) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      if (prefs.mode) setMode(prefs.mode);
      if (prefs.query !== undefined) setQuery(prefs.query);
      if (prefs.x !== undefined && prefs.y !== undefined) {
        setPosition({
          x: Math.max(12, prefs.x * Math.max(1, window.innerWidth - 400)),
          y: Math.max(12, prefs.y * Math.max(1, window.innerHeight - 560)),
        });
      }
    });
    return () => {
      active = false;
    };
  }, [account.status, account.state.preferences]);

  useEffect(() => {
    if (!shown || focusSearchToken === 0) return;
    const id = requestAnimationFrame(() => searchInput.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [shown, focusSearchToken]);

  const changeQuery = useCallback(
    (text: string, persist = true) => {
      setQuery(text);
      setSearching(Boolean(text.trim()));
      setHits([]);
      onClearSelectedEntry();
      if (persist) {
        changedPreferences.current = true;
        if (!isComposing() && text.length <= 120 && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(text)) {
          updatePrefs({ query: text });
        }
      }
    },
    [isComposing, onClearSelectedEntry, updatePrefs],
  );

  const choose = useCallback(
    (id: string) => {
      setNotice('');
      onSelectEntry(id);
    },
    [onSelectEntry],
  );

  useEffect(() => {
    const sequence = ++searchSequence.current;
    if (!shown || commandOpen || !query.trim()) return;
    let current = true;
    const timer = setTimeout(() => {
      setSearching(true);
      void search(query)
        .then(result => {
          if (current && sequence === searchSequence.current) {
            setHits(result);
            setSearching(false);
          }
        })
        .catch(() => {
          if (current && sequence === searchSequence.current) {
            setNotice('检索暂未完成，请重试。');
            setSearching(false);
          }
        });
    }, 100);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, search, shown, commandOpen]);

  useEffect(() => {
    const sequence = ++commandSequence.current;
    if (!commandOpen || !commandQuery.trim()) return;
    let current = true;
    const timer = setTimeout(() => {
      void search(commandQuery)
        .then(result => {
          if (current && sequence === commandSequence.current) setCommandHits(result);
        })
        .catch(() => {
          if (current && sequence === commandSequence.current) setCommandHits([]);
        });
    }, 100);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [commandOpen, commandQuery, search]);

  useEffect(() => {
    const node = dialog.current;
    if (!node || !commandOpen) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setCommandQuery('');
      setCommandHits([]);
      setCommandIndex(0);
      setCommandScope('all');
    });
    if (!node.open) node.showModal();
    commandInput.current?.focus();
    return () => {
      active = false;
      if (node.open) node.close();
      onRestoreCommandFocus();
    };
  }, [commandOpen, onRestoreCommandFocus]);

  useEffect(() => {
    document.body.dataset.knowledgeDocked = String(shown && mode === 'pinned' && visible && !obscured);
    return () => {
      delete document.body.dataset.knowledgeDocked;
    };
  }, [shown, mode, visible, obscured]);

  useEffect(() => {
    const bound = () =>
      setPosition(current =>
        current
          ? {
              x: Math.max(12, Math.min(current.x, window.innerWidth - Math.min(400, window.innerWidth - 24) - 12)),
              y: Math.max(12, Math.min(current.y, window.innerHeight - Math.min(560, window.innerHeight - 24) - 12)),
            }
          : null,
      );
    window.addEventListener('resize', bound);
    return () => window.removeEventListener('resize', bound);
  }, []);

  useEffect(() => {
    if (selectedId && panel.current) panel.current.scrollTop = scrollPositions.current.get(selectedId) ?? 0;
  }, [selectedId, shown, mode, obscured]);

  const switchMode = (next: typeof mode) =>
    afterComposition(() => {
      changedPreferences.current = true;
      setMode(next);
      if (next !== 'reading') updatePrefs({ mode: next });
    });

  const finishDrag = (node: HTMLElement) => {
    if (!drag.current) return;
    const rect = node.parentElement!.getBoundingClientRect();
    drag.current = null;
    changedPreferences.current = true;
    updatePrefs({
      x: Math.max(0, Math.min(1, rect.left / Math.max(1, window.innerWidth - 400))),
      y: Math.max(0, Math.min(1, rect.top / Math.max(1, window.innerHeight - 560))),
    });
  };

  const recognized = () => {
    void loadBundle().then(loaded => {
      const text = loaded.selectedKnowledgeText(document);
      if (text) {
        changeQuery(text, false);
        setNotice('已读取你的选区，可以修改检索词。');
      } else {
        setNotice('已定位当前环节，下方推荐可直接展开。');
        onClearSelectedEntry();
      }
    });
  };

  const commandResults = useMemo(() => {
    const q = commandQuery.trim().toLocaleLowerCase();
    const navigation = NAV_ITEMS.filter(
      item => !q || `${item.title} ${item.description} ${item.id}`.toLowerCase().includes(q),
    ).map(item => ({
      id: `function-${item.id}`,
      name: item.title,
      group: '功能',
      scope: 'function' as const,
      iconKind: item.icon,
      detail: item.description,
      action: () => {
        onCloseCommand();
        const href = navHref(item.id, pathname === '/agent');
        if (href.startsWith('#')) location.hash = item.id;
        else auth.navigate(href);
      },
    }));
    const knowledge = commandHits.map(hit => ({
      id: `entry-${hit.entry.id}`,
      name: hit.entry.name,
      group: domains[hit.entry.domain] ?? hit.entry.domain,
      scope: 'entry' as const,
      iconKind: 'book',
      detail: hit.entry.definition,
      action: () => {
        setNotice('');
        onPickEntryFromCommand(hit.entry.id);
      },
    }));
    const methods =
      q && bundle
        ? bundle.methodCards
            .filter(card => `${card.title} ${card.researchQuestion}`.toLowerCase().includes(q))
            .slice(0, 4)
            .map(card => ({
              id: `method-${card.id}`,
              name: card.title,
              group: '方法',
              scope: 'guide' as const,
              iconKind: 'nodes',
              detail: card.researchQuestion,
              action: () => onPickGuideFromCommand('method', card.id),
            }))
        : [];
    const materials =
      q && bundle
        ? bundle.materialCards
            .filter(card => `${card.title} ${card.researchQuestion}`.toLowerCase().includes(q))
            .slice(0, 4)
            .map(card => ({
              id: `material-${card.id}`,
              name: card.title,
              group: '资料',
              scope: 'guide' as const,
              iconKind: 'folder',
              detail: card.researchQuestion,
              action: () => onPickGuideFromCommand('material', card.id),
            }))
        : [];
    const combined = [...knowledge, ...navigation, ...methods, ...materials];
    const filtered =
      commandScope === 'all' ? combined : combined.filter(item => item.scope === commandScope);
    return filtered.slice(0, 30);
  }, [
    commandQuery,
    commandHits,
    commandScope,
    pathname,
    auth,
    domains,
    bundle,
    onCloseCommand,
    onPickEntryFromCommand,
    onPickGuideFromCommand,
  ]);

  const activeCommand = commandResults[Math.min(commandIndex, Math.max(0, commandResults.length - 1))];

  useEffect(() => {
    if (commandOpen && activeCommand) document.getElementById(activeCommand.id)?.scrollIntoView({ block: 'nearest' });
  }, [commandOpen, activeCommand]);

  return createPortal(
    <div className={styles.root} data-theme={theme}>
      <aside
        hidden={!shown || obscured}
        className={`${styles.mirror} ${styles[mode === 'reading' ? 'expanded' : mode]}`}
        style={{
          ...(!shown || obscured ? { display: 'none' } : {}),
          ...(mode === 'float' && position
            ? { left: position.x, top: position.y, right: 'auto', bottom: 'auto' }
            : {}),
        }}
        aria-label="知识镜"
        onPointerDownCapture={() => {
          const active = document.activeElement;
          if (active instanceof HTMLElement) {
            onCaptureExternalFocus(active, styles.root);
          }
        }}
      >
        <header
          className={styles.mirrorHeader}
          onPointerDown={event => {
            if (mode !== 'float' || event.button !== 0 || (event.target as HTMLElement).closest('button,a,input')) {
              return;
            }
            const rect = event.currentTarget.parentElement!.getBoundingClientRect();
            drag.current = {
              id: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              left: rect.left,
              top: rect.top,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            const current = drag.current;
            if (!current || current.id !== event.pointerId) return;
            setPosition({
              x: Math.max(12, Math.min(current.left + event.clientX - current.x, window.innerWidth - 412)),
              y: Math.max(
                12,
                Math.min(
                  current.top + event.clientY - current.y,
                  window.innerHeight - Math.min(560, window.innerHeight - 24) - 12,
                ),
              ),
            });
          }}
          onPointerUp={event => finishDrag(event.currentTarget)}
          onPointerCancel={() => {
            const current = drag.current;
            if (current) setPosition({ x: current.left, y: current.top });
            drag.current = null;
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        >
          <div>
            <span className={styles.lensMark}>◈</span>
            <strong>知识镜</strong>
          </div>
          <div>
            <button
              type="button"
              aria-label={mode === 'pinned' ? '解除固定' : '固定到右侧'}
              onClick={() => switchMode(mode === 'pinned' ? 'float' : 'pinned')}
            >
              {mode === 'pinned' ? '浮动' : '固定'}
            </button>
            <button
              type="button"
              aria-label={mode === 'reading' ? '退出展开阅读' : '展开阅读'}
              onClick={() => switchMode(mode === 'reading' ? 'float' : 'reading')}
            >
              {mode === 'reading' ? '还原' : '放大'}
            </button>
            <button type="button" aria-label="收拢知识镜" onClick={onCloseDrawer}>
              收拢
            </button>
          </div>
        </header>
        <div className={styles.searchBox}>
          <span aria-hidden="true">⌕</span>
          <input
            ref={searchInput}
            disabled={!ready}
            value={query}
            maxLength={120}
            onChange={event => changeQuery(event.target.value)}
            onCompositionEnd={event => changeQuery(event.currentTarget.value)}
            placeholder="概念、英文名、缩写或问题"
            aria-label="搜索知识"
          />
          <button type="button" onClick={() => changeQuery('')} aria-label="清空知识搜索">
            ×
          </button>
        </div>
        <div className={styles.context}>
          <span>当前环节 · {context.label}</span>
          <button type="button" onClick={recognized}>
            识别当前页
          </button>
        </div>
        <div
          ref={panel}
          className={styles.mirrorBody}
          onScroll={event => {
            if (selectedId) {
              scrollPositions.current.set(selectedId, event.currentTarget.scrollTop);
              updatePrefs({ scrollEntryId: selectedId, scrollTop: event.currentTarget.scrollTop });
            }
          }}
        >
          {guide ? (
            <>
              <button type="button" className={styles.back} onClick={onClearGuide}>
                ← 返回检索
              </button>
              <Suspense fallback={<p role="status">正在载入知识面板</p>}>
                <KnowledgeGuideView kind={guide.kind} id={guide.id} />
              </Suspense>
            </>
          ) : selected ? (
            <>
              <button type="button" className={styles.back} onClick={onClearSelectedEntry}>
                ← 返回检索
              </button>
              <Suspense fallback={<p role="status">正在载入知识面板</p>}>
                <KnowledgeEntryView
                  entry={selected}
                  onRelated={choose}
                  favorite={favorites.includes(selected.id)}
                  onFavorite={() => toggleFavorite(selected.id)}
                  notice={notice}
                  initialTab={entryTabs[selected.id]}
                  onTabChange={value => setEntryTabs(previous => ({ ...previous, [selected.id]: value }))}
                />
              </Suspense>
            </>
          ) : selectedId && !bundle ? (
            <p role="status">正在载入知识面板</p>
          ) : (
            <>
              {!query.trim() && (
                <>
                  {recommendations.length > 0 && (
                    <>
                      <p className={styles.caption}>你可能在找</p>
                      <div className={styles.suggestions}>
                        {recommendations.map(entry => (
                          <button type="button" key={entry.id} onClick={() => choose(entry.id)}>
                            {entry.name}
                            <span>↗</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  <p className={styles.caption}>从一个概念开始</p>
                  <div className={styles.domainGrid}>
                    {Object.entries(domains).map(([domain, name]) => (
                      <button
                        type="button"
                        key={domain}
                        onClick={() => changeQuery(entries.find(entry => entry.domain === domain)?.name ?? name)}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  {favorites.length > 0 && entries.length > 0 && (
                    <>
                      <p className={styles.caption}>我的收藏</p>
                      {entries
                        .filter(entry => favorites.includes(entry.id))
                        .map(entry => (
                          <button
                            type="button"
                            className={styles.result}
                            key={entry.id}
                            onClick={() => choose(entry.id)}
                          >
                            <strong>{entry.name}</strong>
                            <small>{domains[entry.domain]}</small>
                          </button>
                        ))}
                    </>
                  )}
                  {account.state.recent.length > 0 && entries.length > 0 && (
                    <>
                      <p className={styles.caption}>最近阅读</p>
                      {account.state.recent.slice(0, 5).map(reference => {
                        const entry = entries.find(item => item.id === reference.entryId);
                        return entry ? (
                          <button
                            type="button"
                            className={styles.result}
                            key={`${reference.entryId}:${reference.entryVersion}`}
                            onClick={() => choose(entry.id)}
                          >
                            <strong>{entry.name}</strong>
                            <small>
                              {entry.version === reference.entryVersion
                                ? `第 ${entry.version} 版`
                                : `此前阅读第 ${reference.entryVersion} 版 · 当前第 ${entry.version} 版`}
                            </small>
                          </button>
                        ) : null;
                      })}
                    </>
                  )}
                </>
              )}
              {query.trim() && (
                <>
                  {searching && <p role="status">正在检索</p>}
                  {!searching && hits.length === 0 && (
                    <p className={styles.empty}>暂未找到这个概念，试试完整名称或常见别名。</p>
                  )}
                  {hits.map(hit => (
                    <button
                      type="button"
                      key={hit.entry.id}
                      className={styles.result}
                      onClick={() => choose(hit.entry.id)}
                    >
                      <span className={styles.eyebrow}>
                        {domains[hit.entry.domain]}
                        {hit.ambiguous && ' · 同名概念'}
                      </span>
                      <strong>{hit.entry.name}</strong>
                      <small>{hit.entry.englishName}</small>
                      <p>{hit.entry.definition}</p>
                    </button>
                  ))}
                </>
              )}
              {notice && (
                <p className={styles.notice} role="status">
                  {notice}
                </p>
              )}
            </>
          )}
          {account.notice && (
            <p className={styles.notice} role="status">
              {account.notice}
            </p>
          )}
          {['unknown', 'conflict', 'error'].includes(account.status) && (
            <div className={styles.entryActions}>
              <button type="button" onClick={() => void account.reload()}>
                重新读取
              </button>
              {account.status === 'unknown' && (
                <button type="button" onClick={() => void account.reconcile()}>
                  核对保存
                </button>
              )}
              {account.status === 'conflict' && (
                <button type="button" onClick={() => void account.discardLocalAndReload()}>
                  放弃本地改动并载入云端
                </button>
              )}
            </div>
          )}
          <details
            className={styles.recognition}
            onToggle={event => setRecognitionOpen(event.currentTarget.open)}
          >
            <summary>识别文档或图片中的概念</summary>
            {recognitionOpen && shown && !obscured && (
              <Suspense fallback={<p role="status">正在载入识别工具</p>}>
                <KnowledgeRecognition embedded recognize={recognize} onChoose={choose} />
              </Suspense>
            )}
          </details>
          {shown && !obscured && (
            <Suspense fallback={<p role="status">正在载入知识面板</p>}>
              <KnowledgeProjectReferences projectId={context.projectId} selected={selected} onChoose={choose} />
              <KnowledgeLookupPanel initialQuery={selected?.name ?? query.slice(0, 120)} />
            </Suspense>
          )}
        </div>
        <footer className={styles.mirrorFooter}>
          <a href="/knowledge">浏览知识索引 ↗</a>
          <span>
            {account.status === 'guest'
              ? '本页收藏'
              : account.status === 'saving'
                ? '正在同步'
                : account.status === 'unknown'
                  ? '待核对'
                  : account.status === 'ready' && !account.dirty
                    ? '已同步'
                    : account.dirty
                      ? '等待同步'
                      : entries.length > 0
                        ? `${entries.length} 个概念`
                        : '按需就绪'}
          </span>
        </footer>
      </aside>
      <dialog
        ref={dialog}
        className={styles.command}
        data-knowledge-dialog
        aria-label="全局搜索"
        onCancel={onCloseCommand}
        onClick={event => {
          if (event.target === event.currentTarget) onCloseCommand();
        }}
      >
        <div className={styles.commandInput}>
          <span className={styles.commandSearchIcon} aria-hidden="true">
            <NavIcon kind="search" />
          </span>
          <input
            ref={commandInput}
            value={commandQuery}
            onChange={event => {
              setCommandQuery(event.target.value);
              setCommandHits([]);
              setCommandIndex(0);
            }}
            placeholder="搜索知识、方法、资料与功能…"
            aria-label="全局搜索"
            role="combobox"
            aria-expanded={commandOpen}
            aria-controls="knowledge-command-results"
            aria-activedescendant={activeCommand?.id}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                setCommandIndex(index =>
                  commandResults.length
                    ? (index + (event.key === 'ArrowDown' ? 1 : -1) + commandResults.length) % commandResults.length
                    : 0,
                );
              }
              if (event.key === 'Enter' && activeCommand) {
                event.preventDefault();
                activeCommand.action();
              }
            }}
          />
          {commandQuery && (
            <button
              type="button"
              className={styles.commandClearBtn}
              aria-label="清空搜索词"
              onClick={() => {
                setCommandQuery('');
                setCommandHits([]);
                setCommandIndex(0);
                commandInput.current?.focus();
              }}
            >
              清空
            </button>
          )}
          <button
            type="button"
            className={styles.commandEscBtn}
            onClick={onCloseCommand}
            aria-label="关闭全局搜索"
          >
            Esc
          </button>
        </div>

        <div className={styles.commandFilterBar} role="tablist" aria-label="检索范围筛选">
          <div className={styles.commandFilterPills}>
            {(
              [
                { id: 'all', label: '全部结果' },
                { id: 'function', label: '工作台功能' },
                { id: 'entry', label: '统计知识库' },
                { id: 'guide', label: '方法与资料' },
              ] as const
            ).map(tab => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={commandScope === tab.id}
                className={
                  commandScope === tab.id ? styles.commandFilterActive : styles.commandFilterBtn
                }
                onClick={() => {
                  setCommandScope(tab.id);
                  setCommandIndex(0);
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <span className={styles.commandCountBadge}>共 {commandResults.length} 项</span>
        </div>

        <div id="knowledge-command-results" role="listbox" className={styles.commandResults}>
          {commandResults.map((item, idx) => {
            const selected = activeCommand?.id === item.id;
            const iconToneClass =
              item.scope === 'entry'
                ? styles.cmdIconEntry
                : item.scope === 'guide'
                  ? styles.cmdIconGuide
                  : styles.cmdIconFunc;
            return (
              <button
                type="button"
                id={item.id}
                key={item.id}
                role="option"
                aria-selected={selected}
                className={styles.commandRow}
                onMouseEnter={() => setCommandIndex(idx)}
                onClick={item.action}
              >
                <span className={`${styles.cmdIconTile} ${iconToneClass}`} aria-hidden="true">
                  <NavIcon kind={item.iconKind} />
                </span>
                <span className={styles.cmdBody}>
                  <strong>{item.name}</strong>
                  <small>{item.detail}</small>
                </span>
                <span className={styles.cmdRight}>
                  <span className={`${styles.cmdGroupPill} ${iconToneClass}`}>{item.group}</span>
                  <span className={styles.cmdReturnHint} aria-hidden="true">↵</span>
                </span>
              </button>
            );
          })}
          {commandResults.length === 0 && (
            <div className={styles.commandEmpty}>
              <strong>没有找到匹配条目</strong>
              <p>试试输入统计方法（如 KMO、HC3、帕累托、聚类）或切换上方筛选分类。</p>
            </div>
          )}
        </div>
        <footer className={styles.commandFooter}>
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> 切换 · <kbd>↵</kbd> 打开 · <kbd>Esc</kbd> 关闭
          </span>
          <span>证见全局光学检索</span>
        </footer>
      </dialog>
    </div>,
    document.body,
  );
}
