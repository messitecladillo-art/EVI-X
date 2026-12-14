'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/agent/icons';
import styles from './IdeWorkbench.module.css';

export type IdeExportKind =
  | 'export-main-docx'
  | 'export-appendix-docx'
  | 'export-pptx'
  | 'export-latex'
  | 'export-bundle-zip'
  | 'export-backup-json';

type Props = {
  isCloudSynced: boolean;
  localFolderName?: string | null;
  errorCount: number;
  warningCount: number;
  passedChecks: number;
  totalChecks: number;
  juryScore: number;
  mainChars: number;
  estimatedPages: number;
  pageLimit: number;
  exportingLabel: string | null;
  onMountOrSyncLocalFolder?: () => void;
  onToggleProblems: () => void;
  onOpenPreflight: () => void;
  onOpenServices: () => void;
  onExport: (kind: IdeExportKind) => void;
};

export default function IdeStatusBar({
  isCloudSynced,
  localFolderName,
  errorCount,
  warningCount,
  passedChecks,
  totalChecks,
  juryScore,
  mainChars,
  estimatedPages,
  pageLimit,
  exportingLabel,
  onMountOrSyncLocalFolder,
  onToggleProblems,
  onOpenPreflight,
  onOpenServices,
  onExport,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const overPageLimit = estimatedPages > pageLimit;

  const triggerExport = (kind: IdeExportKind) => {
    setMenuOpen(false);
    onExport(kind);
  };

  return (
    <footer className={styles.statusBar} aria-label="工作台状态栏">
      <div className={styles.statusCluster}>
        <button
          type="button"
          className={styles.statusItemBtn}
          title={isCloudSynced ? '已绑定云端项目，自动保存' : '当前为浏览器本地草稿，建议随时导出备份'}
          onClick={onOpenServices}
        >
          <span
            className={`${styles.syncDot} ${isCloudSynced ? '' : styles.syncDotLocal}`}
            aria-hidden="true"
          />
          <span>{isCloudSynced ? '云端同步' : '本地草稿'}</span>
        </button>

        {onMountOrSyncLocalFolder && (
          <button
            type="button"
            className={styles.statusItemBtn}
            title={
              localFolderName
                ? `本地已挂载目录“${localFolderName}”，点击立即同步外部修改`
                : '挂载本机真实文件夹，与桌面 VS Code 双向实时同步'
            }
            onClick={onMountOrSyncLocalFolder}
          >
            <Icon name="folder-sync" size={13} variant="duotone" />
            <span>{localFolderName ? `本地目录: ${localFolderName}` : '挂载本地目录'}</span>
          </button>
        )}

        <button
          type="button"
          className={styles.statusItemBtn}
          title="查看报告体检与待修复项 (Ctrl+J)"
          onClick={onToggleProblems}
        >
          <span className={styles.statusMono} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {errorCount > 0 ? (
              <>
                <Icon name="status-error" size={13} variant="duotone" />
                <span>{errorCount}</span>
              </>
            ) : (
              <Icon name="status-pass" size={13} variant="duotone" />
            )}
            <Icon name="status-warn" size={13} variant="duotone" />
            <span>{warningCount}</span>
          </span>
          <span>·</span>
          <span className={styles.statusMono}>
            体检 {passedChecks}/{totalChecks}
          </span>
        </button>

        <button
          type="button"
          className={`${styles.statusItemBtn} ${styles.statusPillScore}`}
          title="查看五维评审仿真与提交前体检"
          onClick={onOpenPreflight}
        >
          <span>导师评分</span>
          <span className={styles.statusMono}>{Math.round(juryScore)}/100</span>
        </button>

        <button
          type="button"
          className={`${styles.statusItemBtn} ${styles.statusPillPages} ${overPageLimit ? styles.statusWarn : ''}`}
          title="正本卷含封面、摘要、目录与正文，须控制在 65 页以内"
          onClick={onToggleProblems}
        >
          <span>
            正文 <span className={styles.statusMono}>{mainChars.toLocaleString('zh-CN')}</span> 字 · 正本预估{' '}
            <span className={styles.statusMono}>
              {estimatedPages}/{pageLimit}
            </span>{' '}
            页
          </span>
        </button>
      </div>

      <div className={styles.statusCluster}>
        <button
          type="button"
          className={styles.statusItemBtn}
          title="查看赛队算力余额与账号服务"
          onClick={onOpenServices}
        >
          <Icon name="bolt" size={13} variant="duotone" />
          <span>算力</span>
        </button>

        <div className={styles.exportMenuWrap} ref={menuWrapRef}>
          <button
            type="button"
            className={`${styles.statusItemBtn} ${styles.statusExportBtn}`}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            disabled={Boolean(exportingLabel)}
            onClick={() => setMenuOpen(v => !v)}
          >
            <span>{exportingLabel ? `正在导出 ${exportingLabel}…` : '导出终稿 ▾'}</span>
          </button>

          {menuOpen && (
            <div className={styles.exportMenu} role="menu" aria-label="终稿导出菜单">
              <div className={styles.exportMenuHead}>出版交付与工程备份</div>
              <button
                type="button"
                role="menuitem"
                className={styles.exportMenuItem}
                onClick={() => triggerExport('export-main-docx')}
              >
                <span>Word 正本卷</span>
                <span className={`${styles.exportFmtTag} ${styles.exportFmtDocx}`}>.docx</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className={styles.exportMenuItem}
                onClick={() => triggerExport('export-appendix-docx')}
              >
                <span>Word 独立附录卷</span>
                <span className={`${styles.exportFmtTag} ${styles.exportFmtDocx}`}>.docx</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className={styles.exportMenuItem}
                onClick={() => triggerExport('export-pptx')}
              >
                <span>路演演示文稿</span>
                <span className={`${styles.exportFmtTag} ${styles.exportFmtPptx}`}>.pptx</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className={styles.exportMenuItem}
                onClick={() => triggerExport('export-latex')}
              >
                <span>LaTeX 源码包</span>
                <span className={`${styles.exportFmtTag} ${styles.exportFmtZip}`}>.zip</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className={styles.exportMenuItem}
                onClick={() => triggerExport('export-bundle-zip')}
              >
                <span>第十七届双卷交付包</span>
                <span className={`${styles.exportFmtTag} ${styles.exportFmtZip}`}>.zip</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className={styles.exportMenuItem}
                onClick={() => triggerExport('export-backup-json')}
              >
                <span>工程备份文件</span>
                <span className={`${styles.exportFmtTag} ${styles.exportFmtJson}`}>.json</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </footer>
  );
}
