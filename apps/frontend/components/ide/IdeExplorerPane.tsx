'use client';

import { useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Icon, type EvixIconId } from '@/components/agent/icons';
import { serializeEvixDragAsset } from '@/lib/agent/chat-attachments';
import {
  buildPinnedEntryDragPayload,
  buildVirtualFileDragPayload,
  IDE_PINNED_LIBRARY_ENTRIES,
  type IdePinnedShelfEntry,
  type VirtualFileKind,
  type VirtualFileNode,
  type VirtualTree,
} from '@/lib/ide/project-fs';
import styles from './IdeWorkbench.module.css';

type Props = {
  tree: VirtualTree;
  activePath: string | null;
  activeAnchor?: string | null;
  modifiedPaths: ReadonlySet<string>;
  localFolderName?: string | null;
  localSyncBusy?: boolean;
  onMountLocalFolder?: () => void;
  onPullLocalFolder?: () => void;
  onOpenFile: (node: VirtualFileNode, options?: { pin?: boolean; splitRight?: boolean; anchor?: string }) => void;
  onOpenPinnedEntry?: (entry: IdePinnedShelfEntry, options?: { pin?: boolean; splitRight?: boolean }) => void;
  onAttachPinnedEntry?: (entry: IdePinnedShelfEntry) => void;
  onRenameFile: (node: VirtualFileNode, nextName: string) => void;
  onAttachToAgent: (node: VirtualFileNode) => void;
  onUploadLocalFiles: (files: FileList) => void;
  onOpenProjects: () => void;
};

const PINNED_EXPLORER_ITEMS = IDE_PINNED_LIBRARY_ENTRIES.filter(item => item.explorerVisible);

const PINNED_ICON_BY_PATH: Array<{ match: RegExp; icon: EvixIconId; tone: string }> = [
  { match: /cases|范文/iu, icon: 'page-grid', tone: 'var(--evix-icon-teal, #0D6E68)' },
  { match: /charts|图鉴|图表/iu, icon: 'chart-studio', tone: '#4F46E5' },
  { match: /rules|评分|红线/iu, icon: 'compliance', tone: 'var(--evix-icon-gold, #B8862D)' },
  { match: /canvas|逻辑|画布/iu, icon: 'cooccurrence', tone: '#7C3AED' },
  { match: /shelf|素材|产出/iu, icon: 'overview', tone: '#D97706' },
];

function PinnedEntryGlyph({ entry }: { entry: IdePinnedShelfEntry }) {
  const key = `${entry.path} ${entry.shortLabel}`;
  const matched = PINNED_ICON_BY_PATH.find(item => item.match.test(key)) ?? PINNED_ICON_BY_PATH[0];
  return (
    <span
      className={styles.fileKindGlyph}
      style={{
        color: matched.tone,
        background: `color-mix(in srgb, ${matched.tone} 11%, transparent)`,
        border: `1px solid color-mix(in srgb, ${matched.tone} 20%, transparent)`,
        borderRadius: 6,
      }}
      aria-hidden="true"
    >
      <Icon name={matched.icon} size={13} variant="duotone" />
    </span>
  );
}

function FileTypeGlyph({ kind }: { kind: VirtualFileKind }) {
  const color = (() => {
    switch (kind) {
      case 'references':
        return '#8B5CF6';
      case 'questionnaire':
      case 'sampling':
        return '#3B82F6';
      case 'dataset':
        return '#10B981';
      case 'models':
      case 'findings':
        return '#F59E0B';
      case 'report':
      case 'appendices':
        return 'var(--evix-icon-teal, #0D6E68)';
      case 'latex':
        return '#EF4444';
      case 'page-art':
        return '#EC4899';
      case 'slides':
      case 'defense':
        return 'var(--evix-icon-gold, #B8862D)';
      case 'library':
      case 'artifact-shelf':
        return 'var(--evix-icon-teal, #0D6E68)';
      default:
        return '#64748B';
    }
  })();

  return (
    <span
      className={styles.fileKindGlyph}
      style={{
        color,
        background: `color-mix(in srgb, ${color} 11%, transparent)`,
        border: `1px solid color-mix(in srgb, ${color} 20%, transparent)`,
        borderRadius: 6,
      }}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 16 16"
        width={12}
        height={12}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
        shapeRendering="geometricPrecision"
        focusable="false"
      >
        {kind === 'references' && (
          <>
            <path d="M3 3.2h4.2A1.8 1.8 0 0 1 9 5v8.2c-.6-.6-1.4-.9-2.2-.9H3V3.2Z" fill="currentColor" fillOpacity="0.14" />
            <path d="M13 3.2H9.8A1.8 1.8 0 0 0 8 5v8.2c.6-.6 1.4-.9 2.2-.9H13V3.2Z" />
          </>
        )}
        {(kind === 'questionnaire' || kind === 'sampling') && (
          <>
            <rect x="2.8" y="2.5" width="10.4" height="11" rx="1.6" fill="currentColor" fillOpacity="0.12" />
            <path d="M5.2 6h5.6M5.2 8.5h4.2M5.2 11h3" />
          </>
        )}
        {kind === 'dataset' && (
          <>
            <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.5" fill="currentColor" fillOpacity="0.12" />
            <path d="M2.2 6.2h11.6M2.2 9.6h11.6M6.4 6.2v7" />
          </>
        )}
        {(kind === 'models' || kind === 'findings') && (
          <>
            <path d="M2.6 13h10.8" />
            <rect x="3.5" y="8" width="2.2" height="5" rx="0.5" fill="currentColor" fillOpacity="0.24" />
            <rect x="6.9" y="5.5" width="2.2" height="7.5" rx="0.5" fill="currentColor" fillOpacity="0.24" />
            <rect x="10.3" y="3.2" width="2.2" height="9.8" rx="0.5" fill="currentColor" fillOpacity="0.24" />
          </>
        )}
        {(kind === 'report' || kind === 'appendices') && (
          <>
            <path d="M4 2.2h5.4l3 3v8.6H4V2.2Z" fill="currentColor" fillOpacity="0.13" />
            <path d="M9.4 2.2v3h3M5.8 8h4.4M5.8 10.6h3.2" />
          </>
        )}
        {kind === 'latex' && (
          <>
            <path d="M5.2 3.2c-1.2 0-1.6.6-1.6 1.8v1.6c0 .8-.4 1.4-1.2 1.4.8 0 1.2.6 1.2 1.4V11c0 1.2.4 1.8 1.6 1.8" />
            <path d="M10.8 3.2c1.2 0 1.6.6 1.6 1.8v1.6c0 .8.4 1.4 1.2 1.4-.8 0-1.2.6-1.2 1.4V11c0 1.2-.4 1.8-1.6 1.8" />
            <path d="M6.8 6.4h2.4M8 6.4v4.2" />
          </>
        )}
        {kind === 'page-art' && (
          <>
            <rect x="2.4" y="3" width="11.2" height="10" rx="1.6" fill="currentColor" fillOpacity="0.12" />
            <circle cx="6" cy="6.4" r="1.1" fill="currentColor" stroke="none" />
            <path d="m3.4 11.4 3.1-2.8 2.2 2 1.7-1.5 2.2 2.3" />
          </>
        )}
        {(kind === 'slides' || kind === 'defense') && (
          <>
            <rect x="2.2" y="3.2" width="11.6" height="7.6" rx="1.4" fill="currentColor" fillOpacity="0.14" />
            <path d="M8 10.8v2.6M5.5 13.4h5M5.2 6.8h5.6" />
          </>
        )}
        {(kind === 'library' || kind === 'artifact-shelf') && (
          <>
            <rect x="2.5" y="2.6" width="4.4" height="4.4" rx="1" fill="currentColor" fillOpacity="0.18" />
            <rect x="9.1" y="2.6" width="4.4" height="4.4" rx="1" stroke="#B8862D" />
            <rect x="2.5" y="9" width="4.4" height="4.4" rx="1" stroke="#B8862D" />
            <rect x="9.1" y="9" width="4.4" height="4.4" rx="1" fill="currentColor" fillOpacity="0.18" />
          </>
        )}
        {kind !== 'references' &&
          kind !== 'questionnaire' &&
          kind !== 'sampling' &&
          kind !== 'dataset' &&
          kind !== 'models' &&
          kind !== 'findings' &&
          kind !== 'report' &&
          kind !== 'appendices' &&
          kind !== 'latex' &&
          kind !== 'page-art' &&
          kind !== 'slides' &&
          kind !== 'defense' &&
          kind !== 'library' &&
          kind !== 'artifact-shelf' && (
            <>
              <path d="M3.2 4.4h9.6v8.4H3.2V4.4Z" fill="currentColor" fillOpacity="0.12" />
              <path d="M5.2 4.4V3h5.6v1.4M6 8.4h4" />
            </>
          )}
      </svg>
    </span>
  );
}

export default function IdeExplorerPane({
  tree,
  activePath,
  activeAnchor = null,
  modifiedPaths,
  localFolderName,
  localSyncBusy = false,
  onMountLocalFolder,
  onPullLocalFolder,
  onOpenFile,
  onOpenPinnedEntry,
  onAttachPinnedEntry,
  onRenameFile,
  onAttachToAgent,
  onUploadLocalFiles,
  onOpenProjects,
}: Props) {
  const [libraryShelfOpen, setLibraryShelfOpen] = useState(true);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [expandedChapters, setExpandedChapters] = useState<Record<string, boolean>>({
    '04_报告与排版/report.doc': true,
  });
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const toggleFolder = (folderId: string) => {
    setCollapsedFolders(prev => ({ ...prev, [folderId]: !prev[folderId] }));
  };

  const startRename = (node: VirtualFileNode) => {
    setRenamingPath(node.path);
    setRenameDraft(node.name);
  };

  const commitRename = (node: VirtualFileNode) => {
    const draft = renameDraft.trim();
    setRenamingPath(null);
    if (draft && draft !== node.name) {
      onRenameFile(node, draft);
    }
  };

  const handleRowKeyDown = (event: KeyboardEvent<HTMLDivElement>, node: VirtualFileNode) => {
    if (event.key === 'F2') {
      event.preventDefault();
      startRename(node);
    }
  };

  const handleProjectFileClick = (
    event: MouseEvent<HTMLButtonElement>,
    node: VirtualFileNode,
    isActive: boolean,
  ) => {
    if (isActive && event.detail === 1) {
      startRename(node);
      return;
    }
    onOpenFile(node, { pin: false });
  };

  return (
    <>
      <header className={styles.dockHeader}>
        <button
          type="button"
          className={styles.dockTitleBtn}
          onClick={onOpenProjects}
          title={`项目：${tree.projectTitle}（点击管理项目）`}
        >
          <span className={styles.dockTitleText}>{tree.projectTitle}</span>
        </button>

        <div className={styles.dockActions}>
          {localFolderName ? (
            <span className={styles.localMountGroup}>
              <button
                type="button"
                className={styles.localMountBadgeBtn}
                disabled={localSyncBusy}
                title={`本地已挂载：${localFolderName}（点击重新选择挂载目录）`}
                onClick={onMountLocalFolder}
              >
                已挂载: {localFolderName}
              </button>
              {onPullLocalFolder && (
                <button
                  type="button"
                  className={styles.iconBtn}
                  disabled={localSyncBusy}
                  aria-label="从本地挂载目录拉取外部修改"
                  title="从本地挂载目录拉取外部修改"
                  onClick={onPullLocalFolder}
                >
                  ↻
                </button>
              )}
            </span>
          ) : (
            onMountLocalFolder && (
              <button
                type="button"
                className={styles.iconBtn}
                disabled={localSyncBusy}
                title="挂载本机真实文件夹，与桌面 VS Code 双向实时同步"
                onClick={onMountLocalFolder}
              >
                挂载本地目录
              </button>
            )
          )}
          <button
            type="button"
            className={styles.iconBtn}
            title="导入 .csv 问卷数据或恢复 .json 工程备份"
            onClick={() => fileInputRef.current?.click()}
          >
            导入
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.tsv,.json,.png,.jpg,.jpeg,.webp,.svg"
            multiple
            hidden
            onChange={e => {
              if (e.target.files && e.target.files.length > 0) {
                onUploadLocalFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
        </div>
      </header>

      <div className={styles.explorerScroll} role="tree" aria-label="项目文件树">
        {onOpenPinnedEntry && (
          <div
            className={styles.folderGroup}
            role="treeitem"
            aria-expanded={libraryShelfOpen}
            aria-selected={false}
          >
            <button
              type="button"
              className={`${styles.folderRow} ${styles.pinnedFolderHeader}`}
              onClick={() => setLibraryShelfOpen(v => !v)}
            >
              <svg
                className={`${styles.chevron} ${libraryShelfOpen ? styles.chevronOpen : ''}`}
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
                <path d="M6 4l4 4-4 4" />
              </svg>
              <span className={styles.dockTitleText}>00_优秀资料与素材库</span>
            </button>

            {libraryShelfOpen && (
              <div className={styles.folderBodyRail} role="group">
                {PINNED_EXPLORER_ITEMS.map(entry => {
                  const isEntryActive = activePath === entry.path;
                  return (
                    <div
                      key={entry.path}
                      className={`${styles.fileRow} ${isEntryActive ? styles.fileRowActive : ''}`}
                      draggable
                      onDragStart={e => {
                        serializeEvixDragAsset(e.dataTransfer, buildPinnedEntryDragPayload(entry));
                      }}
                      title={`${entry.description}（单击打开，可拖入对话区直接引用）`}
                    >
                      <button
                        type="button"
                        className={styles.fileRowBtn}
                        onClick={() => onOpenPinnedEntry(entry, { pin: true })}
                      >
                        <PinnedEntryGlyph entry={entry} />
                        <span className={styles.fileName}>{entry.shortLabel}</span>
                      </button>

                      <span className={styles.fileBadge}>{entry.badge}</span>

                      <div className={styles.fileHoverActions}>
                        <button
                          type="button"
                          className={styles.fileMiniBtn}
                          aria-label={`在右侧分栏打开 ${entry.shortLabel}`}
                          title="在右侧分栏打开"
                          onClick={e => {
                            e.stopPropagation();
                            onOpenPinnedEntry(entry, { pin: true, splitRight: true });
                          }}
                        >
                          ◫
                        </button>
                        {onAttachPinnedEntry && (
                          <button
                            type="button"
                            className={styles.fileMiniBtn}
                            aria-label={`将 ${entry.shortLabel} 附加到对话`}
                            title="引用到助手对话"
                            onClick={e => {
                              e.stopPropagation();
                              onAttachPinnedEntry(entry);
                            }}
                          >
                            @
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tree.folders.map(folder => {
          const isOpen = !collapsedFolders[folder.id];
          return (
            <div key={folder.id} className={styles.folderGroup} role="treeitem" aria-expanded={isOpen} aria-selected={false}>
              <button
                type="button"
                className={styles.folderRow}
                onClick={() => toggleFolder(folder.id)}
              >
                <svg
                  className={`${styles.chevron} ${isOpen ? styles.chevronOpen : ''}`}
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                >
                  <path d="M6 4l4 4-4 4" />
                </svg>
                <span className={styles.dockTitleText}>{folder.label}</span>
              </button>

              {isOpen && (
                <div className={styles.folderBodyRail} role="group">
                  {folder.files.map(node => {
                    const isActive = activePath === node.path;
                    const isModified = modifiedPaths.has(node.path);
                    const isRenaming = renamingPath === node.path;
                    const hasChapters = Boolean(node.chapters && node.chapters.length > 0);
                    const chaptersOpen = Boolean(expandedChapters[node.path]);

                    return (
                      <div key={node.path}>
                        <div
                          className={`${styles.fileRow} ${isActive ? styles.fileRowActive : ''}`}
                          draggable={!isRenaming}
                          onDragStart={e => {
                            serializeEvixDragAsset(e.dataTransfer, buildVirtualFileDragPayload(node));
                          }}
                          onKeyDown={e => handleRowKeyDown(e, node)}
                          title={`${node.description}（单击预览，已选中时再点一次或按 F2 重命名，双击固定，拖入对话区即可引用）`}
                        >
                          {isRenaming ? (
                            <input
                              className={styles.renameInput}
                              aria-label="重命名文件"
                              autoFocus
                              value={renameDraft}
                              onChange={e => setRenameDraft(e.target.value)}
                              onBlur={() => commitRename(node)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  commitRename(node);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setRenamingPath(null);
                                }
                              }}
                            />
                          ) : (
                            <>
                              <button
                                type="button"
                                className={styles.fileRowBtn}
                                onClick={e => handleProjectFileClick(e, node, isActive)}
                                onDoubleClick={() => {
                                  setRenamingPath(null);
                                  onOpenFile(node, { pin: true });
                                }}
                              >
                                <FileTypeGlyph kind={node.kind} />
                                <span className={styles.fileName}>{node.name}</span>
                              </button>

                              {isModified && (
                                <span className={styles.fileModifiedTag} title="待审阅变更">
                                  M
                                </span>
                              )}

                              <span className={styles.fileBadge}>{node.badge}</span>

                              <div className={styles.fileHoverActions}>
                                {hasChapters && (
                                  <button
                                    type="button"
                                    className={styles.fileMiniBtn}
                                    aria-label={chaptersOpen ? '收起章节大纲' : '展开章节大纲'}
                                    title={chaptersOpen ? '收起章节大纲' : '展开章节大纲'}
                                    onClick={e => {
                                      e.stopPropagation();
                                      setExpandedChapters(prev => ({ ...prev, [node.path]: !prev[node.path] }));
                                    }}
                                  >
                                    {chaptersOpen ? '▾' : '▸'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={styles.fileMiniBtn}
                                  aria-label={`在右侧分栏打开 ${node.name}`}
                                  title="在右侧分栏打开"
                                  onClick={e => {
                                    e.stopPropagation();
                                    onOpenFile(node, { pin: true, splitRight: true });
                                  }}
                                >
                                  ◫
                                </button>
                                <button
                                  type="button"
                                  className={styles.fileMiniBtn}
                                  aria-label={`将 ${node.name} 附加到对话`}
                                  title="引用到助手对话"
                                  onClick={e => {
                                    e.stopPropagation();
                                    onAttachToAgent(node);
                                  }}
                                >
                                  @
                                </button>
                                <button
                                  type="button"
                                  className={styles.fileMiniBtn}
                                  aria-label={`重命名 ${node.name}`}
                                  title="重命名 (F2)"
                                  onClick={e => {
                                    e.stopPropagation();
                                    startRename(node);
                                  }}
                                >
                                  ✎
                                </button>
                              </div>
                            </>
                          )}
                        </div>

                        {hasChapters && chaptersOpen && (
                          <div className={styles.chapterList}>
                            {node.chapters!.map(ch => {
                              const isChapterActive = isActive && activeAnchor === ch.id;
                              return (
                                <button
                                  key={ch.id}
                                  type="button"
                                  className={`${styles.chapterBtn} ${isChapterActive ? styles.chapterBtnActive : ''}`}
                                  title={`跳转至 ${ch.title}`}
                                  onClick={() => onOpenFile(node, { pin: false, anchor: ch.id })}
                                >
                                  <span className={styles.chapterMarker} aria-hidden="true">§</span>
                                  <span className={styles.chapterLabel}>{ch.title}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
