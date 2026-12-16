import assert from 'node:assert/strict';
import test from 'node:test';

import { createEditorContent, sectionProseText } from '../lib/editor-model.ts';
import {
  applySafeFileRename,
  EVIX_ASSET_DRAG_MIME,
  extractDroppedChatAttachments,
  reorderChatAttachments,
  serializeEvixDragAsset,
} from '../lib/agent/chat-attachments.ts';
import {
  AWARD_CORPUS_ARCHETYPES,
  forgeNationalAwardSkeletonReport,
  matchAwardArchetype,
} from '../lib/ide/award-corpus-skeletons.ts';
import {
  clearSpillStoreForTests,
  fetchSpillPage,
  getSpillDescriptor,
  putLocalSpillTable,
  registerBackendSpillRef,
  sha256HexSync,
} from '../lib/ide/browser-spill-store.ts';
import { runIdeAgentWorkflow } from '../lib/ide/ide-agent-runner.ts';
import { buildCommandPaletteItems, filterCommandPaletteItems } from '../lib/ide/ide-commands.ts';
import {
  applyWorkspaceFilesToSnapshot,
  LocalFolderSyncController,
  serializeSnapshotToWorkspaceFiles,
  WORKSPACE_SYNC_PATHS,
} from '../lib/ide/local-folder-sync.ts';
import {
  buildPinnedEntryDragPayload,
  findPinnedShelfEntry,
  IDE_ARTIFACT_SHELF_PATH,
  IDE_LIBRARY_PATHS,
  IDE_PINNED_LIBRARY_ENTRIES,
  projectToVirtualTree,
  resolveLibrarySubTabFromPath,
  VIRTUAL_FILE_PATHS,
} from '../lib/ide/project-fs.ts';
import { createInitialTabsState, openTab } from '../lib/ide/workspace-tabs.ts';
import { newQuestion, newQuestionnaire } from '../lib/questionnaire.ts';
import { auditNarrativeCoherence, benchmarkReport } from '../lib/report-benchmark.ts';
import { parseSurveyCsv } from '../lib/survey-analysis.ts';

function createMockDirectoryHandle(name = 'evix-local-study') {
  const dirs = new Map();
  const files = new Map();
  let totalWrites = 0;

  const makeDir = (dirName, prefix = '') => {
    const subDirs = new Map();
    const subFiles = new Map();
    dirs.set(prefix || '.', { subDirs, subFiles });

    return {
      kind: 'directory',
      name: dirName,
      async getDirectoryHandle(childName, options) {
        const childPrefix = prefix ? `${prefix}/${childName}` : childName;
        if (!subDirs.has(childName)) {
          if (!options?.create) {
            const err = new Error(`Directory not found: ${childPrefix}`);
            err.name = 'NotFoundError';
            throw err;
          }
          subDirs.set(childName, makeDir(childName, childPrefix));
        }
        return subDirs.get(childName);
      },
      async getFileHandle(fileName, options) {
        const relPath = prefix ? `${prefix}/${fileName}` : fileName;
        if (!subFiles.has(fileName)) {
          if (!options?.create) {
            const err = new Error(`File not found: ${relPath}`);
            err.name = 'NotFoundError';
            throw err;
          }
          files.set(relPath, '');
          subFiles.set(fileName, {
            kind: 'file',
            name: fileName,
            async getFile() {
              const content = files.get(relPath) ?? '';
              return {
                size: Buffer.byteLength(content, 'utf8'),
                async text() {
                  return content;
                },
              };
            },
            async createWritable() {
              let nextBuf = '';
              return {
                async write(chunk) {
                  nextBuf += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
                },
                async close() {
                  totalWrites += 1;
                  files.set(relPath, nextBuf);
                },
              };
            },
          });
        }
        return subFiles.get(fileName);
      },
    };
  };

  const root = makeDir(name, '');
  return {
    root,
    files,
    getTotalWrites: () => totalWrites,
    externalEdit(relPath, nextContent) {
      files.set(relPath, nextContent);
    },
  };
}

function buildSampleCsv() {
  return [
    '序号,所用时间,渠道,服务清晰,操作便利,价格透明,注意力请选4,总体满意',
    '1,180,校园,5,5,4,4,5',
    '2,195,社区,4,4,4,4,4',
    '3,210,校园,3,4,3,4,4',
    '4,165,社区,2,3,2,4,2',
    '5,240,校园,5,4,5,4,5',
    '6,155,社区,4,3,4,4,4',
    '7,175,校园,2,2,3,4,2',
    '8,220,社区,5,5,5,4,5',
    '9,190,校园,3,3,4,4,3',
    '10,205,社区,4,5,4,4,4',
    '11,170,校园,1,2,2,4,1',
    '12,230,社区,4,4,3,4,4',
    '13,185,校园,3,4,4,4,4',
    '14,198,社区,5,4,4,4,5',
    '15,160,校园,2,3,3,4,3',
    '16,11,校园,5,5,5,1,5',
  ].join('\n');
}

function makeRichSnapshot() {
  const report = createEditorContent();
  report.title = '城市社区嵌入式助餐服务满意度研究';
  report.subtitle = '基于多阶段抽样数据的实证调查';
  report.report.push({
    id: 'appendix-codebook',
    title: '附录一 变量编码与清洗台账',
    body: '本附录记录全部问卷题项编码口径与缺失值定义。',
    source: '课题组整理',
  });
  const design = newQuestionnaire();
  design.title = '社区助餐体验问卷';
  design.questions = [
    {
      ...newQuestion('q1-channel', 'Q1'),
      text: '您最常前往的助餐点类型是？',
      type: 'single',
      choices: [
        { code: '1', label: '社区长者食堂' },
        { code: '2', label: '街道中心助餐点' },
      ],
    },
  ];
  const table = parseSurveyCsv('渠道,满意度,备注\n"社区,东区",5,"干净""卫生"\n校园,4,正常\n');
  return {
    projectTitle: report.title,
    report,
    design,
    dataset: {
      name: 'elder_dining.csv',
      sourceHash: 'c'.repeat(64),
      kind: 'user_provided',
      table,
      missingCodes: ['99'],
      lineage: ['原始导入 2 份'],
    },
    customNames: {
      [VIRTUAL_FILE_PATHS.report]: '助餐研究正本.doc',
    },
  };
}

test('browser-spill-store: NIST SHA-256 parity, deterministic spill:// URIs, local filtering/pagination, and backend /api/ide/spills fetch', async () => {
  clearSpillStoreForTests();

  assert.equal(
    sha256HexSync('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );

  const rows = Array.from({ length: 32 }, (_, idx) => [
    idx + 1,
    idx % 2 === 0 ? `满意度指标_${idx + 1}` : `渠道特征_${idx + 1}`,
    Number((3.2 + (idx % 5) * 0.31).toFixed(2)),
  ]);

  const desc1 = putLocalSpillTable({
    title: '全变量分布与偏态核查详表',
    toolName: 'profile_variables_full',
    snapshotId: 'snap-local-01',
    headers: ['序号', '变量名称', '均值'],
    rows,
    summary: '共归档 32 个变量的分布特征。',
  });
  const desc2 = putLocalSpillTable({
    title: '全变量分布与偏态核查详表',
    toolName: 'profile_variables_full',
    snapshotId: 'snap-local-01',
    headers: ['序号', '变量名称', '均值'],
    rows,
    summary: '共归档 32 个变量的分布特征。',
  });

  assert.match(desc1.uri, /^spill:\/\/sha256-[0-9a-f]{16}$/u);
  assert.equal(desc1.uri, desc2.uri, 'Identical table content must produce deterministic spill URI');
  assert.equal(desc1.totalRows, 32);
  assert.equal(getSpillDescriptor(desc1.uri)?.snapshotId, 'snap-local-01');

  const page1 = await fetchSpillPage(desc1.uri, { rowOffset: 0, rowLimit: 10 });
  assert.equal(page1.rows.length, 10);
  assert.equal(page1.totalRows, 32);
  assert.equal(page1.hasMore, true);

  const page4 = await fetchSpillPage(desc1.uri, { rowOffset: 30, rowLimit: 10 });
  assert.equal(page4.rows.length, 2);
  assert.equal(page4.hasMore, false);

  const filtered = await fetchSpillPage(desc1.uri, {
    rowOffset: 0,
    rowLimit: 25,
    filterQuery: '满意度指标',
  });
  assert.equal(filtered.totalRows, 16);
  assert.ok(filtered.rows.every(r => String(r[1]).includes('满意度指标')));

  // Test backend spill registration + paginated GET /api/ide/spills
  const backendUri = 'spill://sha256-feedfacecafebeef';
  registerBackendSpillRef({
    uri: backendUri,
    title: '后端多元回归共线性详表',
    toolName: 'ols_diagnostics',
    snapshotId: 'snap-be-99',
    totalRows: 60,
    byteLength: 4200,
    source: 'backend',
  });

  const prevFetch = globalThis.fetch;
  let capturedUrl = '';
  try {
    globalThis.fetch = async input => {
      capturedUrl = String(input);
      return new Response(
        JSON.stringify({
          title: '后端多元回归共线性详表',
          snapshot_id: 'snap-be-99',
          headers: ['自变量', '回归系数 B', 'VIF'],
          rows: [
            ['服务清晰', 0.412, 1.38],
            ['价格透明', 0.295, 1.24],
          ],
          total_rows: 60,
          has_more: true,
          summary: '后端归档回归诊断表',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const bePage = await fetchSpillPage(backendUri, { rowOffset: 10, rowLimit: 2 });
    assert.equal(
      capturedUrl,
      `/api/ide/spills?spill_uri=${encodeURIComponent(backendUri)}&row_offset=10&row_limit=2`,
    );
    assert.equal(bePage.snapshotId, 'snap-be-99');
    assert.equal(bePage.totalRows, 60);
    assert.equal(bePage.hasMore, true);
    assert.equal(bePage.rows.length, 2);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('ide-agent-runner: local Harness v2 archives full variable & regression spill tables, and signed-in mode streams POST /api/ide/harness-stream with seamless fallback', async () => {
  clearSpillStoreForTests();
  const baseSnapshot = {
    projectTitle: '社区便民服务满意度调查',
    report: createEditorContent(),
    design: null,
    dataset: null,
  };

  // 1. Guest / local mode produces local-harness-v2 telemetry with real clickable spill:// tables
  const localRes = await runIdeAgentWorkflow({
    prompt: '@全流程成稿 请完成清洗、统计建模并生成报告候选稿',
    snapshot: baseSnapshot,
    files: [{ name: 'community_survey.csv', text: buildSampleCsv() }],
  });

  assert.ok(localRes.harnessTelemetry, 'Must attach harnessTelemetry on dataset workflow');
  assert.equal(localRes.harnessTelemetry.engine, 'local-harness-v2');
  assert.equal(localRes.harnessTelemetry.prefixCachePreserved, true);
  assert.equal(localRes.harnessTelemetry.receiptAuditPassed, true);
  assert.ok(localRes.harnessTelemetry.snapshotIds.length >= 6);
  assert.equal(localRes.harnessTelemetry.spillRefs.length, 2);

  for (const ref of localRes.harnessTelemetry.spillRefs) {
    assert.match(ref.uri, /^spill:\/\/sha256-[0-9a-f]{16}$/u);
    const page = await fetchSpillPage(ref.uri, { rowOffset: 0, rowLimit: 25 });
    assert.ok(page.headers.length >= 5);
    assert.ok(page.rows.length >= 4);
  }

  // 2. Signed-in mode streams SSE frames live from POST /api/ide/harness-stream
  const prevFetch = globalThis.fetch;
  let capturedMethod = '';
  let capturedCsrf = '';
  let capturedBody = null;
  const liveProgress = [];

  try {
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url === '/api/ide/harness-stream') {
        capturedMethod = init?.method ?? '';
        capturedCsrf = (init?.headers && init.headers['X-CSRF-Token']) || '';
        capturedBody = JSON.parse(String(init?.body ?? '{}'));

        const encoder = new TextEncoder();
        const frames = [
          'event: step_progress\ndata: {"stepIndex":1,"totalSteps":5,"label":"云端读取调查数据","detail":"核验字段编码","status":"running"}\n\n',
          'event: ptc_subcall\ndata: {"toolName":"ols_check","label":"执行多元回归共线性检验","detail":"VIF < 2.1","snapshotId":"snap_be_01"}\n\n',
          'event: spill_archived\ndata: {"uri":"spill://sha256-1122334455667788","title":"云端异质性分组回归详表","toolName":"heterogeneity_ols","snapshotId":"snap_be_02","totalRows":42,"byteLength":5120}\n\n',
          'event: completed\ndata: {"ptcSubCallCount":7,"snapshotIds":["snap_be_01","snap_be_02"],"recommendations":["针对社区老年受访群体增设线下引导专席并按月复测满意度"],"summary":"云端单轮条件编排已完成全部稳健性核验。"}\n\n',
        ];

        const stream = new ReadableStream({
          start(controller) {
            for (const chunk of frames) {
              controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const streamedRes = await runIdeAgentWorkflow({
      prompt: '@全流程成稿 请结合云端核验生成报告',
      snapshot: baseSnapshot,
      files: [{ name: 'community_survey.csv', text: buildSampleCsv() }],
      projectId: 'proj_cloud_1',
      isSignedIn: true,
      canCallBackendHarness: true,
      csrfToken: 'csrf_tok_abc',
      onProgress: step => liveProgress.push({ ...step }),
    });

    assert.equal(capturedMethod, 'POST');
    assert.equal(capturedCsrf, 'csrf_tok_abc');
    assert.ok(capturedBody.csvText.includes('服务清晰'));
    assert.ok(
      liveProgress.some(p => p.label.includes('多元回归共线性检验')),
      'Live SSE ptc_subcall must trigger onProgress immediately',
    );
    assert.equal(streamedRes.harnessTelemetry?.engine, 'backend-harness-v2');
    assert.ok(streamedRes.harnessTelemetry.snapshotIds.includes('snap_be_01'));
    assert.ok(
      streamedRes.harnessTelemetry.spillRefs.some(r => r.uri === 'spill://sha256-1122334455667788'),
      'Backend spill_archived ref must be registered and surfaced in harnessTelemetry',
    );
    assert.equal(getSpillDescriptor('spill://sha256-1122334455667788')?.totalRows, 42);
    assert.ok(streamedRes.assistantSummary.includes('云端单轮条件编排已完成全部稳健性核验'));
    const actionSec = streamedRes.candidate?.report.report.find(s => /发现与行动建议|对策与研究边界/u.test(s.title));
    assert.ok(actionSec?.body.includes('线下引导专席'));

    // 3. Seamless fallback when /api/ide/harness-stream returns 401
    globalThis.fetch = async () => new Response('Unauthorized', { status: 401 });
    const fallbackRes = await runIdeAgentWorkflow({
      prompt: '@全流程成稿',
      snapshot: baseSnapshot,
      files: [{ name: 'community_survey.csv', text: buildSampleCsv() }],
      isSignedIn: true,
      canCallBackendHarness: true,
    });
    assert.equal(fallbackRes.harnessTelemetry?.engine, 'local-harness-v2');
    assert.ok(fallbackRes.candidate);
    assert.equal(fallbackRes.harnessTelemetry?.spillRefs.length, 2);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('local-folder-sync: pure-LF 5-folder serialization, evix-section round-trip, zero disk churn, and external VS Code edit pull', async () => {
  const initial = makeRichSnapshot();
  const files = serializeSnapshotToWorkspaceFiles(initial);

  const expectedPaths = [
    WORKSPACE_SYNC_PATHS.manifest,
    WORKSPACE_SYNC_PATHS.references,
    WORKSPACE_SYNC_PATHS.questionnaire,
    WORKSPACE_SYNC_PATHS.samplingPlan,
    WORKSPACE_SYNC_PATHS.dataset,
    WORKSPACE_SYNC_PATHS.models,
    WORKSPACE_SYNC_PATHS.findings,
    WORKSPACE_SYNC_PATHS.report,
    WORKSPACE_SYNC_PATHS.appendices,
    WORKSPACE_SYNC_PATHS.latex,
    WORKSPACE_SYNC_PATHS.slides,
  ];

  for (const relPath of expectedPaths) {
    assert.ok(typeof files[relPath] === 'string' && files[relPath].length > 0, `Missing ${relPath}`);
    assert.equal(files[relPath].includes('\r'), false, `${relPath} must enforce pure LF (\\n)`);
  }

  assert.match(files[WORKSPACE_SYNC_PATHS.report], /<!-- evix-section: section-1 -->\n## 摘要/u);
  assert.match(
    files[WORKSPACE_SYNC_PATHS.appendices],
    /<!-- evix-section: appendix-codebook -->\n## 附录一 变量编码与清洗台账/u,
  );
  assert.match(files[WORKSPACE_SYNC_PATHS.dataset], /"社区,东区",5,"干净""卫生"/u);

  // Round-trip identical files reports zero changedPaths
  const noopApplied = applyWorkspaceFilesToSnapshot(files, initial);
  assert.deepEqual(noopApplied.changedPaths, []);

  // Controller two-way sync against mock FileSystemDirectoryHandleLike
  const mockFs = createMockDirectoryHandle('evix-vscode-project');
  const controller = new LocalFolderSyncController();
  controller.attach(mockFs.root);

  assert.equal(controller.isMounted, true);
  assert.equal(controller.directoryName, 'evix-vscode-project');

  const firstWrite = await controller.writeAll(initial);
  assert.equal(firstWrite.writtenCount, 11);
  assert.equal(mockFs.getTotalWrites(), 11);

  // Re-flushing unchanged snapshot writes 0 files
  const secondWrite = await controller.writeAll(initial);
  assert.equal(secondWrite.writtenCount, 0);
  assert.equal(mockFs.getTotalWrites(), 11);

  // Immediate pull after our own write triggers zero self-echo
  const echoCheck = await controller.pullExternalChanges(initial);
  assert.equal(echoCheck.changed, false);
  assert.deepEqual(echoCheck.changedFiles, []);

  // Simulate desktop VS Code editing report.md (with CRLF) and main.tex
  const editedReportMd = files[WORKSPACE_SYNC_PATHS.report]
    .replace(
      '城市社区嵌入式助餐服务满意度研究',
      '城市社区嵌入式老年助餐可持续运营研究',
    )
    .replace(
      /<!-- evix-section: section-1 -->\n## 摘要\n\n[\s\S]*?(?=\n\n<!-- evix-section:)/u,
      '<!-- evix-section: section-1 -->\r\n## 摘要\r\n\r\n这是在桌面 VS Code 中直接修改并保存的最新摘要正文。',
    );
  mockFs.externalEdit(WORKSPACE_SYNC_PATHS.report, editedReportMd);
  mockFs.externalEdit(
    WORKSPACE_SYNC_PATHS.latex,
    '\\section{摘要}\r\n桌面编辑器同步更新的 CTeX 排版内容。\r\n',
  );

  const pulled = await controller.pullExternalChanges(initial);
  assert.equal(pulled.changed, true);
  assert.deepEqual(
    pulled.changedFiles.sort(),
    [WORKSPACE_SYNC_PATHS.latex, WORKSPACE_SYNC_PATHS.report].sort(),
  );
  assert.equal(pulled.nextSnapshot.projectTitle, '城市社区嵌入式老年助餐可持续运营研究');
  assert.equal(pulled.nextSnapshot.report.title, '城市社区嵌入式老年助餐可持续运营研究');
  assert.equal(
    pulled.nextSnapshot.report.report[0].body,
    '这是在桌面 VS Code 中直接修改并保存的最新摘要正文。',
  );
  assert.ok(pulled.nextSnapshot.report.latex?.body.includes('桌面编辑器同步更新的 CTeX 排版内容'));

  // Subsequent poll without new external edits stays quiet (zero ping-pong)
  await controller.writeAll(pulled.nextSnapshot);
  const quietPoll = await controller.pullExternalChanges(pulled.nextSnapshot);
  assert.equal(quietPoll.changed, false);

  // Command palette includes local folder mount & sync commands
  const tree = projectToVirtualTree(pulled.nextSnapshot);
  const paletteItems = buildCommandPaletteItems(tree.files, pulled.nextSnapshot.report.report);
  const localCmds = filterCommandPaletteItems(paletteItems, '> 本地目录');
  assert.ok(localCmds.some(item => item.action === 'mount-local-folder'));
  assert.ok(localCmds.some(item => item.action === 'sync-local-folder'));
});

test('crown-jewel library hub, artifact shelf tabs, command palette shortcuts, and EVIX drag-to-chat attachment rename/reorder integration', async () => {
  // 1. All 6 crown-jewel library paths + artifact shelf path resolve cleanly
  assert.equal(IDE_PINNED_LIBRARY_ENTRIES.length, 7);
  assert.equal(resolveLibrarySubTabFromPath(IDE_LIBRARY_PATHS.cases), 'cases');
  assert.equal(resolveLibrarySubTabFromPath(IDE_LIBRARY_PATHS.resources), 'resources');
  assert.equal(resolveLibrarySubTabFromPath(IDE_LIBRARY_PATHS.rules), 'rules');
  assert.equal(resolveLibrarySubTabFromPath(IDE_LIBRARY_PATHS.canvas), 'canvas');
  assert.equal(resolveLibrarySubTabFromPath(IDE_LIBRARY_PATHS.silicon), 'silicon');
  assert.equal(resolveLibrarySubTabFromPath(IDE_LIBRARY_PATHS.exam), 'exam');
  assert.equal(resolveLibrarySubTabFromPath('__ide__/library/unknown'), 'cases');

  const shelfEntry = findPinnedShelfEntry(IDE_ARTIFACT_SHELF_PATH);
  assert.ok(shelfEntry);
  assert.equal(shelfEntry.kind, 'artifact-shelf');
  assert.equal(shelfEntry.explorerVisible, true);

  const explorerVisibleEntries = IDE_PINNED_LIBRARY_ENTRIES.filter(e => e.explorerVisible);
  assert.equal(explorerVisibleEntries.length, 5);

  // 2. Opening library & artifact-shelf tabs in primary & split secondary editor groups
  let tabs = createInitialTabsState();
  tabs = openTab(
    tabs,
    { path: VIRTUAL_FILE_PATHS.report, name: 'report.doc', kind: 'report' },
    { pin: true },
  );
  tabs = openTab(
    tabs,
    {
      path: IDE_LIBRARY_PATHS.resources,
      name: '图表·三线表·县域图鉴库',
      kind: 'library',
      badge: '图鉴库',
    },
    { pin: true, group: 'secondary' },
  );
  assert.equal(tabs.splitOpen, true);
  assert.equal(tabs.secondary.activePath, IDE_LIBRARY_PATHS.resources);
  assert.equal(tabs.secondary.tabs[0].kind, 'library');

  tabs = openTab(
    tabs,
    {
      path: IDE_ARTIFACT_SHELF_PATH,
      name: '项目产出物与素材架',
      kind: 'artifact-shelf',
      badge: '素材架',
    },
    { pin: true, group: 'primary' },
  );
  assert.equal(tabs.primary.activePath, IDE_ARTIFACT_SHELF_PATH);
  assert.equal(tabs.primary.tabs.some(t => t.kind === 'artifact-shelf'), true);

  // 3. Command palette surfaces all 7 library & artifact-shelf actions
  const snap = makeRichSnapshot();
  const tree = projectToVirtualTree(snap);
  const palette = buildCommandPaletteItems(tree.files, snap.report.report);
  const expectedActions = [
    'open-library-cases',
    'open-library-resources',
    'open-library-rules',
    'open-library-canvas',
    'open-library-silicon',
    'open-library-exam',
    'open-artifact-shelf',
  ];
  for (const act of expectedActions) {
    assert.ok(
      palette.some(item => item.action === act),
      `Missing Command Palette action: ${act}`,
    );
  }
  assert.ok(
    filterCommandPaletteItems(palette, '> 县域').some(i => i.action === 'open-library-resources'),
  );
  assert.ok(
    filterCommandPaletteItems(palette, '> 素材架').some(i => i.action === 'open-artifact-shelf'),
  );

  // 4. Dragging pinned library / ResourceLibrary / ArtifactShelf cards onto chat extracts ThreadAttachments ready for click/F2 rename & reorder
  const makeFakeDt = () => {
    const map = new Map();
    return {
      types: [],
      files: [],
      setData(type, val) {
        map.set(type, val);
        if (!this.types.includes(type)) this.types.push(type);
      },
      getData(type) {
        return map.get(type) ?? '';
      },
    };
  };

  const dt1 = makeFakeDt();
  const resourcesEntry = findPinnedShelfEntry(IDE_LIBRARY_PATHS.resources);
  assert.ok(resourcesEntry);
  serializeEvixDragAsset(dt1, buildPinnedEntryDragPayload(resourcesEntry));
  assert.ok(dt1.types.includes(EVIX_ASSET_DRAG_MIME));

  const dt2 = makeFakeDt();
  serializeEvixDragAsset(dt2, {
    name: '义乌县域商贸风物卡.svg',
    category: 'chart',
    mime: 'image/svg+xml',
    origin: '中国县域风物志',
    artifactId: '330782',
  });

  const [att1] = await extractDroppedChatAttachments(dt1);
  const [att2] = await extractDroppedChatAttachments(dt2);
  assert.ok(att1 && att2);
  assert.equal(att1.artifactId, IDE_LIBRARY_PATHS.resources);
  assert.equal(att2.name, '义乌县域商贸风物卡.svg');

  // Inline rename preserves extension & strips forbidden brackets
  const renamedName = applySafeFileRename(att2.name, '【国赛插图】浙江义乌调研背景图');
  assert.equal(renamedName, '国赛插图浙江义乌调研背景图.svg');

  const reordered = reorderChatAttachments([att1, { ...att2, name: renamedName }], att2.id, att1.id, false);
  assert.equal(reordered[0].name, '国赛插图浙江义乌调研背景图.svg');
  assert.equal(reordered[1].id, att1.id);
});

test('ide-agent-runner: zero-CSV @全流程成稿 invokes heavy buildRichDemoPack engine (43 sections, >=80 figures/tables, 100/100 benchmark score, real topic title) and weaves backend SSE recommendations', async () => {
  clearSpillStoreForTests();
  const emptySnapshot = {
    projectTitle: '我的市场调查研究',
    report: createEditorContent(),
    design: null,
    dataset: null,
  };

  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = async input => {
      if (String(input) === '/api/ide/harness-stream') {
        const encoder = new TextEncoder();
        const frames = [
          'event: ptc_subcall\ndata: {"toolName":"fit_linear_regression","label":"执行多元回归","detail":"HC3 稳健标准误","snapshotId":"snap_zero_csv_1"}\n\n',
          'event: completed\ndata: {"ptcSubCallCount":6,"snapshotIds":["snap_zero_csv_1"],"recommendations":[{"full_statement":"（1）实证断点锚点（快照 snap_zero_csv_1）：建议由街道民政科牵头优化独居长者送餐补贴档位。"}],"summary":"已完成云端条件编排检验。"}\n\n',
        ];
        return new Response(
          new ReadableStream({
            start(c) {
              for (const f of frames) c.enqueue(encoder.encode(f));
              c.close();
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    const res = await runIdeAgentWorkflow({
      prompt: '@全流程成稿 围绕“社区银发智慧助餐补贴响应与独居异质性”完成全流程调研成稿与统计检验',
      snapshot: emptySnapshot,
      isSignedIn: true,
      canCallBackendHarness: true,
    });

    assert.ok(res.candidate, 'Zero-CSV @全流程成稿 must stage a candidate snapshot');
    assert.ok(res.changeSet && res.changeSet.totalChanged >= 5, 'Must stage >=5 changed files');
    assert.notEqual(res.candidate.report.title, '我的市场调查研究', 'Must upgrade generic starter title to real research topic');
    assert.equal(res.candidate.report.report.length, 43, 'Must build full 43-section national-award structure');
    assert.equal(res.candidate.design?.questions.length, 32, 'Must build full 32-question skip-routed instrument');
    assert.ok((res.candidate.dataset?.table.rows.length ?? 0) >= 300, 'Must retain >=300 valid post-QC rows');

    const inlineExhibits = res.candidate.report.report.reduce(
      (sum, sec) => sum + (sec.blocks ?? []).filter(b => b.kind === 'chart' || b.kind === 'table').length,
      0,
    );
    const slideExhibits = res.candidate.report.slides.reduce(
      (sum, sl) => sum + (sl.objects ?? []).filter(o => o.kind === 'chart' || o.kind === 'table').length,
      0,
    );
    const totalExhibits =
      inlineExhibits + (res.candidate.report.figures?.length ?? 0) + slideExhibits;
    assert.ok(inlineExhibits >= 60, `Expected >=60 inline report exhibits, got ${inlineExhibits}`);
    assert.ok(totalExhibits >= 68, `Expected >=68 total workspace exhibits, got ${totalExhibits}`);

    const bench = benchmarkReport(res.candidate.report);
    const failedIds = bench.checks.filter(c => c.status === 'fail').map(c => c.id);
    assert.deepEqual(failedIds, [], `Expected zero failed benchmark checks, got: ${failedIds.join(', ')}`);
    assert.equal(bench.score, 100, `Expected 100/100 benchmark score, got ${bench.score}`);
    assert.equal(auditNarrativeCoherence(res.candidate.report).clean, true);

    const allProse = res.candidate.report.report.map(s => sectionProseText(s)).join('\n');
    assert.ok(allProse.includes('街道民政科'), 'Must weave backend full_statement recommendation into report');

    // Running @国赛范文骨架 on a 100/100 rich report MUST preserve 100/100 score and narrative coherence!
    const afterSkeleton = await runIdeAgentWorkflow({
      prompt: '@国赛范文骨架 请按“民生政策与异质性响应母型”做全文叙事校准',
      snapshot: res.candidate,
      isSignedIn: false,
    });
    const postReport = afterSkeleton.candidate?.report ?? res.candidate.report;
    const postBench = benchmarkReport(postReport);
    assert.equal(
      postBench.score,
      100,
      `Running @国赛范文骨架 on 100/100 rich report must keep 100/100 score (got ${postBench.score}; failed: ${postBench.checks.filter(c => c.status === 'fail').map(c => c.id).join(', ')})`,
    );
    assert.equal(auditNarrativeCoherence(postReport).clean, true);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('award-corpus-skeletons: 6 national-award archetypes, cliché excision, cross-sectional causal restraint, 5-step tight abstract, and narrative coherence', () => {
  assert.equal(AWARD_CORPUS_ARCHETYPES.length, 6);
  const expectedIds = [
    'consumer-journey',
    'policy-heterogeneity',
    'dual-track-space',
    'digital-trust',
    'cultural-heritage',
    'supply-demand-chain',
  ];
  assert.deepEqual(
    AWARD_CORPUS_ARCHETYPES.map(a => a.id),
    expectedIds,
  );

  for (const arch of AWARD_CORPUS_ARCHETYPES) {
    assert.equal(arch.chapterLadder.length, 6);
    assert.doesNotMatch(
      JSON.stringify(arch),
      /[【】「」『』]|ReAct|EpistemicGraph|BYOK|Bento|Atypica|沙盒|算子|DAG|去\s*AI\s*味/iu,
    );
  }

  assert.equal(matchAwardArchetype('现制茶饮复购与门店触点分群').id, 'consumer-journey');
  assert.equal(matchAwardArchetype('城市社区银发助餐补贴与托育可及性').id, 'policy-heterogeneity');
  assert.equal(matchAwardArchetype('高校与周边街区夜间文体空间双轨治理').id, 'dual-track-space');
  assert.equal(matchAwardArchetype('智慧急救与反诈数字金融隐私信任').id, 'digital-trust');
  assert.equal(matchAwardArchetype('非遗手作与博物馆研学文创破圈').id, 'cultural-heritage');
  assert.equal(matchAwardArchetype('县域助农电商冷链物流履约错配').id, 'supply-demand-chain');

  // Inject banned cloud-LLM clichés, robotic chapter bridge, and unverified cross-sectional causal claims
  const starter = createEditorContent();
  const dirtyReport = {
    ...starter,
    title: '社区银发智慧助餐补贴响应调查',
    subtitle: '研究报告 · 写作草稿',
    report: starter.report.map(sec => {
      if (sec.title.includes('数据质量与分析')) {
        return {
          ...sec,
          body: '综上所述，补贴档位导致了老年人用餐意愿提升，服务半径决定了高频复购率，并显著提升了整体满意度、彻底消除了用餐顾虑。值得注意的是，K-means 聚类将受访者划分为 3 类差异化子群。与此同时，本章主要分析了样本分布与回归结果，下一章将对具体政策建议进行分析。',
        };
      }
      if (sec.title.includes('发现与行动建议')) {
        return {
          ...sec,
          body: '由此可见，街道应全方位多措并举打出组合拳，以数字化抓手赋能助餐服务闭环。',
        };
      }
      return sec;
    }),
  };

  const forged = forgeNationalAwardSkeletonReport(
    dirtyReport,
    '@国赛范文骨架 请按“民生政策与异质性响应母型”重塑当前报告',
  );

  assert.equal(forged.archetype.id, 'policy-heterogeneity');
  assert.equal(forged.dualTitleApplied, true);
  assert.match(forged.nextReport.subtitle, /^——基于多阶段分层抽样与子群异质性响应的民生政策调查研究/u);
  assert.ok(forged.excisedCliches >= 11, `Expected >=11 excised clichés/causal overreaches, got ${forged.excisedCliches}`);
  assert.ok(forged.burstinessStd >= 8, `Expected sentence burstiness SD >= 8, got ${forged.burstinessStd}`);

  const allText = forged.nextReport.report.map(s => s.body).join('\n');
  for (const banned of [
    '综上所述',
    '由此可见',
    '值得注意的是',
    '与此同时',
    '全方位',
    '多措并举',
    '组合拳',
    '赋能',
    '抓手',
    '闭环',
    '导致了',
    '决定了',
    '显著提升了',
    '彻底消除了',
    '下一章将对具体政策建议进行分析',
  ]) {
    assert.equal(allText.includes(banned), false, `Expected "${banned}" to be excised`);
  }
  assert.match(allText, /在统计上显著关联于/u);
  assert.match(allText, /在回归模型中显著预测了/u);

  // Check 4-paragraph 5-step tight single-page executive abstract outside 1,051–1,450 dead zone
  const abstractBody = forged.nextReport.report[0].body;
  assert.ok(
    abstractBody.length >= 280 && abstractBody.length <= 1050,
    `Abstract length ${abstractBody.length} must stay in tight single-page range (< 1,051)`,
  );
  assert.match(abstractBody, /关键词：[^\n]+；[^\n]+/u);

  // Verify narrative coherence passes cleanly (zero robotic bridge, zero segment-action disconnect, zero orphan NLP)
  const coherence = auditNarrativeCoherence(forged.nextReport);
  assert.equal(coherence.clean, true, `Narrative coherence failed: ${coherence.failedIds.join(', ')}`);
});

test('ide-agent-runner: @国赛范文骨架 stages multi-file WorkspaceChangeSet (report.doc + main.tex + slides.deck 18/14/48/20% pacing), preserves verified quality numbers, and forwards specialistLoraRoutes', async () => {
  clearSpillStoreForTests();

  // First run @全流程成稿 on real CSV so snapshot has verified SHA-256 ResearchQuality results & findings
  const modeledRun = await runIdeAgentWorkflow({
    prompt: '@全流程成稿',
    snapshot: {
      projectTitle: '新消费茶饮门店触点体验研究',
      report: createEditorContent(),
      design: null,
      dataset: null,
    },
    files: [{ name: 'tea_touchpoint.csv', text: buildSampleCsv() }],
    isSignedIn: false,
  });
  assert.ok(modeledRun.candidate);
  const modeledSnap = modeledRun.candidate;
  const beforeResultsCount = modeledSnap.report.quality?.results.length ?? 0;
  assert.ok(beforeResultsCount >= 4);

  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = async input => {
      if (String(input) === '/api/ide/harness-stream') {
        const encoder = new TextEncoder();
        const frames = [
          'event: completed\ndata: {"ptcSubCallCount":3,"snapshotIds":["snap_lora_01"],"specialistLoraRoutes":["prose-burstiness-v2","table-narrative-v2"],"prefixCachePreserved":true,"receiptAuditPassed":true}\n\n',
        ];
        return new Response(
          new ReadableStream({
            start(c) {
              for (const f of frames) c.enqueue(encoder.encode(f));
              c.close();
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    const skeletonRun = await runIdeAgentWorkflow({
      prompt: '@国赛范文骨架 请按“消费旅程与人群分群母型”重塑当前报告章节过渡桥、五步摘要、表文叙事节奏与四要素建议',
      snapshot: modeledSnap,
      isSignedIn: true,
      canCallBackendHarness: true,
    });

    assert.ok(skeletonRun.candidate, '@国赛范文骨架 must stage a reviewable candidate without overwriting live snapshot');
    assert.ok(skeletonRun.changeSet);
    const changedPaths = skeletonRun.changeSet.files.map(f => f.path);
    assert.ok(changedPaths.includes(VIRTUAL_FILE_PATHS.report), 'Must stage report.doc changes');
    assert.ok(changedPaths.includes(VIRTUAL_FILE_PATHS.latex), 'Must stage regenerated main.tex changes');
    assert.ok(changedPaths.includes(VIRTUAL_FILE_PATHS.slides), 'Must stage slides.deck pacing note changes');

    // Verified ResearchQuality results & n must remain 100% intact
    const expectedPostQcN = modeledSnap.dataset?.table.rows.length ?? 14;
    assert.equal(skeletonRun.candidate.report.quality?.results.length, beforeResultsCount);
    const abstractText = skeletonRun.candidate.report.report[0].body;
    assert.match(
      abstractText,
      new RegExp(`n = ${expectedPostQcN}`, 'u'),
      `Abstract must preserve exact verified post-QC sample size n = ${expectedPostQcN}`,
    );
    assert.match(abstractText, /Cronbach's α = 0\.943/u);
    assert.match(abstractText, /调整后 R² = 0\.906/u);
    assert.match(abstractText, /评估 3 项指标/u);

    // Slides notes must carry the 18% / 14% / 48% / 20% national-award deck allocation
    assert.ok(
      skeletonRun.candidate.report.slides.every(s =>
        s.notes.includes('18% 破题 / 14% 质控 / 48% 核心机制发现 / 20% 四要素对策'),
      ),
    );

    // Backend SSE specialistLoraRoutes compatibility
    assert.deepEqual(skeletonRun.harnessTelemetry?.specialistLoraRoutes, [
      'prose-burstiness-v2',
      'table-narrative-v2',
    ]);
  } finally {
    globalThis.fetch = prevFetch;
  }

  // Verify Command Palette includes apply-award-skeleton, search-verified-literature, and toggle-lock-section
  const tree = projectToVirtualTree(modeledSnap);
  const palette = buildCommandPaletteItems(tree.files, modeledSnap.report.report);
  const skeletonCmds = filterCommandPaletteItems(palette, '> 论证骨架');
  assert.ok(skeletonCmds.some(item => item.action === 'apply-award-skeleton'));
  const litCmds = filterCommandPaletteItems(palette, '> 检索经核验学术文献');
  assert.ok(litCmds.some(item => item.action === 'search-verified-literature'));
  const lockCmds = filterCommandPaletteItems(palette, '> 锁定或解锁当前报告章节');
  assert.ok(lockCmds.some(item => item.action === 'toggle-lock-section'));
});

test('Module 1–4 regressions: real CSV excludes 序号 ID column & embeds >=8 figures, Chapter 2 survey design never overwritten by recommendations, lockedSectionIds protected, selectionContext micro-edits, and @选题与文献 DOI citations', async () => {
  clearSpillStoreForTests();

  // 1. Real uploaded CSV on starter project ("我的市场调查研究")
  const csvRun = await runIdeAgentWorkflow({
    prompt: '@全流程成稿 围绕“新式茶饮门店排队与复购体验”清洗并建模',
    snapshot: {
      projectTitle: '我的市场调查研究',
      report: createEditorContent(),
      design: null,
      dataset: null,
    },
    files: [{ name: 'tea_store_survey.csv', text: buildSampleCsv() }],
    isSignedIn: false,
  });

  assert.ok(csvRun.candidate);
  const csvReport = csvRun.candidate.report;
  assert.notEqual(csvReport.title, '我的市场调查研究', 'Starter title must be replaced with real topic title');
  assert.match(csvReport.title, /新式茶饮门店排队与复购体验/u);

  // Ensure 序号 & 所用时间 are excluded from substantive Spearman / OLS / IPA / K-means models
  for (const r of csvReport.quality?.results ?? []) {
    if (['spearman', 'regression', 'ipa', 'kmeans'].includes(r.method)) {
      const vars = (r.variables ?? []).join(',');
      assert.doesNotMatch(vars, /序号|所用时间/u, `Model ${r.method} must exclude ID/duration columns, got ${vars}`);
    }
  }

  // Ensure >= 8 embedded native vector charts & Booktabs three-line tables + compliance appendices
  const embeddedExhibits = csvReport.report.reduce(
    (sum, sec) => sum + (sec.blocks ?? []).filter(b => b.kind === 'chart' || b.kind === 'table').length,
    0,
  );
  assert.ok(embeddedExhibits >= 8, `Expected >=8 embedded exhibits on real CSV report, got ${embeddedExhibits}`);
  assert.ok(csvReport.report.some(s => /附录一/u.test(s.title)));
  assert.ok(csvReport.report.some(s => /附录二/u.test(s.title)));
  assert.ok(csvReport.report.some(s => /附录三/u.test(s.title)));

  // 2. Chapter 2 ("二、调查方案与问卷") collision fix & lockedSectionIds 100% protection
  const baseStarter = createEditorContent();
  const customLockedBody = '这是课题组手工定稿并锁定的第一部分研究背景原文，任何全文重塑均不得改动一字。';
  baseStarter.report[1] = { ...baseStarter.report[1], body: customLockedBody };
  baseStarter.report[2] = {
    ...baseStarter.report[2],
    body: '本调查采用分层多阶段抽样方案，问卷共设筛选题、李克特量表题与注意力质控题。',
  };

  const lockedSet = new Set([baseStarter.report[1].id]);
  const forgedWithLock = forgeNationalAwardSkeletonReport(
    baseStarter,
    '@国赛范文骨架 请按“消费旅程与人群分群母型”重塑全文',
    { lockedSectionIds: lockedSet },
  );

  // Locked section-2 ("一、研究背景与问题") is 100% untouched
  assert.equal(forgedWithLock.nextReport.report[1].body, customLockedBody);
  // Chapter 2 ("二、调查方案与问卷") is NOT overwritten with action recommendations!
  const ch2Body = forgedWithLock.nextReport.report[2].body;
  assert.match(ch2Body, /分层多阶段抽样方案/u);
  assert.doesNotMatch(ch2Body, /牵头执行主体|研究边界声明/u, 'Survey design chapter must NOT receive recommendation template');

  // 3. selectionContext micro-edits (qa, deai, and locked-section guard)
  const targetSecId = baseStarter.report[3].id;
  const baseWithCliche = {
    ...baseStarter,
    report: baseStarter.report.map(s =>
      s.id === targetSecId
        ? { ...s, body: '综上所述，门店等候时长导致了顾客复购意愿明显下滑。' }
        : s,
    ),
  };

  const qaCritique = await runIdeAgentWorkflow({
    prompt: '评委质询',
    snapshot: {
      projectTitle: '茶饮体验调查',
      report: baseWithCliche,
      design: null,
      dataset: null,
    },
    selectionContext: {
      sectionId: targetSecId,
      text: '综上所述，门店等候时长导致了顾客复购意愿明显下滑。',
      action: 'qa',
    },
  });
  assert.equal(qaCritique.candidate, null, 'QA selection critique must not mutate workspace');
  assert.match(qaCritique.assistantSummary, /横截面因果越界风险/u);

  const microEdit = await runIdeAgentWorkflow({
    prompt: '局部去模板味',
    snapshot: {
      projectTitle: '茶饮体验调查',
      report: baseWithCliche,
      design: null,
      dataset: null,
    },
    lockedSectionIds: lockedSet,
    selectionContext: {
      sectionId: targetSecId,
      text: '综上所述，门店等候时长导致了顾客复购意愿明显下滑。',
      action: 'deai',
    },
  });
  assert.ok(microEdit.candidate);
  const editedTarget = microEdit.candidate.report.report.find(s => s.id === targetSecId);
  assert.ok(editedTarget && !editedTarget.body.includes('综上所述') && !editedTarget.body.includes('导致了'));
  // Every other section remained 100% identical
  for (const sec of baseWithCliche.report) {
    if (sec.id === targetSecId) continue;
    const afterSec = microEdit.candidate.report.report.find(s => s.id === sec.id);
    assert.equal(afterSec?.body, sec.body, `Non-target section ${sec.id} must remain untouched`);
  }

  // 4. @选题与文献 verified GB/T 7714 literature search & citation weaving
  const litRun = await runIdeAgentWorkflow({
    prompt: '@选题与文献 检索社区老年助餐与公共服务满意度核心文献',
    snapshot: {
      projectTitle: '社区老年助餐调查',
      report: createEditorContent(),
      design: null,
      dataset: null,
    },
    isSignedIn: false,
  });
  assert.ok(litRun.candidate);
  assert.ok((litRun.candidate.report.references?.length ?? 0) >= 5, 'Must populate verified GB/T 7714 references');
  assert.ok(
    litRun.candidate.report.report.some(s => /\[\[引:ref-[^\]]+\]\]/u.test(sectionProseText(s))),
    'Must weave inline [[引:...]] sequential citations into body prose',
  );
  assert.ok((litRun.candidate.report.latex?.body.length ?? 0) > 100, 'Must sync main.tex with references');
});



