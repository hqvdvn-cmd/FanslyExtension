export const DEFAULT_SMART_PASTE_SPEED_PERCENT = 50;
export const MIN_SMART_PASTE_SPEED_PERCENT = 0;
export const MAX_SMART_PASTE_SPEED_PERCENT = 100;
export const SMART_PASTE_FAST_DELAY_MS = 70;
export const SMART_PASTE_BALANCED_DELAY_MS = 140;
export const SMART_PASTE_SLOW_DELAY_MS = 280;
export const DEFAULT_TIMER_SEND_MODE = 'paste-send';

export function createInitialState() {
  return {
    folders: [],
    selectedFolderId: null,
    theme: 'light',
    timerMinutes: 30,
    timerSeconds: 0,
    timerSendMode: DEFAULT_TIMER_SEND_MODE,
    smartPasteSpeedPercent: DEFAULT_SMART_PASTE_SPEED_PERCENT,
  };
}

export function normalizeState(value) {
  if (!value || !Array.isArray(value.folders)) {
    return createInitialState();
  }

  const folders = value.folders.map((folder) => ({
    id: String(folder.id),
    name: String(folder.name || 'Untitled'),
    createdAt: folder.createdAt || new Date().toISOString(),
    snippets: Array.isArray(folder.snippets)
      ? folder.snippets.map((snippet) => ({
          id: String(snippet.id),
          title: String(snippet.title || 'Untitled'),
          content: String(snippet.content || ''),
          createdAt: snippet.createdAt || new Date().toISOString(),
        }))
      : [],
  }));

  const selectedFolderId = folders.some((folder) => folder.id === value.selectedFolderId)
    ? value.selectedFolderId
    : folders[0]?.id ?? null;

  const theme = value.theme === 'light' ? 'light' : 'dark';
  const timerMinutes = normalizeTimerNumber(value.timerMinutes, 30, 0, 1440);
  const timerSeconds = normalizeTimerNumber(value.timerSeconds, 0, 0, 59);
  const timerSendMode = normalizeTimerSendMode(value.timerSendMode);
  const smartPasteSpeedPercent = normalizeSmartPasteSpeedPercent(value.smartPasteSpeedPercent);
  return {
    folders,
    selectedFolderId,
    theme,
    timerMinutes,
    timerSeconds,
    timerSendMode,
    smartPasteSpeedPercent,
  };
}

export function addFolder(state, name, deps = {}) {
  const trimmedName = name.trim();
  if (!trimmedName) {
    throw new Error('Folder name is required');
  }

  const folder = {
    id: getId(deps, 'folder'),
    name: trimmedName,
    snippets: [],
    createdAt: getNow(deps),
  };

  return {
    ...state,
    folders: [...state.folders, folder],
    selectedFolderId: state.selectedFolderId ?? folder.id,
  };
}

export function selectFolder(state, folderId) {
  if (!state.folders.some((folder) => folder.id === folderId)) {
    throw new Error('Folder not found');
  }

  return {
    ...state,
    selectedFolderId: folderId,
  };
}

export function addSnippetToFolder(state, folderId, snippet, deps = {}) {
  const title = snippet.title.trim();
  const content = snippet.content.trim();

  if (!title) {
    throw new Error('Script title is required');
  }
  if (!content) {
    throw new Error('Script content is required');
  }
  if (!state.folders.some((folder) => folder.id === folderId)) {
    throw new Error('Folder not found');
  }

  const nextSnippet = {
    id: getId(deps, 'snippet'),
    title,
    content,
    createdAt: getNow(deps),
  };

  return {
    ...state,
    folders: state.folders.map((folder) =>
      folder.id === folderId
        ? { ...folder, snippets: [...folder.snippets, nextSnippet] }
        : folder,
    ),
  };
}

export function deleteFolder(state, folderId) {
  const folders = state.folders.filter((folder) => folder.id !== folderId);
  const selectedFolderId =
    state.selectedFolderId === folderId ? folders[0]?.id ?? null : state.selectedFolderId;

  return { ...state, folders, selectedFolderId };
}

export function setTheme(state, theme) {
  if (!['dark', 'light'].includes(theme)) {
    throw new Error('Theme must be dark or light');
  }

  return {
    ...state,
    theme,
  };
}

export function setTimerDelay(state, { minutes, seconds }) {
  const timerMinutes = normalizeTimerNumber(minutes, null, 0, 1440);
  const timerSeconds = normalizeTimerNumber(seconds, null, 0, 59);

  if (timerMinutes + timerSeconds === 0) {
    throw new Error('Timer must be at least 1 second');
  }

  return {
    ...state,
    timerMinutes,
    timerSeconds,
  };
}

export function setTimerSendMode(state, mode) {
  return {
    ...state,
    timerSendMode: normalizeTimerSendMode(mode, null),
  };
}

export function setSmartPasteSpeed(state, speedPercent) {
  return {
    ...state,
    smartPasteSpeedPercent: normalizeSmartPasteSpeedPercent(speedPercent, null),
  };
}

export function getSmartPasteTypeDelayMs(state) {
  const speedPercent = normalizeSmartPasteSpeedPercent(state?.smartPasteSpeedPercent);
  if (speedPercent <= 50) {
    const ratio = speedPercent / 50;
    return Math.round(
      SMART_PASTE_SLOW_DELAY_MS -
      (SMART_PASTE_SLOW_DELAY_MS - SMART_PASTE_BALANCED_DELAY_MS) * ratio,
    );
  }

  const ratio = (speedPercent - 50) / 50;
  return Math.round(
    SMART_PASTE_BALANCED_DELAY_MS -
    (SMART_PASTE_BALANCED_DELAY_MS - SMART_PASTE_FAST_DELAY_MS) * ratio,
  );
}

export function deleteSnippet(state, folderId, snippetId) {
  return {
    ...state,
    folders: state.folders.map((folder) =>
      folder.id === folderId
        ? {
            ...folder,
            snippets: folder.snippets.filter((snippet) => snippet.id !== snippetId),
          }
        : folder,
    ),
  };
}

export function editSnippet(state, folderId, snippetId, snippet) {
  const title = snippet.title.trim();
  const content = snippet.content.trim();

  if (!title) {
    throw new Error('Script title is required');
  }
  if (!content) {
    throw new Error('Script content is required');
  }

  const folder = state.folders.find((item) => item.id === folderId);
  if (!folder) {
    throw new Error('Folder not found');
  }
  if (!folder.snippets.some((item) => item.id === snippetId)) {
    throw new Error('Script not found');
  }

  return {
    ...state,
    folders: state.folders.map((item) =>
      item.id === folderId
        ? {
            ...item,
            snippets: item.snippets.map((existing) =>
              existing.id === snippetId ? { ...existing, title, content } : existing,
            ),
          }
        : item,
    ),
  };
}

export function getSelectedFolder(state) {
  return state.folders.find((folder) => folder.id === state.selectedFolderId) ?? null;
}

export function getSnippetById(state, snippetId) {
  for (const folder of state.folders) {
    const snippet = folder.snippets.find((item) => item.id === snippetId);
    if (snippet) {
      return snippet;
    }
  }

  return null;
}

function getId(deps, prefix) {
  if (deps.id) {
    return deps.id();
  }

  if (globalThis.crypto?.randomUUID) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }

  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function getNow(deps) {
  return deps.now ? deps.now() : new Date().toISOString();
}

function normalizeTimerNumber(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    if (fallback == null) {
      throw new Error('Timer value is invalid');
    }
    return fallback;
  }

  return parsed;
}

function normalizeSmartPasteSpeedPercent(value, fallback = DEFAULT_SMART_PASTE_SPEED_PERCENT) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < MIN_SMART_PASTE_SPEED_PERCENT || parsed > MAX_SMART_PASTE_SPEED_PERCENT) {
    if (fallback == null) {
      throw new Error('Smart Paste speed is invalid');
    }
    return fallback;
  }

  return parsed;
}

function normalizeTimerSendMode(value, fallback = DEFAULT_TIMER_SEND_MODE) {
  if (['paste-send', 'smart-paste-send'].includes(value)) {
    return value;
  }

  if (fallback == null) {
    throw new Error('Timer send mode is invalid');
  }

  return fallback;
}
