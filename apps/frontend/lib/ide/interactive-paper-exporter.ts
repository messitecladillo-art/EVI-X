/**
 * Wave D Exporters:
 * 1. Standalone Interactive HTML "Live Paper" (`buildInteractiveLivePaperHtml`):
 *    Single offline `.html` file with sticky TOC, Dark/Archival Light toggle,
 *    Booktabs three-line tables, embedded 180 DPI PNGs & native SVGs, lightbox zoom,
 *    and clickable SHA-256 receipt provenance drawer for every empirical table/figure.
 * 2. Two-Page Executive Policy Brief (`fetchAndBuildPolicyBriefHtml`):
 *    Calls `POST /api/reports/policy-brief` and outputs a crisp A4-printable executive brief `.html`.
 */
import type { EditorContent, ReportSection } from '../editor-model.ts';
import { sectionProseText } from '../editor-model.ts';
import { figureInk } from '../figure-palette.ts';
import type { SectionIllustration } from '../page-art-schema.ts';
import { figureSVG } from '../report-figures.ts';
import type { ResultSnapshot } from '../research-quality.ts';

function escHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCellValue(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '—';
    return Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/\.?0+$/, '');
  }
  return String(v);
}

function renderBooktabsTableHtml(snap: ResultSnapshot, tableNo: number): string {
  const thead = snap.headers.map(h => `<th>${escHtml(h)}</th>`).join('');
  const tbody = snap.rows
    .slice(0, 40)
    .map(
      row =>
        `<tr>${row.map(cell => `<td>${escHtml(formatCellValue(cell))}</td>`).join('')}</tr>`,
    )
    .join('');
  return `
<figure class="evix-table-wrap" id="tbl-${escHtml(snap.id)}">
  <div class="evix-caption-row">
    <figcaption class="evix-table-cap">表 ${tableNo} ${escHtml(snap.title)}</figcaption>
    <button type="button" class="evix-receipt-btn" data-receipt-id="${escHtml(snap.id)}" title="点击核验该表的 SHA-256 计算回执与样本边界">
      🔒 SHA-256 核验 · ${escHtml(snap.resultHash.slice(0, 8))}
    </button>
  </div>
  <div class="evix-table-scroll">
    <table class="evix-booktabs">
      <thead><tr>${thead}</tr></thead>
      <tbody>${tbody}</tbody>
    </table>
  </div>
  <div class="evix-table-note">注：有效样本 n = ${snap.n}（总计 ${snap.total}），方法：${escHtml(snap.method)}，数据来源：${escHtml(snap.sourceName || '实证调研数据')}。</div>
</figure>`;
}

async function renderFigureHtml(
  snap: ResultSnapshot | undefined,
  illustration: SectionIllustration | undefined,
  caption: string,
  figNo: number,
  ink: ReturnType<typeof figureInk>,
  valueColumn: number,
): Promise<string> {
  const receiptId = snap?.id ?? illustration?.resultId ?? '';
  let mediaHtml = '';
  if (illustration) {
    const src = `data:${illustration.mime};base64,${illustration.data}`;
    mediaHtml = `<img class="evix-fig-img" src="${src}" alt="${escHtml(caption)}" loading="lazy" data-zoomable="1" />`;
  } else if (snap) {
    try {
      const svg = await figureSVG(snap, valueColumn || 1, ink);
      if (svg) {
        mediaHtml = `<div class="evix-fig-svg" data-zoomable="1">${svg}</div>`;
      }
    } catch {
      mediaHtml = '';
    }
  }
  if (!mediaHtml) return '';

  return `
<figure class="evix-fig-wrap" id="fig-${escHtml(receiptId || String(figNo))}">
  ${mediaHtml}
  <div class="evix-caption-row evix-fig-cap-row">
    <figcaption class="evix-fig-cap">图 ${figNo} ${escHtml(caption)}</figcaption>
    ${
      snap
        ? `<button type="button" class="evix-receipt-btn" data-receipt-id="${escHtml(snap.id)}">🔒 溯源回执 · ${escHtml(snap.resultHash.slice(0, 8))}</button>`
        : ''
    }
  </div>
</figure>`;
}

function stripXrefTokens(text: string, tableMap: Map<string, number>, figMap: Map<string, number>): string {
  const replaced = text
    .replace(/\[\[表:([^\]]+)\]\]/gu, (_, id: string) => {
      const n = tableMap.get(id.trim());
      return n ? `表 ${n}` : '相关实证表';
    })
    .replace(/\[\[图:([^\]]+)\]\]/gu, (_, id: string) => {
      const n = figMap.get(id.trim());
      return n ? `图 ${n}` : '相关实证图';
    })
    .replace(/\[\[引用:([^\]]+)\]\]/gu, '[$1]');
  return escHtml(replaced);
}

export async function buildInteractiveLivePaperHtml(report: EditorContent): Promise<string> {
  const primaryHex = report.figurePalette?.primary ?? '#0F766E';
  const secondaryHex = report.figurePalette?.secondary ?? '#1F4E78';
  const oppositeHex = report.figurePalette?.opposite ?? '#B5802A';
  const ink = figureInk(report);

  const results = report.quality?.results ?? [];
  const resultById = new Map<string, ResultSnapshot>(results.map(r => [r.id, r]));
  const illByResultId = new Map<string, SectionIllustration>(
    (report.illustrations ?? []).map(i => [i.resultId, i]),
  );

  // Pre-assign exhibit numbers so [[表:id]] and [[图:id]] resolve accurately
  const tableNoByBlockId = new Map<string, number>();
  const figNoByBlockId = new Map<string, number>();
  let tblCounter = 0;
  let figCounter = 0;
  for (const sec of report.report) {
    for (const blk of sec.blocks ?? []) {
      if (blk.kind === 'table' && resultById.has(blk.evidenceId)) {
        tblCounter += 1;
        tableNoByBlockId.set(blk.id, tblCounter);
      } else if (blk.kind === 'chart' && (illByResultId.has(blk.evidenceId) || resultById.has(blk.evidenceId))) {
        figCounter += 1;
        figNoByBlockId.set(blk.id, figCounter);
      }
    }
  }

  const tocItems: string[] = [];
  const sectionHtmlList: string[] = [];

  for (let idx = 0; idx < report.report.length; idx += 1) {
    const sec: ReportSection = report.report[idx];
    const secAnchor = `sec-${idx + 1}`;
    tocItems.push(`<li><a href="#${secAnchor}">${escHtml(sec.title)}</a></li>`);
    const parts: string[] = [];

    if (sec.blocks && sec.blocks.length > 0) {
      for (const blk of sec.blocks) {
        if (blk.kind === 'paragraph') {
          const text = stripXrefTokens(blk.text, tableNoByBlockId, figNoByBlockId);
          if (text.trim()) parts.push(`<p>${text}</p>`);
        } else if (blk.kind === 'callout') {
          const text = stripXrefTokens(blk.text, tableNoByBlockId, figNoByBlockId);
          if (text.trim()) parts.push(`<blockquote class="evix-callout">${text}</blockquote>`);
        } else if (blk.kind === 'table') {
          const snap = resultById.get(blk.evidenceId);
          const n = tableNoByBlockId.get(blk.id);
          if (snap && n) parts.push(renderBooktabsTableHtml(snap, n));
        } else if (blk.kind === 'chart') {
          const snap = resultById.get(blk.evidenceId);
          const ill = illByResultId.get(blk.evidenceId);
          const n = figNoByBlockId.get(blk.id);
          if ((snap || ill) && n) {
            parts.push(
              await renderFigureHtml(
                snap,
                ill,
                blk.text || snap?.title || '统计分析图',
                n,
                ink,
                blk.valueColumn || 1,
              ),
            );
          }
        }
      }
    } else {
      const paras = sectionProseText(sec)
        .split(/\r?\n\s*\r?\n/u)
        .map(p => p.trim())
        .filter(Boolean);
      for (const p of paras) {
        parts.push(`<p>${stripXrefTokens(p, tableNoByBlockId, figNoByBlockId)}</p>`);
      }
    }

    sectionHtmlList.push(`
<section class="evix-section" id="${secAnchor}">
  <h2>${escHtml(sec.title)}</h2>
  ${parts.join('\n')}
</section>`);
  }

  const refs = report.references ?? [];
  if (refs.length > 0) {
    tocItems.push(`<li><a href="#sec-references">参考文献（${refs.length}）</a></li>`);
    const refRows = refs
      .map(
        (r, idx) =>
          `<li>[${idx + 1}] ${escHtml([r.authors, r.title, r.source, r.year].filter(Boolean).join('. '))}</li>`,
      )
      .join('\n');
    sectionHtmlList.push(`
<section class="evix-section" id="sec-references">
  <h2>参考文献</h2>
  <ol class="evix-ref-list">${refRows}</ol>
</section>`);
  }

  // Compact JSON ledger for client-side provenance drawer
  const receiptLedger = Object.fromEntries(
    results.map(r => [
      r.id,
      {
        id: r.id,
        title: r.title,
        method: r.method,
        n: r.n,
        total: r.total,
        resultHash: r.resultHash,
        sourceName: r.sourceName,
        classification: r.classification,
        metrics: r.metrics.slice(0, 10),
        warnings: r.warnings.slice(0, 5),
        variables: r.variables ?? [],
      },
    ]),
  );
  const receiptLedgerJson = JSON.stringify(receiptLedger).replace(/</g, '\\u003c');

  const coverHtml = report.coverImage
    ? `<div class="evix-cover-banner"><img src="data:${report.coverImage.mime};base64,${report.coverImage.data}" alt="报告封面" /></div>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escHtml(report.title || 'EVI-X 交互式可溯源活论文')}</title>
<style>
  :root {
    --primary: ${primaryHex};
    --secondary: ${secondaryHex};
    --opposite: ${oppositeHex};
    --bg: #F6F4EE;
    --paper: #FFFFFF;
    --ink: #1E293B;
    --muted: #64748B;
    --line: rgba(15, 23, 42, 0.12);
  }
  [data-theme="dark"] {
    --bg: #0F1419;
    --paper: #161C24;
    --ink: #E2E8F0;
    --muted: #94A3B8;
    --line: rgba(148, 163, 184, 0.18);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", Georgia, serif;
    line-height: 1.82;
    font-size: 15.5px;
  }
  .evix-topbar {
    position: sticky; top: 0; z-index: 30;
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 10px 24px;
    background: color-mix(in srgb, var(--paper) 88%, transparent);
    backdrop-filter: blur(12px);
    border-bottom: 1px solid var(--line);
    font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  .evix-brand { font-size: 13px; font-weight: 700; color: var(--primary); letter-spacing: 0.04em; }
  .evix-top-actions { display: flex; gap: 8px; }
  .evix-btn {
    padding: 5px 12px; border-radius: 7px; border: 1px solid var(--line);
    background: var(--paper); color: var(--ink); font-size: 12px; font-weight: 600; cursor: pointer;
  }
  .evix-btn:hover { border-color: var(--primary); color: var(--primary); }
  .evix-layout {
    max-width: 1260px; margin: 28px auto 64px; padding: 0 20px;
    display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 28px; align-items: start;
  }
  .evix-toc {
    position: sticky; top: 68px; max-height: calc(100vh - 96px); overflow-y: auto;
    padding: 16px; border-radius: 12px; background: var(--paper); border: 1px solid var(--line);
    font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  .evix-toc-head { font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); margin-bottom: 10px; }
  .evix-toc ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .evix-toc a { color: var(--ink); text-decoration: none; font-size: 12.5px; line-height: 1.45; display: block; }
  .evix-toc a:hover { color: var(--primary); }
  .evix-paper {
    background: var(--paper); border: 1px solid var(--line); border-radius: 14px;
    padding: 46px 54px; box-shadow: 0 18px 46px rgba(15,23,42,0.06);
  }
  .evix-cover-banner {
    margin: -46px -54px 32px; max-height: 360px; overflow: hidden;
    border-radius: 14px 14px 0 0; border-bottom: 3px solid var(--primary);
  }
  .evix-cover-banner img { width: 100%; height: 340px; object-fit: cover; display: block; }
  .evix-doc-head { border-bottom: 2px solid var(--primary); padding-bottom: 20px; margin-bottom: 28px; }
  .evix-doc-kicker { font-size: 12px; color: var(--primary); font-weight: 700; letter-spacing: 0.08em; font-family: system-ui, sans-serif; }
  .evix-doc-head h1 { margin: 8px 0 6px; font-size: 27px; line-height: 1.35; }
  .evix-doc-sub { margin: 0; font-size: 15px; color: var(--muted); }
  .evix-doc-meta {
    margin-top: 14px; display: flex; flex-wrap: wrap; gap: 14px;
    font-size: 12px; color: var(--muted); font-family: system-ui, sans-serif;
  }
  .evix-section { margin-bottom: 34px; }
  .evix-section h2 {
    font-size: 19px; color: var(--primary); border-left: 3.5px solid var(--primary);
    padding-left: 11px; margin: 28px 0 14px; line-height: 1.35;
  }
  .evix-section p { text-indent: 2em; margin: 0 0 12px; text-align: justify; }
  .evix-callout {
    margin: 16px 0; padding: 14px 18px; border-left: 3px solid var(--opposite);
    background: color-mix(in srgb, var(--primary) 6%, transparent); border-radius: 0 9px 9px 0;
  }
  .evix-table-wrap, .evix-fig-wrap { margin: 22px 0; }
  .evix-caption-row {
    display: flex; justify-content: space-between; align-items: center; gap: 10px;
    margin-bottom: 7px; font-family: system-ui, sans-serif;
  }
  .evix-fig-cap-row { margin-top: 8px; margin-bottom: 0; }
  .evix-table-cap, .evix-fig-cap { font-size: 13px; font-weight: 700; color: var(--ink); }
  .evix-receipt-btn {
    padding: 2px 9px; border-radius: 99px; border: 1px solid color-mix(in srgb, var(--primary) 40%, transparent);
    background: color-mix(in srgb, var(--primary) 9%, transparent); color: var(--primary);
    font-size: 11px; font-family: ui-monospace, monospace; cursor: pointer;
  }
  .evix-receipt-btn:hover { background: var(--primary); color: #fff; }
  .evix-table-scroll { overflow-x: auto; }
  .evix-booktabs {
    width: 100%; border-collapse: collapse; font-size: 13px;
    font-variant-numeric: tabular-nums; border-top: 1.8px solid var(--ink); border-bottom: 1.8px solid var(--ink);
  }
  .evix-booktabs thead th {
    padding: 7px 10px; text-align: left; font-weight: 700;
    border-bottom: 1px solid var(--ink); background: color-mix(in srgb, var(--primary) 5%, transparent);
  }
  .evix-booktabs tbody td { padding: 6px 10px; border-bottom: 1px solid color-mix(in srgb, var(--line) 55%, transparent); }
  .evix-table-note { font-size: 11.5px; color: var(--muted); margin-top: 6px; font-family: system-ui, sans-serif; }
  .evix-fig-img { width: 100%; max-height: 520px; object-fit: contain; border-radius: 8px; cursor: zoom-in; background: #fff; padding: 6px; border: 1px solid var(--line); }
  .evix-fig-svg { width: 100%; background: #fff; border-radius: 8px; padding: 8px; border: 1px solid var(--line); cursor: zoom-in; overflow: hidden; }
  .evix-fig-svg svg { width: 100%; height: auto; display: block; }
  .evix-ref-list { padding-left: 20px; font-size: 13px; line-height: 1.7; color: var(--muted); }
  .evix-drawer {
    position: fixed; top: 0; right: 0; width: min(420px, 92vw); height: 100vh; z-index: 60;
    background: var(--paper); border-left: 1px solid var(--line); box-shadow: -12px 0 36px rgba(0,0,0,0.18);
    transform: translateX(102%); transition: transform 0.22s ease; display: flex; flex-direction: column;
    font-family: system-ui, sans-serif;
  }
  .evix-drawer.open { transform: translateX(0); }
  .evix-drawer-head { padding: 16px 18px; border-bottom: 1px solid var(--line); display: flex; justify-content: space-between; align-items: center; }
  .evix-drawer-body { padding: 18px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; font-size: 13px; }
  .evix-hash-box { padding: 8px 10px; border-radius: 7px; background: color-mix(in srgb, var(--primary) 8%, transparent); font-family: ui-monospace, monospace; font-size: 11.5px; word-break: break-all; }
  .evix-metric-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .evix-metric-item { padding: 8px 10px; border-radius: 8px; border: 1px solid var(--line); }
  .evix-lightbox {
    position: fixed; inset: 0; z-index: 80; background: rgba(15,23,42,0.82);
    display: none; align-items: center; justify-content: center; padding: 24px; cursor: zoom-out;
  }
  .evix-lightbox.open { display: flex; }
  .evix-lightbox-inner { max-width: 94vw; max-height: 92vh; background: #fff; border-radius: 10px; padding: 14px; overflow: auto; }
  @media (max-width: 900px) {
    .evix-layout { grid-template-columns: 1fr; }
    .evix-toc { position: static; max-height: none; }
    .evix-paper { padding: 24px 20px; }
    .evix-cover-banner { margin: -24px -20px 24px; }
  }
  @media print {
    .evix-topbar, .evix-toc, .evix-receipt-btn, .evix-drawer, .evix-lightbox { display: none !important; }
    .evix-layout { display: block; margin: 0; padding: 0; }
    .evix-paper { border: none; box-shadow: none; padding: 0; }
  }
</style>
</head>
<body>
  <header class="evix-topbar">
    <div class="evix-brand">EVI-X 2.0 · 交互式可溯源活论文（离线单文件）</div>
    <div class="evix-top-actions">
      <button type="button" class="evix-btn" id="btn-theme">切换深/浅阅读</button>
      <button type="button" class="evix-btn" onclick="window.print()">打印 / 另存 PDF</button>
    </div>
  </header>

  <div class="evix-layout">
    <nav class="evix-toc" aria-label="章节目录">
      <div class="evix-toc-head">章节与证据导航</div>
      <ul>${tocItems.join('')}</ul>
    </nav>

    <main class="evix-paper">
      ${coverHtml}
      <div class="evix-doc-head">
        <div class="evix-doc-kicker">全国大学生市场调查与分析大赛 · 实证研究报告</div>
        <h1>${escHtml(report.title || '实证调查与统计分析报告')}</h1>
        ${report.subtitle ? `<p class="evix-doc-sub">${escHtml(report.subtitle)}</p>` : ''}
        <div class="evix-doc-meta">
          <span>锁定实证模型：${results.length} 项</span>
          <span>三线表：${tblCounter} 张</span>
          <span>统计插图：${figCounter} 幅</span>
          <span>参考文献：${refs.length} 篇</span>
          <span>盲审落款：匿名评审赛队</span>
        </div>
      </div>
      ${sectionHtmlList.join('\n')}
    </main>
  </div>

  <aside class="evix-drawer" id="receipt-drawer" aria-label="SHA-256 证据溯源抽屉">
    <div class="evix-drawer-head">
      <strong>🔒 实证证据溯源回执</strong>
      <button type="button" class="evix-btn" id="btn-close-drawer">关闭</button>
    </div>
    <div class="evix-drawer-body" id="receipt-body"></div>
  </aside>

  <div class="evix-lightbox" id="fig-lightbox">
    <div class="evix-lightbox-inner" id="lightbox-inner"></div>
  </div>

  <script>
    const LEDGER = ${receiptLedgerJson};
    const drawer = document.getElementById('receipt-drawer');
    const drawerBody = document.getElementById('receipt-body');
    document.getElementById('btn-close-drawer').onclick = () => drawer.classList.remove('open');
    document.getElementById('btn-theme').onclick = () => {
      const root = document.documentElement;
      root.setAttribute('data-theme', root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
    };
    document.querySelectorAll('[data-receipt-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = LEDGER[btn.getAttribute('data-receipt-id')];
        if (!item) return;
        const metricsHtml = (item.metrics || []).map(m =>
          '<div class="evix-metric-item"><div style="font-size:11px;color:var(--muted)">' + m.label + '</div><div style="font-weight:700;font-family:monospace">' + (m.value === null ? '—' : m.value) + '</div></div>'
        ).join('');
        drawerBody.innerHTML =
          '<h3 style="margin:0;font-size:15px">' + item.title + '</h3>' +
          '<div style="font-size:12px;color:var(--muted)">方法：' + item.method + ' · n = ' + item.n + '/' + item.total + ' · 来源：' + (item.sourceName || '调研数据') + '</div>' +
          '<div class="evix-hash-box"><strong>SHA-256：</strong>' + item.resultHash + '</div>' +
          '<div class="evix-metric-grid">' + metricsHtml + '</div>' +
          (item.interpretation ? '<div style="line-height:1.6"><strong>统计解读：</strong>' + item.interpretation + '</div>' : '');
        drawer.classList.add('open');
      });
    });
    const lb = document.getElementById('fig-lightbox');
    const lbInner = document.getElementById('lightbox-inner');
    lb.onclick = () => lb.classList.remove('open');
    document.querySelectorAll('[data-zoomable="1"]').forEach(el => {
      el.addEventListener('click', () => {
        lbInner.innerHTML = el.outerHTML;
        lb.classList.add('open');
      });
    });
  </script>
</body>
</html>`;
}

export async function fetchAndBuildPolicyBriefHtml(
  report: EditorContent,
  options?: { backendOrigin?: string; signal?: AbortSignal },
): Promise<{ html: string; markdown: string; headline: string }> {
  const {
    coverImage: _c,
    frameImage: _f,
    illustrations: _ill,
    latex: _tex,
    ...compactReport
  } = report;
  void _c; void _f; void _ill; void _tex;

  const origin = (options?.backendOrigin ?? '').replace(/\/+$/, '');
  const res = await fetch(`${origin}/api/reports/policy-brief`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ report: compactReport }),
    signal: options?.signal,
  });
  if (!res.ok) {
    throw new Error(`政企内参接口返回 ${res.status}`);
  }
  const data = (await res.json()) as {
    headline?: string;
    markdown?: string;
    highlights?: string[];
    keyMetrics?: Array<{ label: string; value: string }>;
  };

  const headline = data.headline || `${report.title} · 政企决策两页内参`;
  const markdown = data.markdown || '';
  const primaryHex = report.figurePalette?.primary ?? '#8A3449';

  const bodyBlocks = markdown
    .split(/\r?\n\s*\r?\n/u)
    .map(b => b.trim())
    .filter(Boolean)
    .map(block => {
      if (block.startsWith('### ')) return `<h3>${escHtml(block.slice(4))}</h3>`;
      if (block.startsWith('## ')) return `<h2>${escHtml(block.slice(3))}</h2>`;
      if (block.startsWith('# ')) return '';
      if (block.split('\n').every(l => l.trim().startsWith('- ') || l.trim().startsWith('* '))) {
        const lis = block
          .split('\n')
          .map(l => `<li>${escHtml(l.trim().slice(2))}</li>`)
          .join('');
        return `<ul>${lis}</ul>`;
      }
      return `<p>${escHtml(block)}</p>`;
    })
    .filter(Boolean)
    .join('\n');

  const kpiCards = (data.keyMetrics ?? [])
    .slice(0, 6)
    .map(
      m =>
        `<div class="kpi"><div class="kpi-label">${escHtml(m.label)}</div><div class="kpi-val">${escHtml(m.value)}</div></div>`,
    )
    .join('');

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${escHtml(headline)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  body { margin: 0; background: #F5F3EE; color: #1E293B; font-family: "Noto Serif SC", "SimSun", serif; font-size: 13.5px; line-height: 1.72; }
  .sheet { max-width: 820px; margin: 24px auto; background: #FFF; padding: 36px 44px; border-top: 5px solid ${primaryHex}; box-shadow: 0 12px 32px rgba(15,23,42,0.08); }
  .kicker { font-size: 11px; font-weight: 700; letter-spacing: 0.14em; color: ${primaryHex}; text-transform: uppercase; font-family: system-ui, sans-serif; }
  h1 { margin: 6px 0 14px; font-size: 22px; line-height: 1.35; border-bottom: 1px solid #CBD5E1; padding-bottom: 12px; }
  .kpi-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 16px 0 20px; font-family: system-ui, sans-serif; }
  .kpi { padding: 10px 12px; border: 1px solid #E2E8F0; border-left: 3px solid ${primaryHex}; border-radius: 6px; }
  .kpi-label { font-size: 11px; color: #64748B; }
  .kpi-val { font-size: 15px; font-weight: 700; color: #0F172A; margin-top: 2px; }
  h2 { font-size: 15.5px; color: ${primaryHex}; margin: 18px 0 8px; }
  h3 { font-size: 14px; color: #0F172A; margin: 12px 0 6px; }
  p { margin: 0 0 9px; text-align: justify; }
  ul { margin: 6px 0 12px; padding-left: 20px; }
  @media print { body { background: #fff; } .sheet { margin: 0; box-shadow: none; padding: 0; } }
</style>
</head>
<body>
  <article class="sheet">
    <div class="kicker">EXECUTIVE POLICY BRIEF · 政企两页实证决策内参</div>
    <h1>${escHtml(headline)}</h1>
    ${kpiCards ? `<div class="kpi-row">${kpiCards}</div>` : ''}
    ${bodyBlocks}
  </article>
</body>
</html>`;

  return { html, markdown, headline };
}
