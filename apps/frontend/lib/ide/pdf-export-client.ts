/**
 * One-click XeLaTeX PDF compiler & self-contained LaTeX source bundle builder for the IDE.
 *
 * - Compiles real A4 PDFs via stateless `POST /api/reports/compile-pdf` (using local MiKTeX xelatex),
 *   automatically rasterizing local SVG exhibits via `browserSvgToPng` and passing Python 180 DPI
 *   `SectionIllustration/v1` PNGs, zero-text editorial `coverImage`, and transparent `frameImage`.
 * - Exports self-contained `.zip` LaTeX packages containing `main.tex`, `cover-image.png`,
 *   `frame-image.png`, `exhibit-0..N.png`, and one-click `compile.ps1` / `compile.sh` scripts.
 */
import type { EditorContent } from '../editor-model.ts';
import {
  generateLatexBody,
  latexCompileInput,
  latexReportHash,
  previewLatexSource,
} from '../latex-report.ts';
import { browserSvgToPng, latexCompilePayload, latexImages } from '../latex-images.ts';
import { coverImageFile, FRAME_IMAGE_FILE } from '../page-art.ts';
import { pageArtBytes } from '../page-art-schema.ts';

export interface CompiledPdfResult {
  pdfBlob: Blob;
  pdfBlobUrl: string;
  filename: string;
  byteSize: number;
  diagnostics: Array<{ severity: string; line?: number | null; message: string }>;
  texSource: string;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function ensureLatexBody(report: EditorContent): Promise<EditorContent> {
  if (report.latex?.body?.trim()) return report;
  const body = generateLatexBody(report);
  const reportHash = await latexReportHash(report);
  return { ...report, latex: { version: 1, body, reportHash } };
}

export async function compileFinalPdfViaBackend(
  report: EditorContent,
  options?: { backendOrigin?: string; signal?: AbortSignal },
): Promise<CompiledPdfResult> {
  const { fileName } = await import('../editor-export.ts');
  const withTex = await ensureLatexBody(report);
  const compileIn = latexCompileInput(withTex);
  const images = await latexImages(withTex, compileIn, browserSvgToPng);
  const payload = latexCompilePayload(compileIn, images);

  const origin = (options?.backendOrigin ?? '').replace(/\/+$/, '');
  const res = await fetch(`${origin}/api/reports/compile-pdf`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(payload),
    signal: options?.signal,
  });

  if (!res.ok) {
    let errMsg = `排版编译接口返回 ${res.status}，请稍后重试。`;
    try {
      const errJson = (await res.json()) as { error?: { message?: string }; detail?: string };
      errMsg = errJson?.error?.message || errJson?.detail || errMsg;
    } catch {
      // keep fallback message
    }
    throw new Error(errMsg);
  }

  const data = (await res.json()) as {
    status: string;
    pdfBase64?: string | null;
    source?: string;
    diagnostics?: Array<{ severity: string; line?: number | null; message: string }>;
  };

  if (data.status !== 'compiled' || !data.pdfBase64) {
    const firstDiag = data.diagnostics?.[0]?.message;
    throw new Error(firstDiag || 'XeLaTeX 编译未产出 PDF，请先导出完整 LaTeX 源码包排查细节。');
  }

  const pdfBytes = base64ToUint8Array(data.pdfBase64);
  const pdfBlob = new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
  const pdfBlobUrl = URL.createObjectURL(pdfBlob);
  const safe = fileName(report.title || '实证研究报告');

  return {
    pdfBlob,
    pdfBlobUrl,
    filename: `${safe}_印刷终稿.pdf`,
    byteSize: pdfBytes.length,
    diagnostics: data.diagnostics ?? [],
    texSource: data.source ?? '',
  };
}

export async function buildSelfContainedLatexZip(
  report: EditorContent,
): Promise<{ blob: Blob; filename: string; imageCount: number }> {
  const [{ default: JSZip }, { fileName }] = await Promise.all([
    import('jszip'),
    import('../editor-export.ts'),
  ]);
  const withTex = await ensureLatexBody(report);
  const compileIn = latexCompileInput(withTex);
  const images = await latexImages(withTex, compileIn, browserSvgToPng);
  const compiled = previewLatexSource({ ...compileIn, images });
  if (compiled.error || !compiled.source) {
    throw new Error(compiled.error || '无法生成完整 LaTeX 源码，请核对图表引用。');
  }

  const zip = new JSZip();
  const safe = fileName(report.title || '研究报告');
  zip.file('main.tex', compiled.source);

  if (compileIn.coverImage) {
    zip.file(coverImageFile(compileIn.coverImage), pageArtBytes(compileIn.coverImage));
  }
  if (compileIn.frameImage) {
    zip.file(FRAME_IMAGE_FILE, pageArtBytes(compileIn.frameImage));
  }
  images.forEach((img, idx) => {
    zip.file(`exhibit-${idx}.png`, base64ToUint8Array(img.data));
  });

  zip.file(
    'compile.ps1',
    [
      '$ErrorActionPreference = "Stop"',
      'xelatex -interaction=nonstopmode main.tex',
      'xelatex -interaction=nonstopmode main.tex',
      'Write-Output "Compiled main.pdf successfully."',
      '',
    ].join('\n'),
  );
  zip.file(
    'compile.sh',
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'xelatex -interaction=nonstopmode main.tex',
      'xelatex -interaction=nonstopmode main.tex',
      'echo "Compiled main.pdf successfully."',
      '',
    ].join('\n'),
  );
  zip.file(
    'README_COMPILE.md',
    [
      `# ${report.title || '实证研究报告'} · 完整可编译 XeLaTeX 工程包`,
      '',
      '本压缩包已完整内嵌 `main.tex`、封面底图、透明 A4 页框与全部高清统计插图 (`exhibit-0..N.png`)：',
      '- **Windows (MiKTeX / TeX Live)**: 运行 `.\\compile.ps1` 或执行两遍 `xelatex main.tex`；',
      '- **macOS / Linux / Overleaf**: 上传整包至 Overleaf 并将 Compiler 设为 `XeLaTeX` 即可直接编译成稿。',
      '',
    ].join('\n'),
  );

  const blob = await zip.generateAsync({ type: 'blob' });
  return {
    blob,
    filename: `${safe}_完整LaTeX工程包.zip`,
    imageCount: images.length,
  };
}
