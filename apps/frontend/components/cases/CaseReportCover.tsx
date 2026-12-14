'use client';
import { useEffect, useState } from 'react';
import { CASE_REPORT_STORAGE_EVENT, loadCaseReportCover, type ReportFileReference } from '@/lib/case-report-storage';
import styles from './CaseReportOriginals.module.css';

export function CaseReportCover({
  report,
  available,
  staticCoverUrl = null,
}: {
  report: ReportFileReference;
  available: boolean;
  staticCoverUrl?: string | null;
}) {
  const [cover, setCover] = useState<{ key: string; url: string } | null>(null);
  const [revision, setRevision] = useState(0);
  const [staticFailed, setStaticFailed] = useState(false);
  const key = report.id + ':' + report.sha256 + ':' + revision;

  useEffect(() => {
    setStaticFailed(false);
  }, [staticCoverUrl]);

  useEffect(() => {
    const changed = () => setRevision(value => value + 1);
    window.addEventListener(CASE_REPORT_STORAGE_EVENT, changed);
    return () => window.removeEventListener(CASE_REPORT_STORAGE_EVENT, changed);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    if (available && !staticCoverUrl) {
      void loadCaseReportCover(report)
        .then(blob => {
          if (cancelled || !blob) return;
          url = URL.createObjectURL(blob);
          setCover({ key, url });
        })
        .catch(() => {
          /* A missing thumbnail must not break the card. */
        });
    }
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [report, available, key, staticCoverUrl]);

  const resolvedStatic = staticCoverUrl && !staticFailed ? staticCoverUrl : null;
  const url = resolvedStatic ?? (available && cover?.key === key ? cover.url : null);

  // eslint-disable-next-line @next/next/no-img-element -- Cover thumbnails are static local WebP or private Blob URLs.
  return (
    <div className={styles.cover}>
      {url ? (
        <img
          src={url}
          alt={report.title + ' 封面'}
          loading="lazy"
          onError={() => {
            if (resolvedStatic) setStaticFailed(true);
          }}
        />
      ) : (
        <div className={styles.coverPlaceholder}>
          <span>获奖范文结构档案</span>
          <strong>{report.title}</strong>
          <small>仅展示封面与论证脉络</small>
        </div>
      )}
    </div>
  );
}
export default CaseReportCover;
