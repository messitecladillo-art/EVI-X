import assert from 'node:assert/strict';
import test from 'node:test';

import { createEditorContent } from '../lib/editor-model.ts';
import {
  buildCommandPaletteItems,
  filterCommandPaletteItems,
  IDE_SKILLS,
  matchAtMentions,
} from '../lib/ide/ide-commands.ts';
import { projectToVirtualTree, VIRTUAL_FILE_PATHS } from '../lib/ide/project-fs.ts';
import {
  closeOtherTabs,
  closeTab,
  createInitialTabsState,
  focusGroup,
  markTabDirty,
  openTab,
  pinTab,
  setTabAnchor,
  syncTabNames,
  toggleSplitPane,
} from '../lib/ide/workspace-tabs.ts';

test('VS Code tab machine replaces single-click preview tabs in place and preserves pinned tabs', () => {
  let state = createInitialTabsState();
  assert.equal(state.primary.tabs.length, 0);
  assert.equal(state.splitOpen, false);

  // Single-click opens preview tab
  state = openTab(state, { path: VIRTUAL_FILE_PATHS.report, name: 'report.doc', kind: 'report' });
  assert.equal(state.primary.tabs.length, 1);
  assert.equal(state.primary.tabs[0].preview, true);
  assert.equal(state.primary.activePath, VIRTUAL_FILE_PATHS.report);

  // Another single-click replaces existing preview tab
  state = openTab(state, { path: VIRTUAL_FILE_PATHS.dataset, name: 'clean_dataset.csv', kind: 'dataset' });
  assert.equal(state.primary.tabs.length, 1);
  assert.equal(state.primary.tabs[0].path, VIRTUAL_FILE_PATHS.dataset);
  assert.equal(state.primary.tabs[0].preview, true);

  // Double-click (pin: true) pins the tab
  state = openTab(
    state,
    { path: VIRTUAL_FILE_PATHS.dataset, name: 'clean_dataset.csv', kind: 'dataset' },
    { pin: true },
  );
  assert.equal(state.primary.tabs[0].preview, false);

  // Next single-click opens a separate preview tab beside the pinned one
  state = openTab(state, { path: VIRTUAL_FILE_PATHS.latex, name: 'main.tex', kind: 'latex' });
  assert.equal(state.primary.tabs.length, 2);
  assert.equal(state.primary.tabs[1].preview, true);
  assert.equal(state.primary.activePath, VIRTUAL_FILE_PATHS.latex);

  // pinTab + markTabDirty + setTabAnchor + syncTabNames
  state = pinTab(state, VIRTUAL_FILE_PATHS.latex);
  assert.equal(state.primary.tabs[1].preview, false);
  state = markTabDirty(state, VIRTUAL_FILE_PATHS.latex, true);
  assert.equal(state.primary.tabs[1].dirty, true);
  state = setTabAnchor(state, VIRTUAL_FILE_PATHS.latex, 'sec-3');
  assert.equal(state.primary.tabs[1].anchor, 'sec-3');
  state = syncTabNames(state, { [VIRTUAL_FILE_PATHS.latex]: 'final_paper.tex' });
  assert.equal(state.primary.tabs[1].name, 'final_paper.tex');
});

test('split pane opens secondary group, manages focus, and collapses automatically when secondary empties', () => {
  let state = createInitialTabsState();
  state = openTab(state, { path: VIRTUAL_FILE_PATHS.report, name: 'report.doc', kind: 'report' }, { pin: true });
  state = openTab(state, { path: VIRTUAL_FILE_PATHS.models, name: 'models.results', kind: 'models' }, { pin: true });

  // Toggle split opens secondary group seeded with active primary tab
  state = toggleSplitPane(state);
  assert.equal(state.splitOpen, true);
  assert.equal(state.focusedGroup, 'secondary');
  assert.equal(state.secondary.tabs.length, 1);
  assert.equal(state.secondary.activePath, VIRTUAL_FILE_PATHS.models);

  // Switch focus back to primary and closeOtherTabs
  state = focusGroup(state, 'primary');
  assert.equal(state.focusedGroup, 'primary');
  state = closeOtherTabs(state, VIRTUAL_FILE_PATHS.report, 'primary');
  assert.equal(state.primary.tabs.length, 1);
  assert.equal(state.primary.activePath, VIRTUAL_FILE_PATHS.report);

  // Closing last tab in secondary collapses split view
  state = closeTab(state, VIRTUAL_FILE_PATHS.models, 'secondary');
  assert.equal(state.splitOpen, false);
  assert.equal(state.focusedGroup, 'primary');
});

test('IDE_SKILLS, matchAtMentions, and Command Palette cover 10 skills, files, chapters, and > command mode', () => {
  assert.equal(IDE_SKILLS.length, 10);
  for (const skill of IDE_SKILLS) {
    assert.ok(skill.mention.startsWith('@'));
    assert.doesNotMatch(skill.description, /[【】「」『』]|ReAct|EpistemicGraph|BYOK|Bento|Atypica|沙盒|算子|DAG/u);
  }

  const report = createEditorContent();
  const tree = projectToVirtualTree({
    projectTitle: report.title,
    report,
    design: null,
    dataset: null,
  });

  const skillHits = matchAtMentions('全流程', tree.files, report.report);
  assert.ok(skillHits.some(h => h.kind === 'skill' && h.label === '@全流程成稿'));

  const litHits = matchAtMentions('文献', tree.files, report.report);
  assert.ok(litHits.some(h => h.kind === 'skill' && h.label === '@选题与文献'));

  const awardHits = matchAtMentions('范文骨架', tree.files, report.report);
  assert.ok(awardHits.some(h => h.kind === 'skill' && h.label === '@国赛范文骨架'));

  const fileHits = matchAtMentions('tex', tree.files, report.report);
  assert.ok(fileHits.some(h => h.kind === 'file' && h.path === VIRTUAL_FILE_PATHS.latex));

  const sectionHits = matchAtMentions('摘要', tree.files, report.report);
  assert.ok(sectionHits.some(h => h.kind === 'section' && h.anchor === 'section-1'));

  const palette = buildCommandPaletteItems(tree.files, report.report);
  const cmdFiltered = filterCommandPaletteItems(palette, '> 导出');
  assert.ok(cmdFiltered.length >= 5);
  assert.ok(cmdFiltered.every(item => item.mode === 'command'));

  const fileFiltered = filterCommandPaletteItems(palette, 'report.doc');
  assert.ok(fileFiltered.some(item => item.path === VIRTUAL_FILE_PATHS.report));
});
