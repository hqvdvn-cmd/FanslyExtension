import {
  resolveSnippetAction,
} from './fanslyAutomation.js';

import {
  logExtensionEvent,
} from './extensionLogger.js';

import {
  SCHEDULE_STORAGE_KEY,
  getFanslyChatId,
  jobMatchesSnippet,
  normalizeTargetUrl,
  normalizeDelaySeconds,
} from './scheduler.js';

import {
  addFolder,
  addSnippetToFolder,
  createInitialState,
  deleteFolder,
  deleteSnippet,
  editSnippet,
  getSmartPasteTypeDelayMs,
  getSelectedFolder,
  getSnippetById,
  normalizeState,
  selectFolder,
  setSmartPasteSpeed,
  setTimerDelay,
  setTimerSendMode,
  setTheme,
} from './snippetStore.js';

const STORAGE_KEY = 'scriptShelfState';

const els = {
  status: document.querySelector('#status'),
  appIcon: document.querySelector('#app-icon'),
  themeToggle: document.querySelector('#theme-toggle'),
  themeIcon: document.querySelector('#theme-toggle .tool-icon'),
  themeLabel: document.querySelector('#theme-toggle .tool-label'),
  versionHelp: document.querySelector('#version-help'),
  timerControls: document.querySelector('#timer-controls'),
  timerCountdown: document.querySelector('#timer-countdown'),
  timerMinutes: document.querySelector('#timer-minutes'),
  timerSeconds: document.querySelector('#timer-seconds'),
  timerSendMode: document.querySelectorAll('[name="timer-send-mode"]'),
  viewTabs: document.querySelectorAll('[data-view-tab]'),
  viewPanels: document.querySelectorAll('[data-view-panel]'),
  managementView: document.querySelector('#management-view'),
  timerView: document.querySelector('#timer-view'),
  settingsView: document.querySelector('#settings-view'),
  manualTimerForm: document.querySelector('#manual-timer-form'),
  manualTimerMessage: document.querySelector('#manual-timer-message'),
  timerQueueEnabled: document.querySelector('#timer-queue-enabled'),
  timerQueueAfter: document.querySelector('#timer-queue-after'),
  timerQueueDelay: document.querySelectorAll('[name="timer-queue-delay"]'),
  timerQueueMinutes: document.querySelector('#timer-queue-minutes'),
  timerQueueSeconds: document.querySelector('#timer-queue-seconds'),
  timerList: document.querySelector('#timer-list'),
  timerListCount: document.querySelector('#timer-list-count'),
  smartPasteSpeed: document.querySelector('#smart-paste-speed'),
  smartPasteSpeedValue: document.querySelector('#smart-paste-speed-value'),
  openShortcuts: document.querySelector('#open-shortcuts'),
  importButton: document.querySelector('#import-button'),
  importFile: document.querySelector('#import-file'),
  exportButton: document.querySelector('#export-button'),
  folderForm: document.querySelector('#folder-form'),
  folderName: document.querySelector('#folder-name'),
  folderList: document.querySelector('#folder-list'),
  selectedFolderTitle: document.querySelector('#selected-folder-title'),
  snippetForm: document.querySelector('#snippet-form'),
  snippetTitle: document.querySelector('#snippet-title'),
  snippetContent: document.querySelector('#snippet-content'),
  snippetSubmit: document.querySelector('#snippet-submit'),
  snippetCancelEdit: document.querySelector('#snippet-cancel-edit'),
  snippetList: document.querySelector('#snippet-list'),
  managementSnippetList: document.querySelector('#management-snippet-list'),
};

let state = createInitialState();
let scheduledJobs = {};
let statusTimer = null;
let countdownTimer = null;
let editingSnippetId = null;
let currentChatContext = null;
let activeView = 'scripts';

init();

async function init() {
  try {
    const [loadedState, loadedScheduledJobs] = await Promise.all([
      loadState(),
      loadScheduledJobs(),
    ]);
    state = normalizeState(loadedState);
    scheduledJobs = loadedScheduledJobs;
    currentChatContext = await getCurrentChatContext();
    listenForScheduledJobs();
    startCountdownUpdates();
    render();
  } catch (error) {
    setStatus(error.message, true);
  }
}

els.folderForm.addEventListener('submit', async (event) => {
  event.preventDefault();

  try {
    state = addFolder(state, els.folderName.value);
    els.folderName.value = '';
    await persistAndRender('Folder saved');
  } catch (error) {
    setStatus(error.message, true);
  }
});

els.themeToggle.addEventListener('click', async () => {
  try {
    state = setTheme(state, state.theme === 'dark' ? 'light' : 'dark');
    await persistAndRender('Theme saved');
  } catch (error) {
    setStatus(error.message, true);
  }
});

els.exportButton.addEventListener('click', () => {
  try {
    exportState();
    setStatus('Backup exported');
  } catch (error) {
    setStatus(error.message, true);
  }
});

els.importButton.addEventListener('click', () => {
  els.importFile.click();
});

els.importFile.addEventListener('change', async () => {
  const [file] = els.importFile.files;
  els.importFile.value = '';

  if (!file) {
    return;
  }

  try {
    const backup = JSON.parse(await file.text());
    state = normalizeState(backup.state ?? backup);
    await persistAndRender('Backup imported');
  } catch {
    setStatus('Invalid backup file', true);
  }
});

for (const tab of els.viewTabs) {
  tab.addEventListener('click', () => {
    activeView = tab.dataset.viewTab || 'scripts';
    render();
  });
}

els.manualTimerForm.addEventListener('submit', async (event) => {
  event.preventDefault();

  try {
    await scheduleManualTimer();
  } catch (error) {
    setStatus(error.message, true);
  }
});

els.timerList.addEventListener('click', async (event) => {
  const cancelButton = event.target.closest('[data-timer-cancel]');
  if (!cancelButton) {
    return;
  }

  try {
    await cancelScheduledJob(cancelButton.dataset.timerCancel || cancelButton.value);
  } catch (error) {
    setStatus(error.message, true);
  }
});

for (const timerInput of [els.timerMinutes, els.timerSeconds]) {
  timerInput.addEventListener('change', async () => {
    try {
      state = setTimerDelay(state, {
        minutes: Number(els.timerMinutes.value),
        seconds: Number(els.timerSeconds.value),
      });
      await persistAndRender();
    } catch (error) {
      setStatus(error.message, true);
      els.timerMinutes.value = state.timerMinutes;
      els.timerSeconds.value = state.timerSeconds;
    }
  });
}

for (const timerModeInput of els.timerSendMode) {
  timerModeInput.addEventListener('change', async () => {
    if (!timerModeInput.checked) {
      return;
    }

    try {
      state = setTimerSendMode(state, timerModeInput.value);
      await saveState(state);
      render();
    } catch (error) {
      setStatus(error.message, true);
    }
  });
}

els.timerQueueEnabled?.addEventListener('click', () => {
  const nextPressed = els.timerQueueEnabled.getAttribute('aria-pressed') !== 'true';
  els.timerQueueEnabled.setAttribute('aria-pressed', String(nextPressed));
  renderQueueControls();
});

els.smartPasteSpeed?.addEventListener('input', () => {
  updateSmartPasteSettingsPreview(Number(els.smartPasteSpeed.value));
});

els.smartPasteSpeed?.addEventListener('change', async () => {
  try {
    state = setSmartPasteSpeed(state, Number(els.smartPasteSpeed.value));
    await persistAndRender('Speed saved');
  } catch (error) {
    setStatus(error.message, true);
    applySmartPasteSettings();
  }
});

els.openShortcuts?.addEventListener('click', async () => {
  try {
    if (!globalThis.chrome?.tabs?.create) {
      throw new Error('Open chrome://extensions/shortcuts');
    }
    await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    setStatus('Chrome shortcuts opened');
  } catch (error) {
    setStatus(error.message || 'Open chrome://extensions/shortcuts', true);
  }
});

els.managementSnippetList.addEventListener('click', async (event) => {
  if (event.button !== 0) {
    return;
  }

  const editButton = event.target.closest('[data-snippet-edit]');
  const deleteButton = event.target.closest('[data-snippet-delete]');
  const selectedFolder = getSelectedFolder(state);

  if (!selectedFolder) {
    return;
  }

  try {
    if (editButton) {
      startSnippetEdit(editButton.dataset.snippetEdit);
      return;
    }

    if (deleteButton) {
      state = deleteSnippet(state, selectedFolder.id, deleteButton.dataset.snippetDelete);
      if (editingSnippetId === deleteButton.dataset.snippetDelete) {
        resetSnippetForm();
      }
      await persistAndRender('Script deleted');
    }
  } catch (error) {
    setStatus(error.message, true);
  }
});

els.snippetForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const selectedFolder = getSelectedFolder(state);

  if (!selectedFolder) {
    setStatus('Create a folder first', true);
    return;
  }

  try {
    const nextSnippet = {
      title: els.snippetTitle.value,
      content: els.snippetContent.value,
    };

    if (editingSnippetId) {
      state = editSnippet(state, selectedFolder.id, editingSnippetId, nextSnippet);
      resetSnippetForm();
      await persistAndRender('Script updated');
      return;
    }

    state = addSnippetToFolder(state, selectedFolder.id, nextSnippet);
    resetSnippetForm();
    await persistAndRender('Script saved');
  } catch (error) {
    setStatus(error.message, true);
  }
});

els.snippetCancelEdit.addEventListener('click', () => {
  resetSnippetForm();
  render();
});

els.folderList.addEventListener('click', async (event) => {
  const selectButton = event.target.closest('[data-folder-select]');
  const deleteButton = event.target.closest('[data-folder-delete]');

  try {
    if (selectButton) {
      state = selectFolder(state, selectButton.dataset.folderSelect);
      await persistAndRender();
    }

    if (deleteButton) {
      state = deleteFolder(state, deleteButton.dataset.folderDelete);
      await persistAndRender('Folder deleted');
    }
  } catch (error) {
    setStatus(error.message, true);
  }
});

els.snippetList.addEventListener('click', async (event) => {
  if (event.button !== 0) {
    return;
  }

  const copyButton = event.target.closest('[data-snippet-copy]');
  const scheduleButton = event.target.closest('[data-snippet-schedule]');
  const selectedFolder = getSelectedFolder(state);

  if (!selectedFolder) {
    return;
  }

  try {
    if (scheduleButton) {
      const snippet = selectedFolder.snippets.find(
        (item) => item.id === scheduleButton.dataset.snippetSchedule,
      );
      if (!snippet) {
        throw new Error('Script not found');
      }
      if (isSnippetScheduled(snippet)) {
        await cancelScheduledSnippet(snippet);
        return;
      }
      await scheduleSnippet(snippet);
      return;
    }

    if (copyButton) {
      const snippet = selectedFolder.snippets.find(
        (item) => item.id === copyButton.dataset.snippetCopy,
      );
      if (!snippet) {
        throw new Error('Script not found');
      }
      await applySnippetAction(snippet, resolveSnippetAction(event));
    }
  } catch (error) {
    setStatus(error.message, true);
  }
});

els.snippetList.addEventListener('contextmenu', async (event) => {
  const copyButton = event.target.closest('[data-snippet-copy]');
  const selectedFolder = getSelectedFolder(state);
  const mode = resolveSnippetAction(event);

  if (!copyButton || !selectedFolder || !['smart-paste', 'smart-paste-send'].includes(mode)) {
    return;
  }

  event.preventDefault();

  try {
    const snippet = selectedFolder.snippets.find(
      (item) => item.id === copyButton.dataset.snippetCopy,
    );
    if (!snippet) {
      throw new Error('Script not found');
    }

    await applySnippetAction(snippet, mode);
  } catch (error) {
    setStatus(error.message, true);
  }
});

async function loadState() {
  if (!globalThis.chrome?.storage?.local) {
    return createInitialState();
  }

  const result = await chrome.storage.local.get(STORAGE_KEY);
  return result[STORAGE_KEY] ?? createInitialState();
}

async function saveState(nextState) {
  if (!globalThis.chrome?.storage?.local) {
    return;
  }

  await chrome.storage.local.set({ [STORAGE_KEY]: nextState });
}

async function loadScheduledJobs() {
  if (!globalThis.chrome?.storage?.local) {
    return {};
  }

  const result = await chrome.storage.local.get(SCHEDULE_STORAGE_KEY);
  return result[SCHEDULE_STORAGE_KEY] ?? {};
}

function listenForScheduledJobs() {
  if (!globalThis.chrome?.storage?.onChanged) {
    return;
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[SCHEDULE_STORAGE_KEY]) {
      return;
    }

    scheduledJobs = changes[SCHEDULE_STORAGE_KEY].newValue ?? {};
    render();
  });
}

async function persistAndRender(message = '') {
  await saveState(state);
  render();
  if (message) {
    setStatus(message);
  }
}

function render() {
  applyTheme();
  applyTimerInputs();
  applySmartPasteSettings();
  updateViewMode();
  updateSnippetFormMode();
  updateTimerDisplays();
  renderQueueControls();
  renderFolders();
  renderSnippets();
  renderTimerList();
}

function applyTimerInputs() {
  if (Number(els.timerMinutes.value) !== state.timerMinutes) {
    els.timerMinutes.value = state.timerMinutes;
  }
  if (Number(els.timerSeconds.value) !== state.timerSeconds) {
    els.timerSeconds.value = state.timerSeconds;
  }
  for (const timerModeInput of els.timerSendMode) {
    timerModeInput.checked = timerModeInput.value === state.timerSendMode;
  }
}

function applySmartPasteSettings() {
  if (!els.smartPasteSpeed) {
    return;
  }

  if (Number(els.smartPasteSpeed.value) !== state.smartPasteSpeedPercent) {
    els.smartPasteSpeed.value = state.smartPasteSpeedPercent;
  }
  updateSmartPasteSettingsPreview(state.smartPasteSpeedPercent);
}

function updateSmartPasteSettingsPreview(speedPercent) {
  const normalizedPercent = Number.isFinite(speedPercent) ? Math.max(0, Math.min(100, speedPercent)) : 50;
  const accentColor = getSpeedAccentColor(normalizedPercent);
  if (els.smartPasteSpeedValue) {
    els.smartPasteSpeedValue.textContent = `${normalizedPercent}%`;
    els.smartPasteSpeedValue.style.setProperty('--speed-accent', accentColor);
  }
  if (els.smartPasteSpeed) {
    els.smartPasteSpeed.style.setProperty('--speed-percent', `${normalizedPercent}%`);
    els.smartPasteSpeed.style.setProperty('--speed-accent', accentColor);
    els.smartPasteSpeed.style.setProperty(
      '--center-marker-opacity',
      normalizedPercent === 50 ? '0' : '1',
    );
  }
}

function getSpeedAccentColor(speedPercent) {
  if (speedPercent === 50) {
    return '#d6ad3b';
  }

  const from = speedPercent < 50 ? [255, 91, 110] : [214, 173, 59];
  const to = speedPercent < 50 ? [214, 173, 59] : [53, 201, 141];
  const ratio = speedPercent < 50 ? speedPercent / 50 : (speedPercent - 50) / 50;
  const channel = (index) => Math.round(from[index] + (to[index] - from[index]) * ratio);
  return `rgb(${channel(0)} ${channel(1)} ${channel(2)})`;
}

function updateViewMode() {
  document.documentElement.dataset.view = activeView;

  for (const tab of els.viewTabs) {
    const isSelected = tab.dataset.viewTab === activeView;
    tab.setAttribute('aria-selected', String(isSelected));
  }

  for (const panel of els.viewPanels) {
    const panelViews = String(panel.dataset.viewPanel || '').split(/\s+/);
    panel.hidden = !panelViews.includes(activeView);
  }
}

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  const iconName = state.theme === 'light' ? '1' : '2';
  const themeLabel = state.theme === 'dark' ? 'Темная тема' : 'Светлая тема';
  els.appIcon.src = `pic/${iconName}.jpg`;
  els.themeIcon.textContent = state.theme === 'dark' ? '\u263e' : '\u2600';
  els.themeLabel.textContent = themeLabel;
  els.themeToggle.setAttribute('aria-label', themeLabel);
  els.themeToggle.setAttribute('title', themeLabel);
  updateActionIcon(iconName);
}

function updateActionIcon(iconName) {
  if (!globalThis.chrome?.action?.setIcon) {
    return;
  }

  chrome.action.setIcon({
    path: {
      16: `pic/${iconName}-16.png`,
      32: `pic/${iconName}-32.png`,
      48: `pic/${iconName}-48.png`,
      128: `pic/${iconName}-128.png`,
    },
  });
}

function renderFolders() {
  if (state.folders.length === 0) {
    resetSnippetForm();
    els.folderList.innerHTML = '<p class="empty">No folders yet</p>';
    return;
  }

  els.folderList.replaceChildren(
    ...state.folders.map((folder) => {
      const row = document.createElement('div');
      row.className = 'folder-item';

      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'folder-select';
      select.dataset.folderSelect = folder.id;
      select.setAttribute('aria-current', String(folder.id === state.selectedFolderId));

      const folderIcon = document.createElement('img');
      folderIcon.className = 'folder-chip-icon';
      folderIcon.src = 'pic/papka.png';
      folderIcon.alt = '';
      folderIcon.setAttribute('aria-hidden', 'true');

      const folderName = document.createElement('span');
      folderName.className = 'folder-name';
      folderName.textContent = folder.name;

      select.append(folderIcon, folderName);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'folder-delete danger';
      remove.dataset.folderDelete = folder.id;
      remove.setAttribute('aria-label', `Delete folder ${folder.name}`);
      remove.textContent = 'x';

      row.append(select, remove);
      return row;
    }),
  );
}

function renderSnippets() {
  const selectedFolder = getSelectedFolder(state);
  const hasFolder = Boolean(selectedFolder);

  if (!selectedFolder?.snippets.some((snippet) => snippet.id === editingSnippetId)) {
    resetSnippetForm();
  }

  els.selectedFolderTitle.textContent = selectedFolder?.name ?? 'No folder selected';
  els.snippetForm.hidden = !hasFolder;

  if (!selectedFolder) {
    els.snippetList.innerHTML = '<p class="empty">Create a folder to save scripts</p>';
    els.managementSnippetList.innerHTML = '<p class="empty">Create a folder to save scripts</p>';
    return;
  }

  if (selectedFolder.snippets.length === 0) {
    els.snippetList.innerHTML = '<p class="empty">No scripts in this folder</p>';
    els.managementSnippetList.innerHTML = '<p class="empty">No scripts in this folder</p>';
    return;
  }

  els.snippetList.replaceChildren(
    ...selectedFolder.snippets.map(renderQuickSnippetCard),
  );
  els.managementSnippetList.replaceChildren(
    ...selectedFolder.snippets.map(renderManagementSnippetCard),
  );
}

function renderQuickSnippetCard(snippet) {
  const card = document.createElement('article');
  card.className = 'snippet-card quick-snippet-card';

  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'snippet-copy quick-snippet-copy';
  copy.dataset.snippetCopy = snippet.id;
  copy.setAttribute('aria-label', `Copy script ${snippet.title}`);

  const title = createSnippetTitle(snippet, {
    compact: true,
  });
  const excerpt = document.createElement('span');
  excerpt.className = 'snippet-quick-excerpt';
  excerpt.textContent = getCompactTitle(snippet.content, 3);
  excerpt.title = snippet.content;
  copy.append(title, excerpt);

  const schedule = createScheduleButton(snippet);
  card.append(copy, schedule);
  return card;
}

function renderManagementSnippetCard(snippet) {
  const card = document.createElement('article');
  card.className = 'management-snippet-card';

  const content = document.createElement('div');
  content.className = 'management-snippet-content';

  const title = createSnippetTitle(snippet);
  const preview = document.createElement('span');
  preview.className = 'snippet-preview';
  preview.textContent = snippet.content;
  content.append(title, preview);

  const actions = document.createElement('div');
  actions.className = 'management-snippet-actions';

  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'snippet-edit secondary';
  edit.dataset.snippetEdit = snippet.id;
  edit.setAttribute('aria-label', `Edit script ${snippet.title}`);
  edit.textContent = '\u270e';

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'snippet-delete danger';
  remove.dataset.snippetDelete = snippet.id;
  remove.setAttribute('aria-label', `Delete script ${snippet.title}`);
  remove.textContent = 'x';

  actions.append(edit, remove);
  card.append(content, actions);
  return card;
}

function createSnippetTitle(snippet, { compact = false } = {}) {
  const title = document.createElement('span');
  title.className = compact ? 'snippet-title snippet-title-compact' : 'snippet-title';

  const titleText = document.createElement('span');
  titleText.className = 'snippet-title-text';
  titleText.textContent = compact ? getCompactTitle(snippet.title) : snippet.title;
  titleText.title = snippet.title;

  const snippetTimer = document.createElement('span');
  snippetTimer.className = 'snippet-timer-countdown';
  snippetTimer.dataset.snippetTimerCountdown = snippet.id;
  title.append(titleText);

  const activeSnippetJob = getNextJobForSnippet(snippet);
  if (activeSnippetJob) {
    snippetTimer.textContent = `| ${formatCountdown(activeSnippetJob.sendAt)}`;
    title.append(snippetTimer);
  }

  return title;
}

function getCompactTitle(title, wordCount = 2) {
  const words = String(title || '').trim().split(/\s+/).filter(Boolean);
  return words.slice(0, wordCount).join(' ') || 'Script';
}

function createScheduleButton(snippet) {
  const schedule = document.createElement('button');
  const hasActiveTimer = isSnippetScheduled(snippet);
  schedule.type = 'button';
  schedule.className = hasActiveTimer
    ? 'snippet-schedule timer-active'
    : 'snippet-schedule timer-inactive secondary';
  schedule.dataset.snippetSchedule = snippet.id;
  schedule.setAttribute('aria-label', `Schedule script ${snippet.title}`);
  schedule.setAttribute('aria-pressed', String(hasActiveTimer));
  schedule.setAttribute('title', hasActiveTimer ? 'Timer active' : 'Schedule timer');
  schedule.textContent = 'T';
  return schedule;
}

function renderTimerList() {
  if (!els.timerList || !els.timerListCount) {
    return;
  }

  const jobs = Object.values(scheduledJobs)
    .sort((first, second) => first.sendAt - second.sendAt);
  els.timerListCount.textContent = jobs.length ? String(jobs.length) : '';

  if (!jobs.length) {
    els.timerList.innerHTML = '<p class="empty">Нет активных таймеров</p>';
    return;
  }

  els.timerList.replaceChildren(
    ...jobs.map((job) => {
      const item = document.createElement('article');
      item.className = jobMatchesCurrentChat(job)
        ? 'timer-job timer-job-current'
        : 'timer-job';

      const header = document.createElement('div');
      header.className = 'timer-job-header';

      const title = document.createElement('strong');
      title.textContent = job.title || 'Свое сообщение';

      const countdown = document.createElement('span');
      countdown.className = 'timer-job-countdown';
      countdown.dataset.timerJobCountdown = job.id;
      countdown.textContent = formatJobCountdown(job);

      header.append(title, countdown);

      const meta = document.createElement('span');
      meta.className = 'timer-job-meta';
      meta.textContent = [
        formatJobTarget(job),
        formatTimerMode(job.mode),
        formatQueueMeta(job),
      ].filter(Boolean).join(' · ');

      const preview = document.createElement('p');
      preview.className = 'timer-job-preview';
      preview.textContent = job.text;

      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'timer-job-cancel danger';
      cancel.dataset.timerCancel = job.id;
      cancel.value = job.id;
      cancel.textContent = 'Отменить';

      item.append(header, meta, preview, cancel);
      return item;
    }),
  );
}

function renderQueueControls() {
  if (!els.timerQueueEnabled || !els.timerQueueAfter) {
    return;
  }

  const previousValue = els.timerQueueAfter.value;
  const jobs = getCurrentChatJobs();
  els.timerQueueAfter.replaceChildren(
    ...jobs.map((job, index) => {
      const option = document.createElement('option');
      option.value = job.id;
      option.textContent = `#${index + 1} — ${job.title || getCompactTitle(job.text || 'Сообщение', 4)}`;
      return option;
    }),
  );

  if (jobs.some((job) => job.id === previousValue)) {
    els.timerQueueAfter.value = previousValue;
  }

  const disabled = jobs.length === 0;
  els.timerQueueEnabled.disabled = disabled;
  const enabled = els.timerQueueEnabled.getAttribute('aria-pressed') === 'true';
  els.timerQueueAfter.disabled = disabled || !enabled;
  for (const input of els.timerQueueDelay) {
    input.disabled = disabled || !enabled;
  }
  for (const input of [els.timerQueueMinutes, els.timerQueueSeconds]) {
    if (input) {
      input.disabled = disabled || !enabled;
    }
  }

  if (disabled) {
    els.timerQueueEnabled.setAttribute('aria-pressed', 'false');
  }
}

function formatJobTarget(job) {
  const fanName = job.fanName || (jobMatchesCurrentChat(job) ? currentChatContext?.fanName : '') || 'Без имени';
  const chatId = job.chatId ? `ID ${job.chatId}` : 'чат не определен';
  return `${fanName} · ${chatId}`;
}

function formatTimerMode(mode) {
  return mode === 'smart-paste-send' ? 'Smart Paste' : 'Normal';
}

function formatQueueMeta(job) {
  if (!job.afterJobId) {
    return '';
  }

  const parent = scheduledJobs[job.afterJobId];
  const parentTitle = parent?.title || getCompactTitle(parent?.text || 'сообщения', 4);
  const delay = Number(job.queueDelaySeconds ?? job.delaySeconds ?? 0);
  return `после: ${parentTitle}${delay ? ` + ${formatDelay(delay)}` : ' сразу'}`;
}

function startSnippetEdit(snippetId) {
  const snippet = getSnippetById(state, snippetId);
  if (!snippet) {
    throw new Error('Script not found');
  }

  editingSnippetId = snippetId;
  els.snippetTitle.value = snippet.title;
  els.snippetContent.value = snippet.content;
  updateSnippetFormMode();
  els.snippetTitle.focus();
  setStatus('Editing script');
}

function resetSnippetForm() {
  editingSnippetId = null;
  els.snippetTitle.value = '';
  els.snippetContent.value = '';
  updateSnippetFormMode();
}

function updateSnippetFormMode() {
  els.snippetSubmit.textContent = editingSnippetId ? 'Update script' : 'Save script';
  els.snippetCancelEdit.hidden = !editingSnippetId;
}

async function applySnippetAction(snippet, mode) {
  if (mode === 'copy') {
    await copyText(snippet.content);
    setStatus('Copied');
    return;
  }

  if (['paste-send', 'smart-paste', 'smart-paste-send'].includes(mode)) {
    const result = await sendToFansly(snippet.content, mode);
    if (!result.ok) {
      throw new Error(result.error);
    }
    setStatus(mode === 'smart-paste' ? 'Smart pasted' : mode === 'smart-paste-send' ? 'Smart sent' : 'Sent');
    return;
  }

  throw new Error('Unsupported script action');
}

async function sendToFansly(text, mode) {
  if (!globalThis.chrome?.tabs) {
    return { ok: false, error: 'Chrome tabs API is unavailable' };
  }

  const tab = await getActiveTab();
  if (!tab?.id) {
    return { ok: false, error: 'Open a Fansly chat tab first' };
  }

  const response = await sendMessageToTab(tab.id, {
    type: 'SCRIPT_SHELF_APPLY_SNIPPET',
    text,
    mode,
    ...(['smart-paste', 'smart-paste-send'].includes(mode)
      ? { typeDelayMs: getSmartPasteTypeDelayMs(state) }
      : {}),
  });

  return response ?? { ok: false, error: 'Fansly did not respond' };
}

async function scheduleSnippet(snippet) {
  await scheduleTextForCurrentChat({
    text: snippet.content,
    snippetId: snippet.id,
    title: snippet.title,
    source: 'snippet',
  });
}

async function scheduleManualTimer() {
  const text = String(els.manualTimerMessage.value || '').trim();
  if (!text) {
    throw new Error('Введите сообщение для таймера');
  }

  const title = text.length > 28 ? `${text.slice(0, 28)}...` : text;
  await scheduleTextForCurrentChat({
    text,
    title,
    source: 'manual',
  });
  els.manualTimerMessage.value = '';
}

async function scheduleTextForCurrentChat({
  text,
  snippetId = '',
  title = 'Свое сообщение',
  source = 'snippet',
}) {
  if (!globalThis.chrome?.runtime?.sendMessage) {
    throw new Error('Chrome runtime API is unavailable');
  }

  const delayMinutes = Number(els.timerMinutes.value);
  const delaySecondsInput = Number(els.timerSeconds.value);
  const delaySeconds = normalizeDelaySeconds({
    minutes: delayMinutes,
    seconds: delaySecondsInput,
  });
  const mode = getSelectedTimerSendMode();
  const typeDelayMs = mode === 'smart-paste-send' ? getSmartPasteTypeDelayMs(state) : 0;
  const queueOptions = getTimerQueueOptions();
  const chatContext = await requireCurrentChatContext();

  await logExtensionEvent('popup', 'schedule_click', {
    snippetId,
    title,
    source,
    delaySeconds,
    delayMinutes,
    seconds: delaySecondsInput,
    targetUrl: chatContext.targetUrl,
    chatId: chatContext.chatId,
    fanName: chatContext.fanName,
    textLength: text.length,
    mode,
    typeDelayMs,
    afterJobId: queueOptions.afterJobId,
    queueDelaySeconds: queueOptions.queueDelaySeconds,
  });

  const response = await sendRuntimeMessage({
    type: 'SCRIPT_SHELF_SCHEDULE_SNIPPET',
    text,
    snippetId,
    title,
    source,
    delaySeconds,
    mode,
    typeDelayMs,
    ...queueOptions,
    targetUrl: chatContext.targetUrl,
    chatId: chatContext.chatId,
    fanName: chatContext.fanName,
    tabId: chatContext.tabId,
  });
  if (!response?.ok) {
    await logExtensionEvent('popup', 'schedule_response_error', {
      snippetId,
      error: response?.error,
    });
    throw new Error(response?.error || 'Could not schedule script');
  }

  await logExtensionEvent('popup', 'schedule_response_ok', {
    snippetId,
    jobId: response.job?.id,
    sendAt: response.job?.sendAt,
  });

  if (response.job?.id) {
    scheduledJobs = {
      ...scheduledJobs,
      [response.job.id]: response.job,
    };
    render();
  }

  setStatus(
    queueOptions.afterJobId
      ? `Queued after message${queueOptions.queueDelaySeconds ? ` + ${formatDelay(queueOptions.queueDelaySeconds)}` : ''}`
      : `Scheduled in ${formatDelay(delaySeconds)}`,
  );
}

function getSelectedTimerSendMode() {
  return [...els.timerSendMode].find((input) => input.checked)?.value === 'smart-paste-send'
    ? 'smart-paste-send'
    : 'paste-send';
}

function getTimerQueueOptions() {
  if (els.timerQueueEnabled?.getAttribute('aria-pressed') !== 'true') {
    return {};
  }

  const afterJobId = els.timerQueueAfter?.value || '';
  if (!afterJobId) {
    throw new Error('Выберите сообщение в очереди');
  }

  const customMinutes = Number(els.timerQueueMinutes?.value ?? 0);
  const customSeconds = Number(els.timerQueueSeconds?.value ?? 0);
  const queueDelaySeconds = customMinutes > 0 || customSeconds > 0
    ? normalizeDelaySeconds({ minutes: customMinutes, seconds: customSeconds })
    : Number([...els.timerQueueDelay].find((input) => input.checked)?.value ?? 0);

  return { afterJobId, queueDelaySeconds };
}

async function cancelScheduledSnippet(snippet) {
  if (!globalThis.chrome?.runtime?.sendMessage) {
    throw new Error('Chrome runtime API is unavailable');
  }

  await logExtensionEvent('popup', 'cancel_click', {
    snippetId: snippet.id,
    title: snippet.title,
    targetUrl: currentChatContext?.targetUrl,
    chatId: currentChatContext?.chatId,
  });

  const response = await sendRuntimeMessage({
    type: 'SCRIPT_SHELF_CANCEL_SCHEDULED_SNIPPET',
    text: snippet.content,
    snippetId: snippet.id,
    targetUrl: currentChatContext?.targetUrl,
    chatId: currentChatContext?.chatId,
  });
  if (!response?.ok) {
    await logExtensionEvent('popup', 'cancel_response_error', {
      snippetId: snippet.id,
      error: response?.error,
    });
    throw new Error(response?.error || 'Could not cancel timer');
  }

  await logExtensionEvent('popup', 'cancel_response_ok', {
    snippetId: snippet.id,
    cancelledIds: response.cancelledIds,
  });

  const cancelledIds = new Set(response.cancelledIds ?? []);
  scheduledJobs = Object.fromEntries(
    Object.entries(scheduledJobs).filter(([id]) => !cancelledIds.has(id)),
  );
  render();
  setStatus('Timer cancelled');
}

async function cancelScheduledJob(jobId) {
  if (!globalThis.chrome?.runtime?.sendMessage) {
    throw new Error('Chrome runtime API is unavailable');
  }
  if (!jobId) {
    throw new Error('Timer id is missing');
  }

  await logExtensionEvent('popup', 'cancel_job_click', { jobId });

  const response = await sendRuntimeMessage({
    type: 'SCRIPT_SHELF_CANCEL_SCHEDULED_SNIPPET',
    jobId,
  });
  if (!response?.ok) {
    throw new Error(response?.error || 'Could not cancel timer');
  }

  const cancelledIds = new Set(response.cancelledIds ?? []);
  scheduledJobs = Object.fromEntries(
    Object.entries(scheduledJobs).filter(([id]) => !cancelledIds.has(id)),
  );
  render();
  setStatus('Timer cancelled');
}

function isSnippetScheduled(snippet) {
  return Boolean(getNextJobForSnippet(snippet));
}

function getNextJobForSnippet(snippet) {
  return getCurrentChatJobs()
    .filter((job) => jobMatchesSnippet(job, {
      id: snippet.id,
      text: snippet.content,
    }))
    .sort((first, second) => first.sendAt - second.sendAt)[0] ?? null;
}

function getCurrentChatJobs() {
  return Object.values(scheduledJobs)
    .filter((job) => jobMatchesCurrentChat(job))
    .sort((first, second) => first.sendAt - second.sendAt);
}

function jobMatchesCurrentChat(job) {
  if (!currentChatContext?.chatId) {
    return !job.chatId && !job.targetUrl;
  }

  if (job.chatId) {
    return String(job.chatId) === String(currentChatContext.chatId);
  }

  if (job.targetUrl) {
    return normalizeTargetUrl(job.targetUrl) === currentChatContext.targetUrl;
  }

  return false;
}

function sendRuntimeMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        resolve({ ok: false, error: error.message });
        return;
      }
      resolve(response);
    });
  });
}

function formatDelay(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes && seconds) {
    return `${minutes} min ${seconds} sec`;
  }
  if (minutes) {
    return `${minutes} min`;
  }

  return `${seconds} sec`;
}

function startCountdownUpdates() {
  window.clearInterval(countdownTimer);
  countdownTimer = window.setInterval(() => {
    updateTimerDisplays();
    updateSnippetTimerDisplays();
    updateTimerJobDisplays();
  }, 1000);
}

function updateTimerDisplays() {
  const nextJob = getCurrentChatJobs()[0] ?? null;
  if (!els.timerCountdown) {
    return;
  }

  if (!nextJob) {
    els.timerCountdown.hidden = true;
    els.timerCountdown.textContent = '';
    return;
  }

  els.timerCountdown.hidden = false;
  els.timerCountdown.textContent = formatJobCountdown(nextJob);
  els.timerCountdown.title = nextJob.title || nextJob.fanName || '';
}

function updateSnippetTimerDisplays() {
  for (const element of document.querySelectorAll('[data-snippet-timer-countdown]')) {
    const snippetId = element.dataset.snippetTimerCountdown;
    const selectedFolder = getSelectedFolder(state);
    const snippet = selectedFolder?.snippets.find((item) => item.id === snippetId);
    const job = snippet ? getNextJobForSnippet(snippet) : null;
    if (!job) {
      element.remove();
      continue;
    }
    element.textContent = `| ${formatJobCountdown(job)}`;
  }
}

function updateTimerJobDisplays() {
  if (activeView !== 'timer') {
    return;
  }

  for (const element of document.querySelectorAll('[data-timer-job-countdown]')) {
    const job = scheduledJobs[element.dataset.timerJobCountdown];
    if (!job) {
      element.closest('.timer-job')?.remove();
      continue;
    }
    element.textContent = formatJobCountdown(job);
  }
}

function formatJobCountdown(job) {
  if (job?.afterJobId || job?.status === 'waiting') {
    return 'ждет';
  }

  return formatCountdown(job?.sendAt);
}

function formatCountdown(sendAt, now = Date.now()) {
  const remainingSeconds = Math.max(0, Math.ceil((Number(sendAt) - now) / 1000));
  if (remainingSeconds <= 0) {
    return 'отправка...';
  }

  const hours = Math.floor(remainingSeconds / 3600);
  const minutes = Math.floor((remainingSeconds % 3600) / 60);
  const seconds = remainingSeconds % 60;
  if (hours) {
    return `${hours}:${padTime(minutes)}:${padTime(seconds)}`;
  }

  return `${padTime(minutes)}:${padTime(seconds)}`;
}

function padTime(value) {
  return String(value).padStart(2, '0');
}

async function requireCurrentChatContext() {
  currentChatContext = await getCurrentChatContext();
  if (!currentChatContext?.chatId) {
    throw new Error('Open a Fansly chat tab first');
  }

  return currentChatContext;
}

async function getCurrentChatContext() {
  const tab = await getActiveTab();
  if (!tab?.id) {
    return null;
  }

  const targetUrl = normalizeTargetUrl(tab.url ?? '');
  const chatId = getFanslyChatId(targetUrl);
  const fallbackContext = {
    tabId: tab.id,
    targetUrl,
    chatId,
    fanName: '',
  };

  if (!chatId) {
    return fallbackContext;
  }

  const response = await sendMessageToTab(tab.id, {
    type: 'SCRIPT_SHELF_GET_CHAT_CONTEXT',
  });

  if (!response?.ok) {
    return fallbackContext;
  }

  return {
    ...fallbackContext,
    targetUrl: normalizeTargetUrl(response.targetUrl || targetUrl),
    chatId: response.chatId || chatId,
    fanName: response.fanName || '',
  };
}

function getActiveTab() {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(tabs[0] ?? null);
    });
  });
}

function sendMessageToTab(tabId, message) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        resolve({
          ok: false,
          error: 'Open a Fansly chat tab and reload the extension',
        });
        return;
      }
      resolve(response);
    });
  });
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.append(textarea);
  textarea.select();

  const copied = document.execCommand('copy');
  textarea.remove();

  if (!copied) {
    throw new Error('Copy failed');
  }
}

function setStatus(message, isError = false) {
  window.clearTimeout(statusTimer);
  els.status.textContent = message;
  els.status.style.color = isError ? 'var(--danger-text)' : 'var(--muted)';

  if (message) {
    statusTimer = window.setTimeout(() => {
      els.status.textContent = '';
    }, 1800);
  }
}

function exportState() {
  const backup = {
    exportedAt: new Date().toISOString(),
    app: 'Script Shelf',
    version: 1,
    state,
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `script-shelf-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
