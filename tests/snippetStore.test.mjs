import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addFolder,
  addSnippetToFolder,
  createInitialState,
  deleteFolder,
  deleteSnippet,
  editSnippet,
  getSelectedFolder,
  getSnippetById,
  getSmartPasteTypeDelayMs,
  selectFolder,
  setSmartPasteSpeed,
  setTimerDelay,
  setTimerSendMode,
  setTheme,
} from '../snippetStore.js';

test('createInitialState returns an empty folder list and no selection', () => {
  assert.deepEqual(createInitialState(), {
    folders: [],
    selectedFolderId: null,
    theme: 'light',
    timerMinutes: 30,
    timerSeconds: 0,
    timerSendMode: 'paste-send',
    smartPasteSpeedPercent: 50,
  });
});

test('addFolder appends a named folder and selects it when no folder is selected', () => {
  const now = () => '2026-05-12T00:00:00.000Z';
  const id = () => 'folder-1';

  const next = addFolder(createInitialState(), ' Prompts ', { id, now });

  assert.equal(next.selectedFolderId, 'folder-1');
  assert.deepEqual(next.folders, [
    {
      id: 'folder-1',
      name: 'Prompts',
      snippets: [],
      createdAt: '2026-05-12T00:00:00.000Z',
    },
  ]);
});

test('addFolder keeps the current selection when another folder already exists', () => {
  const state = addFolder(createInitialState(), 'First', {
    id: () => 'folder-1',
    now: () => '2026-05-12T00:00:00.000Z',
  });

  const next = addFolder(state, 'Second', {
    id: () => 'folder-2',
    now: () => '2026-05-12T00:01:00.000Z',
  });

  assert.equal(next.selectedFolderId, 'folder-1');
  assert.equal(next.folders.length, 2);
  assert.equal(next.folders[1].name, 'Second');
});

test('selectFolder switches selection to an existing folder', () => {
  const state = {
    folders: [
      { id: 'folder-1', name: 'One', snippets: [] },
      { id: 'folder-2', name: 'Two', snippets: [] },
    ],
    selectedFolderId: 'folder-1',
  };

  assert.equal(selectFolder(state, 'folder-2').selectedFolderId, 'folder-2');
});

test('addSnippetToFolder appends a script with trimmed title and content', () => {
  const state = {
    folders: [{ id: 'folder-1', name: 'Work', snippets: [] }],
    selectedFolderId: 'folder-1',
  };

  const next = addSnippetToFolder(
    state,
    'folder-1',
    { title: ' Reply ', content: ' Hello there ' },
    {
      id: () => 'snippet-1',
      now: () => '2026-05-12T00:02:00.000Z',
    },
  );

  assert.deepEqual(next.folders[0].snippets, [
    {
      id: 'snippet-1',
      title: 'Reply',
      content: 'Hello there',
      createdAt: '2026-05-12T00:02:00.000Z',
    },
  ]);
});

test('getSelectedFolder and getSnippetById find saved items', () => {
  const state = {
    folders: [
      {
        id: 'folder-1',
        name: 'Work',
        snippets: [{ id: 'snippet-1', title: 'Intro', content: 'Hi', createdAt: 'now' }],
      },
    ],
    selectedFolderId: 'folder-1',
  };

  assert.equal(getSelectedFolder(state).name, 'Work');
  assert.deepEqual(getSnippetById(state, 'snippet-1'), {
    id: 'snippet-1',
    title: 'Intro',
    content: 'Hi',
    createdAt: 'now',
  });
});

test('store helpers reject blank names, blank snippets, and missing folders', () => {
  assert.throws(() => addFolder(createInitialState(), '   '), /folder name/i);

  const state = {
    folders: [{ id: 'folder-1', name: 'Work', snippets: [] }],
    selectedFolderId: 'folder-1',
  };

  assert.throws(
    () => addSnippetToFolder(state, 'folder-1', { title: ' ', content: 'x' }),
    /script title/i,
  );
  assert.throws(
    () => addSnippetToFolder(state, 'folder-1', { title: 'x', content: ' ' }),
    /script content/i,
  );
  assert.throws(
    () => addSnippetToFolder(state, 'missing', { title: 'x', content: 'y' }),
    /folder/i,
  );
  assert.throws(() => selectFolder(state, 'missing'), /folder/i);
});

test('deleteSnippet removes only the selected script', () => {
  const state = {
    folders: [
      {
        id: 'folder-1',
        name: 'Work',
        snippets: [
          { id: 'snippet-1', title: 'One', content: 'A', createdAt: 'now' },
          { id: 'snippet-2', title: 'Two', content: 'B', createdAt: 'now' },
        ],
      },
    ],
    selectedFolderId: 'folder-1',
  };

  const next = deleteSnippet(state, 'folder-1', 'snippet-1');

  assert.deepEqual(next.folders[0].snippets, [
    { id: 'snippet-2', title: 'Two', content: 'B', createdAt: 'now' },
  ]);
});

test('editSnippet updates only the selected script and keeps stable metadata', () => {
  const state = {
    folders: [
      {
        id: 'folder-1',
        name: 'Work',
        snippets: [
          { id: 'snippet-1', title: 'One', content: 'A', createdAt: 'first' },
          { id: 'snippet-2', title: 'Two', content: 'B', createdAt: 'second' },
        ],
      },
    ],
    selectedFolderId: 'folder-1',
    theme: 'dark',
  };

  const next = editSnippet(state, 'folder-1', 'snippet-1', {
    title: ' Updated ',
    content: ' New body ',
  });

  assert.deepEqual(next.folders[0].snippets, [
    { id: 'snippet-1', title: 'Updated', content: 'New body', createdAt: 'first' },
    { id: 'snippet-2', title: 'Two', content: 'B', createdAt: 'second' },
  ]);
});

test('editSnippet rejects blank fields and missing items', () => {
  const state = {
    folders: [
      {
        id: 'folder-1',
        name: 'Work',
        snippets: [{ id: 'snippet-1', title: 'One', content: 'A', createdAt: 'now' }],
      },
    ],
    selectedFolderId: 'folder-1',
    theme: 'dark',
  };

  assert.throws(() => editSnippet(state, 'folder-1', 'snippet-1', { title: ' ', content: 'A' }), /script title/i);
  assert.throws(() => editSnippet(state, 'folder-1', 'snippet-1', { title: 'One', content: ' ' }), /script content/i);
  assert.throws(() => editSnippet(state, 'missing', 'snippet-1', { title: 'One', content: 'A' }), /folder/i);
  assert.throws(() => editSnippet(state, 'folder-1', 'missing', { title: 'One', content: 'A' }), /script/i);
});

test('deleteFolder removes its scripts and selects the next available folder', () => {
  const state = {
    folders: [
      {
        id: 'folder-1',
        name: 'Work',
        snippets: [{ id: 'snippet-1', title: 'One', content: 'A', createdAt: 'now' }],
      },
      { id: 'folder-2', name: 'Personal', snippets: [] },
    ],
    selectedFolderId: 'folder-1',
    theme: 'light',
  };

  const next = deleteFolder(state, 'folder-1');

  assert.equal(next.selectedFolderId, 'folder-2');
  assert.deepEqual(next.folders, [{ id: 'folder-2', name: 'Personal', snippets: [] }]);
  assert.equal(next.theme, 'light');
});

test('setTheme accepts dark and light themes only', () => {
  const state = createInitialState();

  assert.equal(setTheme(state, 'light').theme, 'light');
  assert.equal(setTheme(state, 'dark').theme, 'dark');
  assert.throws(() => setTheme(state, 'blue'), /theme/i);
});

test('setTimerDelay accepts whole minutes and seconds for composer timer button', () => {
  const state = createInitialState();
  const tenSeconds = setTimerDelay(state, { minutes: 0, seconds: 10 });

  assert.equal(tenSeconds.timerMinutes, 0);
  assert.equal(tenSeconds.timerSeconds, 10);
  assert.equal(setTimerDelay(state, { minutes: 30, seconds: 0 }).timerMinutes, 30);
  assert.throws(() => setTimerDelay(state, { minutes: 0, seconds: 0 }), /timer/i);
  assert.throws(() => setTimerDelay(state, { minutes: 1.5, seconds: 0 }), /timer/i);
  assert.throws(() => setTimerDelay(state, { minutes: 0, seconds: 60 }), /timer/i);
});

test('setTimerSendMode stores normal or Smart Paste timer sends', () => {
  const state = createInitialState();

  assert.equal(setTimerSendMode(state, 'paste-send').timerSendMode, 'paste-send');
  assert.equal(setTimerSendMode(state, 'smart-paste-send').timerSendMode, 'smart-paste-send');
  assert.throws(() => setTimerSendMode(state, 'smart-paste'), /mode/i);
});

test('setSmartPasteSpeed stores slider percent and maps it to typing delay', () => {
  const state = createInitialState();
  const faster = setSmartPasteSpeed(state, 100);
  const slower = setSmartPasteSpeed(state, 0);

  assert.equal(setSmartPasteSpeed(state, 50).smartPasteSpeedPercent, 50);
  assert.equal(getSmartPasteTypeDelayMs(state), 140);
  assert.equal(getSmartPasteTypeDelayMs(faster), 70);
  assert.equal(getSmartPasteTypeDelayMs(slower), 280);
  assert.throws(() => setSmartPasteSpeed(state, 101), /speed/i);
  assert.throws(() => setSmartPasteSpeed(state, 12.5), /speed/i);
});
