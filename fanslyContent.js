let automationApi = null;

const ready = import(chrome.runtime.getURL('fanslyAutomation.js')).then((api) => {
  automationApi = api;
  logContentEvent('automation_loaded');
});

const STATE_STORAGE_KEY = 'scriptShelfState';
const SCHEDULE_STORAGE_KEY = 'scriptShelfScheduledMessages';
const DEFAULT_TIMER_MINUTES = 30;
const DEFAULT_TIMER_SECONDS = 0;
const DEFAULT_TIMER_SEND_MODE = 'paste-send';
const DEFAULT_SMART_PASTE_SPEED_PERCENT = 50;
const SMART_PASTE_FAST_DELAY_MS = 70;
const SMART_PASTE_BALANCED_DELAY_MS = 140;
const SMART_PASTE_SLOW_DELAY_MS = 280;
const CHAT_TIMER_BUTTON_CLASS = 'script-shelf-chat-timer-button';
const CHAT_TIMER_MENU_CLASS = 'script-shelf-chat-timer-menu';
const CHAT_TIMER_PRESETS = [
  { label: '10 сек', minutes: 0, seconds: 10 },
  { label: '30 сек', minutes: 0, seconds: 30 },
  { label: '1 мин', minutes: 1, seconds: 0 },
  { label: '5 мин', minutes: 5, seconds: 0 },
  { label: '15 мин', minutes: 15, seconds: 0 },
  { label: '30 мин', minutes: 30, seconds: 0 },
];

let activeTimerMenu = null;
let activeTimerMenuButton = null;
let timerMenuListenersBound = false;
let timerIndicatorInterval = null;

setupComposerTimerButton();
setupComposerTimerIndicatorUpdates();
setupClipboardHotkeys();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'SCRIPT_SHELF_GET_CHAT_CONTEXT') {
    const context = getChatContext();
    logContentEvent('chat_context_requested', context);
    sendResponse({ ok: true, ...context });
    return false;
  }

  if (message?.type === 'SCRIPT_SHELF_APPLY_CLIPBOARD') {
    logContentEvent('clipboard_apply_received', {
      mode: message.mode,
      typeDelayMs: message.typeDelayMs,
    });
    applyClipboardText(message)
      .then((result) => {
        logContentEvent('clipboard_apply_result', { result });
        sendResponse(result);
      })
      .catch((error) => {
        logContentEvent('clipboard_apply_error', {
          error: describeContentError(error),
        });
        sendResponse({
          ok: false,
          error: error.message || 'Clipboard Smart Paste failed',
        });
      });

    return true;
  }

  if (message?.type !== 'SCRIPT_SHELF_APPLY_SNIPPET') {
    return false;
  }

  logContentEvent('apply_snippet_received', {
    mode: message.mode,
    textLength: String(message.text || '').length,
    typeDelayMs: message.typeDelayMs,
    sendDelayMs: message.sendDelayMs,
    url: location.href,
    hidden: document.hidden,
  });

  ready
    .then(async () => {
      const targetValidation = automationApi.validateScheduledTarget(message, getChatContext());
      if (!targetValidation.ok) {
        logContentEvent('apply_snippet_target_mismatch', {
          error: targetValidation.error,
          expectedChatId: message.expectedChatId,
          expectedTargetUrl: message.expectedTargetUrl,
          current: getChatContext(),
        });
        sendResponse(targetValidation);
        return;
      }

      const result = await automationApi.applySnippetToPage(document, message);
      logContentEvent('apply_snippet_result', { result });
      sendResponse(result);
    })
    .catch((error) => {
      logContentEvent('apply_snippet_error', {
        error: describeContentError(error),
      });
      sendResponse({
        ok: false,
        error: error.message || 'Fansly automation failed',
      });
    });

  return true;
});

function logContentEvent(event, details = {}) {
  try {
    if (!chrome.runtime?.id) {
      return;
    }

    chrome.runtime.sendMessage({
      type: 'SCRIPT_SHELF_LOG_EVENT',
      source: 'content',
      event,
      details,
    })?.catch?.(() => {});
  } catch {
    // Logging is best-effort. It must not break Fansly automation when Chrome
    // invalidates an old content script after extension reload.
  }
}

function describeContentError(error) {
  return {
    name: String(error?.name || 'Error'),
    message: String(error?.message || error),
    stack: String(error?.stack || '').slice(0, 1200),
  };
}

function getChatContext() {
  return {
    targetUrl: normalizeTargetUrl(location.href),
    chatId: location.pathname.match(/\/messages\/(\d+)/i)?.[1] ?? '',
    fanName: findFanName(),
  };
}

function findFanName() {
  const activeConversationName = findActiveConversationDisplayName();
  if (activeConversationName) {
    return activeConversationName;
  }

  return findBestDisplayName([
    'span[appaccountcard].display-name',
    '[appaccountcard].display-name',
  ]) ||
    findFanNameNearChatHeader() ||
    findBestDisplayName([
      '.display-name',
      '[class*="display-name"]',
    ]);
}

function findActiveConversationDisplayName() {
  const route = document.querySelector('app-messages-conversation-route');
  if (!route) {
    return '';
  }

  const selectors = [
    'app-account-username span[appaccountcard].display-name',
    'span[appaccountcard].display-name',
    '[appaccountcard].display-name',
  ];
  const names = dedupeFanNames(
    selectors.flatMap((selector) => {
      return [...route.querySelectorAll(selector)]
        .map((element) => ({
          text: normalizeFanNameText(element.textContent),
          rect: element.getBoundingClientRect(),
        }))
        .filter(({ text, rect }) => text && isVisibleRect(rect));
    }),
  );

  const headerNames = names.filter(({ rect }) => isInConversationHeader(rect));
  const candidates = headerNames.length ? headerNames : names;

  return candidates
    .sort((first, second) => {
      return first.rect.top - second.rect.top || first.rect.left - second.rect.left;
    })[0]?.text ?? '';
}

function findBestDisplayName(selectors) {
  const visibleNames = dedupeFanNames(
    selectors.flatMap((selector) => {
      return [...document.querySelectorAll(selector)]
        .map((element) => ({
          text: normalizeFanNameText(element.textContent),
          rect: element.getBoundingClientRect(),
        }))
        .filter(({ text, rect }) => text && isVisibleRect(rect));
    }),
  );

  const headerNames = visibleNames.filter(({ rect }) => isInChatHeader(rect));
  const names = headerNames.length ? headerNames : visibleNames;

  return names
    .sort((first, second) => {
      return distanceToHeaderAnchor(first.rect) - distanceToHeaderAnchor(second.rect);
    })[0]?.text ?? '';
}

function findFanNameNearChatHeader() {
  const visibleElements = [...document.querySelectorAll('span, a, div')]
    .map((element) => ({
      element,
      text: normalizeFanNameText(element.textContent),
      rect: element.getBoundingClientRect(),
    }))
    .filter(({ text, rect }) => {
      return text &&
        text.length <= 48 &&
        isVisibleRect(rect) &&
        rect.top >= 0 &&
        rect.top <= 135 &&
        rect.left >= 36 &&
        rect.left <= Math.min(520, window.innerWidth * 0.55) &&
        looksLikeFanName(text);
    });

  const galleryAnchored = visibleElements.find(({ element }) => {
    const parentText = element.parentElement?.textContent || '';
    const grandParentText = element.parentElement?.parentElement?.textContent || '';
    return /\bGallery\b/i.test(parentText) || /\bGallery\b/i.test(grandParentText);
  });
  if (galleryAnchored) {
    return galleryAnchored.text;
  }

  return visibleElements
    .sort((first, second) => {
      return distanceToHeaderAnchor(first.rect) - distanceToHeaderAnchor(second.rect);
    })[0]?.text ?? '';
}

function isInChatHeader(rect) {
  return rect.top >= 0 &&
    rect.top <= 155 &&
    rect.left >= 32 &&
    rect.left <= Math.min(560, window.innerWidth * 0.55);
}

function isInConversationHeader(rect) {
  return rect.top >= 0 &&
    rect.top <= 150 &&
    rect.left >= 0 &&
    rect.left <= window.innerWidth;
}

function normalizeFanNameText(text = '') {
  return String(text)
    .replace(/\bGallery\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function looksLikeFanName(text) {
  if (!/[A-Za-zА-Яа-я]/.test(text)) {
    return false;
  }

  return !/^(online|offline|settings|help|import|export|timer|scripts|message|messages)$/i.test(text) &&
    !/[.!?]{2,}/.test(text) &&
    text.split(' ').length <= 5;
}

function isVisibleRect(rect) {
  return rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth;
}

function dedupeFanNames(names) {
  const seen = new Set();
  const result = [];
  for (const name of names) {
    const key = name.text.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(name);
  }
  return result;
}

function distanceToHeaderAnchor(rect) {
  const anchorX = 96;
  const anchorY = 92;
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  return Math.hypot(x - anchorX, y - anchorY);
}

function normalizeTargetUrl(url = '') {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    parsed.search = '';
    return parsed.toString();
  } catch {
    return String(url || '').split('#')[0].split('?')[0];
  }
}

async function applyClipboardText(message, clipboardText = null) {
  const mode = message?.mode;
  if (!['smart-paste', 'smart-paste-send'].includes(mode)) {
    throw new Error('Unsupported clipboard action');
  }
  if (!navigator.clipboard?.readText) {
    throw new Error('Clipboard read is unavailable');
  }

  const text = clipboardText ?? await navigator.clipboard.readText();
  if (!String(text).trim()) {
    throw new Error('Clipboard is empty');
  }

  await ready;
  const result = await automationApi.applySnippetToPage(document, {
    type: 'SCRIPT_SHELF_APPLY_SNIPPET',
    text,
    mode,
    typeDelayMs: message?.typeDelayMs,
  });

  if (!result?.ok) {
    throw new Error(result?.error || 'Fansly automation failed');
  }

  return result;
}

function setupClipboardHotkeys() {
  document.addEventListener('keydown', (event) => {
    const mode = getClipboardHotkeyMode(event);
    if (!mode) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    void applyClipboardHotkey(mode);
  }, true);
}

function getClipboardHotkeyMode(event) {
  if (
    !event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.repeat ||
    event.defaultPrevented
  ) {
    return '';
  }

  if (event.code === 'KeyV' || String(event.key || '').toLowerCase() === 'v') {
    return 'smart-paste-send';
  }

  if (event.code === 'KeyB' || String(event.key || '').toLowerCase() === 'b') {
    return 'smart-paste';
  }

  return '';
}

async function applyClipboardHotkey(mode) {
  try {
    logContentEvent('clipboard_hotkey_received', { mode });
    if (!navigator.clipboard?.readText) {
      throw new Error('Clipboard read is unavailable');
    }

    const text = await navigator.clipboard.readText();
    const typeDelayMs = await getSavedSmartPasteTypeDelayMs();
    const result = await applyClipboardText({ mode, typeDelayMs }, text);
    logContentEvent('clipboard_hotkey_result', { mode, result });
  } catch (error) {
    logContentEvent('clipboard_hotkey_error', {
      mode,
      error: describeContentError(error),
    });
  }
}

async function getSavedSmartPasteTypeDelayMs() {
  const result = await chrome.storage.local.get(STATE_STORAGE_KEY);
  const state = result[STATE_STORAGE_KEY] ?? {};
  const speedPercent = normalizeSmartPasteSpeedPercent(state.smartPasteSpeedPercent);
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

function normalizeSmartPasteSpeedPercent(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100) {
    return DEFAULT_SMART_PASTE_SPEED_PERCENT;
  }

  return parsed;
}

function setupComposerTimerButton() {
  injectComposerTimerButton();

  const observer = new MutationObserver(() => {
    injectComposerTimerButton();
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
}

function injectComposerTimerButton() {
  ensureComposerTimerStyles();

  const sendButton = findVisibleSendButton();
  if (!sendButton) {
    return;
  }
  if (sendButton.dataset.scriptShelfTimerBound === 'true') {
    const sibling = sendButton.nextElementSibling;
    if (sibling?.dataset?.scriptShelfTimerButton === 'true' && sibling.isConnected) {
      return;
    }
    delete sendButton.dataset.scriptShelfTimerBound;
  }

  const timerButton = document.createElement('button');
  timerButton.type = 'button';
  timerButton.className = CHAT_TIMER_BUTTON_CLASS;
  timerButton.dataset.scriptShelfTimerButton = 'true';
  timerButton.setAttribute('aria-label', 'Поставить сообщение на таймер');
  timerButton.setAttribute('title', 'Поставить сообщение на таймер');
  timerButton.innerHTML = `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5"></circle>
      <path d="M12 7.5v5l3.4 2"></path>
    </svg>
    <span class="script-shelf-chat-timer-countdown" data-timer-countdown hidden></span>
  `;

  timerButton.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    void toggleComposerTimerMenu(timerButton);
  });

  sendButton.dataset.scriptShelfTimerBound = 'true';
  sendButton.insertAdjacentElement('afterend', timerButton);
  void updateComposerTimerIndicators();
}

function ensureComposerTimerStyles() {
  if (document.getElementById('script-shelf-chat-timer-style')) {
    return;
  }

  const style = document.createElement('style');
  style.id = 'script-shelf-chat-timer-style';
  style.textContent = `
    .${CHAT_TIMER_BUTTON_CLASS} {
      width: 42px;
      height: 42px;
      display: inline-grid;
      place-items: center;
      flex: 0 0 auto;
      margin-left: 6px;
      border: 0;
      border-radius: 50%;
      background: rgba(38, 51, 72, 0.92);
      color: #a9bdd8;
      cursor: pointer;
      font: 700 11px/1 Inter, Arial, sans-serif;
      transition: background-color 140ms ease, color 140ms ease, transform 140ms ease;
    }

    .${CHAT_TIMER_BUTTON_CLASS}.timer-has-active {
      width: auto;
      min-width: 62px;
      grid-template-columns: 18px auto;
      column-gap: 5px;
      padding: 0 9px;
      border-radius: 999px;
      color: #06120d;
      background: #25d982;
    }

    .${CHAT_TIMER_BUTTON_CLASS}:hover {
      background: rgba(43, 119, 255, 0.95);
      color: #ffffff;
    }

    .${CHAT_TIMER_BUTTON_CLASS}[data-state="pending"] {
      color: #ffffff;
      background: rgba(43, 119, 255, 0.95);
      transform: scale(0.96);
    }

    .${CHAT_TIMER_BUTTON_CLASS}[data-state="scheduled"] {
      color: #06120d;
      background: #25d982;
    }

    .${CHAT_TIMER_BUTTON_CLASS}[data-state="error"] {
      color: #ffffff;
      background: #ff5b6e;
    }

    .${CHAT_TIMER_BUTTON_CLASS} svg {
      width: 22px;
      height: 22px;
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .${CHAT_TIMER_BUTTON_CLASS}.timer-has-active svg {
      width: 18px;
      height: 18px;
    }

    .${CHAT_TIMER_BUTTON_CLASS} .script-shelf-chat-timer-countdown {
      white-space: nowrap;
      color: currentColor;
      font-size: 11px;
      font-weight: 900;
    }

    .${CHAT_TIMER_MENU_CLASS} {
      position: fixed;
      z-index: 2147483647;
      width: min(760px, calc(100vw - 24px));
      max-height: min(720px, calc(100vh - 24px));
      display: grid;
      grid-template-columns: 222px minmax(360px, 1fr);
      gap: 10px;
      padding: 12px;
      border: 1px solid rgba(122, 148, 190, 0.34);
      border-radius: 14px;
      background: rgba(16, 22, 34, 0.98);
      color: #eef5ff;
      box-shadow: 0 18px 44px rgba(0, 0, 0, 0.42);
      font-family: Inter, Arial, sans-serif;
      font-size: 13px;
      overflow: auto;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-sidebar,
    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-panel {
      display: grid;
      align-content: start;
      gap: 10px;
      min-width: 0;
    }

    .${CHAT_TIMER_MENU_CLASS} strong {
      font-size: 13px;
      line-height: 1.2;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-presets {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px;
    }

    .${CHAT_TIMER_MENU_CLASS} button {
      border: 1px solid rgba(122, 148, 190, 0.32);
      border-radius: 9px;
      background: rgba(43, 119, 255, 0.12);
      color: #eef5ff;
      padding: 8px 7px;
      cursor: pointer;
      font: inherit;
      font-weight: 700;
    }

    .${CHAT_TIMER_MENU_CLASS} button:hover {
      background: rgba(43, 119, 255, 0.38);
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-custom {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 7px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-custom[hidden] {
      display: none;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-mode {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 7px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-schedule-mode {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 7px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-clock {
      display: grid;
      gap: 6px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-clock[hidden] {
      display: none;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-queue {
      display: grid;
      gap: 7px;
      padding: 9px;
      border: 1px solid rgba(122, 148, 190, 0.32);
      border-radius: 10px;
      background: rgba(4, 9, 16, 0.34);
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-queue-toggle {
      min-height: 32px;
      border: 1px solid rgba(122, 148, 190, 0.32);
      border-radius: 9px;
      background: rgba(43, 119, 255, 0.12);
      color: #eef5ff;
      font-size: 12px;
      font-weight: 800;
      cursor: pointer;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-queue-toggle[aria-pressed="true"] {
      border-color: #2b77ff;
      background: #2b77ff;
      color: #ffffff;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-queue select {
      width: 100%;
      min-width: 0;
      border: 1px solid rgba(122, 148, 190, 0.34);
      border-radius: 8px;
      background: rgba(4, 9, 16, 0.96);
      color: #eef5ff;
      padding: 7px;
      outline: none;
      font: inherit;
      font-size: 12px;
      font-weight: 700;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-queue-delay {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-queue-custom {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }

    .${CHAT_TIMER_MENU_CLASS} label {
      display: grid;
      gap: 4px;
      color: #a9bdd8;
      font-size: 11px;
      font-weight: 700;
    }

    .${CHAT_TIMER_MENU_CLASS} input {
      width: 100%;
      min-width: 0;
      border: 1px solid rgba(122, 148, 190, 0.34);
      border-radius: 8px;
      background: rgba(4, 9, 16, 0.96);
      color: #eef5ff;
      padding: 7px;
      outline: none;
      font: inherit;
      font-weight: 800;
    }

    .${CHAT_TIMER_MENU_CLASS} textarea {
      width: 100%;
      min-height: 78px;
      resize: vertical;
      border: 1px solid rgba(122, 148, 190, 0.34);
      border-radius: 10px;
      background: rgba(4, 9, 16, 0.96);
      color: #eef5ff;
      padding: 10px;
      outline: none;
      font: inherit;
      font-weight: 700;
      line-height: 1.35;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-mode label {
      place-items: center;
      min-height: 30px;
      border: 1px solid rgba(122, 148, 190, 0.32);
      border-radius: 9px;
      background: rgba(43, 119, 255, 0.12);
      color: #eef5ff;
      cursor: pointer;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-schedule-mode label {
      place-items: center;
      min-height: 30px;
      border: 1px solid rgba(122, 148, 190, 0.32);
      border-radius: 9px;
      background: rgba(43, 119, 255, 0.12);
      color: #eef5ff;
      cursor: pointer;
      font-size: 12px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-queue-delay label {
      place-items: center;
      min-height: 30px;
      border: 1px solid rgba(122, 148, 190, 0.32);
      border-radius: 9px;
      background: rgba(43, 119, 255, 0.12);
      color: #eef5ff;
      cursor: pointer;
      font-size: 11px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-mode input,
    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-schedule-mode input,
    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-queue-delay input,
    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-mode input,
    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-delay input {
      position: absolute;
      opacity: 0;
      pointer-events: none;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-mode label:has(input:checked),
    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-schedule-mode label:has(input:checked),
    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-queue-delay label:has(input:checked),
    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-mode label:has(input:checked),
    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-delay label:has(input:checked) {
      border-color: #2b77ff;
      background: #2b77ff;
      color: #ffffff;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-submit {
      width: 100%;
      background: #2b77ff;
      color: #ffffff;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-timer-hint {
      color: #a9bdd8;
      font-size: 11px;
      line-height: 1.25;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-active-timers {
      display: grid;
      gap: 6px;
      padding-top: 9px;
      border-top: 1px solid rgba(122, 148, 190, 0.22);
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-active-timers-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      color: #a9bdd8;
      font-size: 11px;
      font-weight: 800;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-active-timer {
      display: grid;
      grid-template-columns: 44px 1fr 26px;
      align-items: center;
      gap: 7px;
      padding: 7px;
      border-radius: 9px;
      background: rgba(122, 148, 190, 0.1);
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-active-timer-time {
      color: #25d982;
      font-size: 11px;
      font-weight: 900;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-active-timer-text {
      overflow: hidden;
      color: #eef5ff;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 11px;
      font-weight: 700;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-active-timer-cancel {
      width: 26px;
      height: 26px;
      display: grid;
      place-items: center;
      padding: 0;
      border-color: rgba(255, 91, 110, 0.36);
      background: rgba(255, 91, 110, 0.16);
      color: #ff9aa6;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-panel {
      padding: 10px;
      border: 1px solid rgba(122, 148, 190, 0.28);
      border-radius: 12px;
      background: rgba(4, 9, 16, 0.22);
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-title {
      color: #eef5ff;
      font-size: 18px;
      font-weight: 900;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-count {
      padding: 4px 8px;
      border-radius: 999px;
      background: rgba(122, 148, 190, 0.16);
      color: #a9bdd8;
      font-size: 11px;
      font-weight: 900;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-compose {
      display: grid;
      gap: 9px;
      padding: 10px;
      border: 1px solid rgba(122, 148, 190, 0.28);
      border-radius: 12px;
      background: rgba(12, 22, 38, 0.74);
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-controls {
      display: grid;
      grid-template-columns: 132px 1fr 96px;
      gap: 8px;
      align-items: end;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-mode,
    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-delay {
      display: grid;
      gap: 6px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-mode {
      grid-template-columns: 1fr 1fr;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-delay {
      grid-template-columns: repeat(4, 1fr);
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-mode label,
    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-delay label {
      place-items: center;
      min-height: 32px;
      border: 1px solid rgba(122, 148, 190, 0.32);
      border-radius: 9px;
      background: rgba(43, 119, 255, 0.12);
      color: #eef5ff;
      cursor: pointer;
      font-size: 11px;
      font-weight: 800;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-custom {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-add {
      min-height: 34px;
      background: #2b77ff;
      color: #ffffff;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-list {
      display: grid;
      gap: 7px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-item {
      display: grid;
      grid-template-columns: 42px minmax(0, 1fr) 82px 64px;
      align-items: center;
      gap: 8px;
      padding: 9px;
      border: 1px solid rgba(122, 148, 190, 0.24);
      border-radius: 10px;
      background: rgba(122, 148, 190, 0.08);
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-index {
      display: grid;
      place-items: center;
      min-height: 30px;
      border-radius: 8px;
      background: rgba(43, 119, 255, 0.16);
      color: #58a0ff;
      font-size: 12px;
      font-weight: 900;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-main {
      min-width: 0;
      display: grid;
      gap: 3px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: #eef5ff;
      font-size: 12px;
      font-weight: 800;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-meta {
      overflow: hidden;
      color: #a9bdd8;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 11px;
      font-weight: 700;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-badge {
      justify-self: start;
      padding: 5px 8px;
      border-radius: 8px;
      background: rgba(43, 119, 255, 0.16);
      color: #58a0ff;
      font-size: 11px;
      font-weight: 900;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-actions {
      display: flex;
      justify-content: end;
      gap: 5px;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-actions button {
      width: 28px;
      height: 28px;
      display: grid;
      place-items: center;
      padding: 0;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-delete {
      border-color: rgba(255, 91, 110, 0.36);
      background: rgba(255, 91, 110, 0.16);
      color: #ff9aa6;
    }

    .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-empty {
      padding: 12px;
      border: 1px dashed rgba(122, 148, 190, 0.24);
      border-radius: 10px;
      color: #a9bdd8;
      text-align: center;
      font-size: 12px;
      font-weight: 700;
    }

    @media (max-width: 720px) {
      .${CHAT_TIMER_MENU_CLASS} {
        grid-template-columns: 1fr;
      }

      .${CHAT_TIMER_MENU_CLASS} .script-shelf-plan-controls {
        grid-template-columns: 1fr;
      }
    }
  `;
  document.head.append(style);
}

function findVisibleSendButton() {
  return [...document.querySelectorAll('app-button.send-button, .send-button')]
    .filter((element) => !element.matches?.(`.${CHAT_TIMER_BUTTON_CLASS}`))
    .filter(isVisibleElement)
    .at(-1) ?? null;
}

async function scheduleCurrentComposerText(
  button,
  selectedDelay = null,
  selectedMode = null,
  selectedQueueOptions = null,
) {
  try {
    setTimerButtonState(button, 'pending', 'Ставлю таймер...');
    await ready;

    const composer = automationApi.findComposer(document);
    const text = getComposerText(composer);
    if (!text.trim()) {
      throw new Error('Введите сообщение перед таймером');
    }

    const delay = selectedDelay
      ? normalizeTimerDelay(selectedDelay)
      : await getSavedTimerDelay();
    const mode = selectedMode
      ? normalizeTimerSendMode(selectedMode)
      : await getSavedTimerSendMode();
    const typeDelayMs = mode === 'smart-paste-send' ? await getSavedSmartPasteTypeDelayMs() : 0;
    const queueOptions = selectedQueueOptions?.afterJobId
      ? selectedQueueOptions
      : {};
    await saveTimerPreferences(delay, mode);
    const context = getChatContext();
    if (!context.chatId) {
      throw new Error('Откройте чат Fansly перед таймером');
    }

    const title = text.length > 28 ? `${text.slice(0, 28)}...` : text;
    logContentEvent('composer_timer_click', {
      delaySeconds: delay.delaySeconds,
      delayMinutes: delay.minutes,
      seconds: delay.seconds,
      chatId: context.chatId,
      fanName: context.fanName,
      textLength: text.length,
      mode,
      typeDelayMs,
      afterJobId: queueOptions.afterJobId,
      queueDelaySeconds: queueOptions.queueDelaySeconds,
    });

    const response = await sendRuntimeMessage({
      type: 'SCRIPT_SHELF_SCHEDULE_SNIPPET',
      text,
      title,
      source: 'composer',
      delaySeconds: delay.delaySeconds,
      mode,
      typeDelayMs,
      ...queueOptions,
      targetUrl: context.targetUrl,
      chatId: context.chatId,
      fanName: context.fanName,
    });

    if (!response?.ok) {
      throw new Error(response?.error || 'Не удалось поставить таймер');
    }

    automationApi.insertIntoComposer(composer, '');
    void updateComposerTimerIndicators();
    setTimerButtonState(button, 'scheduled', `Таймер: ${formatDelay(delay.delaySeconds)}`);
    logContentEvent('composer_timer_scheduled', {
      jobId: response.job?.id,
      sendAt: response.job?.sendAt,
    });
  } catch (error) {
    const message = error.message || 'Не удалось поставить таймер';
    setTimerButtonState(button, 'error', message);
    logContentEvent('composer_timer_error', {
      error: describeContentError(error),
    });
  }
}

async function toggleComposerTimerMenu(button) {
  if (activeTimerMenu && activeTimerMenuButton === button) {
    closeComposerTimerMenu();
    return;
  }

  closeComposerTimerMenu();
  const delay = await getSavedTimerDelay().catch(() => ({
    minutes: DEFAULT_TIMER_MINUTES,
    seconds: DEFAULT_TIMER_SECONDS,
    delaySeconds: DEFAULT_TIMER_MINUTES * 60,
  }));
  const mode = await getSavedTimerSendMode().catch(() => DEFAULT_TIMER_SEND_MODE);
  const jobs = await getCurrentChatScheduledJobs().catch(() => []);
  const menu = createComposerTimerMenu(button, delay, jobs, mode);
  document.body.append(menu);
  positionComposerTimerMenu(menu, button);
  activeTimerMenu = menu;
  activeTimerMenuButton = button;
  bindTimerMenuListeners();
}

function createComposerTimerMenu(button, delay, jobs = [], mode = DEFAULT_TIMER_SEND_MODE) {
  const menu = document.createElement('div');
  menu.className = CHAT_TIMER_MENU_CLASS;
  menu.dataset.scriptShelfTimerMenu = 'true';
  menu.innerHTML = `
    <div class="script-shelf-timer-sidebar">
      <strong>Поставить таймер</strong>
      <div class="script-shelf-timer-presets"></div>
      <div class="script-shelf-timer-schedule-mode" role="radiogroup" aria-label="Timer schedule mode">
        <label><input data-timer-schedule-mode type="radio" name="script-shelf-timer-schedule-mode" value="delay" checked> Через</label>
        <label><input data-timer-schedule-mode type="radio" name="script-shelf-timer-schedule-mode" value="clock"> Время</label>
      </div>
      <div class="script-shelf-timer-custom">
        <label>мин <input data-timer-minutes type="number" min="0" max="1440" step="1"></label>
        <label>сек <input data-timer-seconds type="number" min="0" max="59" step="1"></label>
      </div>
      <div class="script-shelf-timer-clock" data-timer-clock-row hidden>
        <label>время <input data-timer-clock type="time"></label>
      </div>
      <div class="script-shelf-timer-mode" role="radiogroup" aria-label="Timer send mode">
        <label><input data-timer-mode type="radio" name="script-shelf-timer-mode" value="paste-send"> Normal</label>
        <label><input data-timer-mode type="radio" name="script-shelf-timer-mode" value="smart-paste-send"> Smart</label>
      </div>
      <button class="script-shelf-timer-submit" type="button">Поставить</button>
      <span class="script-shelf-timer-hint">Берет текст из поля Fansly и отправит его позже.</span>
    </div>
    <div class="script-shelf-plan-panel">
      <div class="script-shelf-plan-header">
        <span class="script-shelf-plan-title">План сообщений</span>
        <span class="script-shelf-plan-count" data-plan-count>0 в очереди</span>
      </div>
      <span class="script-shelf-timer-hint">Первое сообщение идет по таймеру слева, следующие добавляются после последнего.</span>
      <div class="script-shelf-plan-compose">
        <textarea data-plan-message placeholder="Введите сообщение..."></textarea>
        <div class="script-shelf-plan-controls">
          <div class="script-shelf-plan-mode" role="radiogroup" aria-label="Plan send mode">
            <label><input data-plan-mode type="radio" name="script-shelf-plan-mode" value="paste-send"> Normal</label>
            <label><input data-plan-mode type="radio" name="script-shelf-plan-mode" value="smart-paste-send" checked> Smart</label>
          </div>
          <div class="script-shelf-plan-delay" aria-label="Задержка после предыдущего">
            <label><input data-plan-delay type="radio" name="script-shelf-plan-delay" value="0" checked> Сразу</label>
            <label><input data-plan-delay type="radio" name="script-shelf-plan-delay" value="10"> 10 сек</label>
            <label><input data-plan-delay type="radio" name="script-shelf-plan-delay" value="30"> 30 сек</label>
            <label><input data-plan-delay type="radio" name="script-shelf-plan-delay" value="60"> 1 мин</label>
          </div>
          <div class="script-shelf-plan-custom">
            <label>мин <input data-plan-minutes type="number" min="0" max="1440" step="1" value="0"></label>
            <label>сек <input data-plan-seconds type="number" min="0" max="59" step="1" value="0"></label>
          </div>
        </div>
        <button class="script-shelf-plan-add" data-plan-add type="button">+ Добавить в цепочку</button>
      </div>
      <div class="script-shelf-plan-list" data-plan-list></div>
    </div>
  `;

  const presetList = menu.querySelector('.script-shelf-timer-presets');
  for (const preset of CHAT_TIMER_PRESETS) {
    const presetButton = document.createElement('button');
    presetButton.type = 'button';
    presetButton.textContent = preset.label;
    presetButton.addEventListener('click', () => {
      setTimerScheduleMode(menu, 'delay');
      const selectedMode = getMenuTimerMode(menu);
      closeComposerTimerMenu();
      void scheduleCurrentComposerText(button, preset, selectedMode);
    });
    presetList.append(presetButton);
  }

  const minutesInput = menu.querySelector('[data-timer-minutes]');
  const secondsInput = menu.querySelector('[data-timer-seconds]');
  minutesInput.value = delay.minutes;
  secondsInput.value = delay.seconds;
  setDefaultTimerClockValue(menu, delay.delaySeconds);
  setupTimerScheduleMode(menu);
  const modeInput = menu.querySelector(`[data-timer-mode][value="${normalizeTimerSendMode(mode)}"]`);
  if (modeInput) {
    modeInput.checked = true;
  }
  menu.querySelector('.script-shelf-timer-submit').addEventListener('click', () => {
    const selectedDelay = getMenuTimerDelay(menu);
    const selectedMode = getMenuTimerMode(menu);
    closeComposerTimerMenu();
    void scheduleCurrentComposerText(button, selectedDelay, selectedMode);
  });

  setupPlanControls(menu, button, jobs);
  renderPlanMessages(menu, button, jobs);
  return menu;
}

function setupMenuQueueControls(menu, jobs = []) {
  const enabled = menu.querySelector('[data-queue-enabled]');
  const select = menu.querySelector('[data-queue-after]');
  const delayInputs = [...menu.querySelectorAll('[data-queue-delay]')];
  const customInputs = [
    menu.querySelector('[data-queue-minutes]'),
    menu.querySelector('[data-queue-seconds]'),
  ].filter(Boolean);
  if (!enabled || !select) {
    return;
  }

  select.replaceChildren(
    ...jobs.map((job, index) => {
      const option = document.createElement('option');
      option.value = job.id;
      option.textContent = `#${index + 1} - ${job.title || compactTimerText(job.text || 'Message')}`;
      return option;
    }),
  );

  const sync = () => {
    const isPressed = enabled.getAttribute('aria-pressed') === 'true';
    const disabled = jobs.length === 0 || !isPressed;
    select.disabled = disabled;
    for (const input of delayInputs) {
      input.disabled = disabled;
    }
    for (const input of customInputs) {
      input.disabled = disabled;
    }
  };

  if (!jobs.length) {
    enabled.setAttribute('aria-pressed', 'false');
    enabled.disabled = true;
  } else {
    enabled.disabled = false;
  }
  enabled.onclick = () => {
    if (enabled.disabled) {
      return;
    }
    const isPressed = enabled.getAttribute('aria-pressed') === 'true';
    enabled.setAttribute('aria-pressed', String(!isPressed));
    sync();
  };
  sync();
}

function getMenuQueueOptions(menu) {
  const enabled = menu.querySelector('[data-queue-enabled]');
  if (enabled?.getAttribute('aria-pressed') !== 'true') {
    return {};
  }

  const afterJobId = menu.querySelector('[data-queue-after]')?.value || '';
  if (!afterJobId) {
    return {};
  }

  const customMinutes = Number(menu.querySelector('[data-queue-minutes]')?.value ?? 0);
  const customSeconds = Number(menu.querySelector('[data-queue-seconds]')?.value ?? 0);
  const queueDelaySeconds = customMinutes > 0 || customSeconds > 0
    ? normalizeTimerDelay({ minutes: customMinutes, seconds: customSeconds }).delaySeconds
    : Number(menu.querySelector('[data-queue-delay]:checked')?.value ?? 0);

  return { afterJobId, queueDelaySeconds };
}

function setupPlanControls(menu, button, jobs = []) {
  const addButton = menu.querySelector('[data-plan-add]');
  if (!addButton) {
    return;
  }

  addButton.addEventListener('click', () => {
    void savePlanMessage(button, menu);
  });

  renderPlanMessages(menu, button, jobs);
}

async function savePlanMessage(button, menu) {
  const editingJobId = menu.dataset.planEditingJobId || '';
  const textarea = menu.querySelector('[data-plan-message]');
  const text = String(textarea?.value || '').trim();
  if (!text) {
    setTimerButtonState(button, 'error', 'Введите сообщение для плана');
    return;
  }

  try {
    setTimerButtonState(button, 'pending', editingJobId ? 'Сохраняю...' : 'Добавляю в цепочку...');
    await ready;

    if (editingJobId) {
      await updatePlannedMessage(button, menu, editingJobId, text);
    } else {
      await schedulePlannedMessage(button, menu, text);
    }

    resetPlanEditor(menu);
    await refreshTimerMenuData(button);
    void updateComposerTimerIndicators();
  } catch (error) {
    setTimerButtonState(button, 'error', error.message || 'Не удалось сохранить план');
    logContentEvent('composer_plan_error', {
      error: describeContentError(error),
      editingJobId,
    });
  }
}

async function schedulePlannedMessage(button, menu, text) {
  const context = getChatContext();
  if (!context.chatId) {
    throw new Error('Откройте чат Fansly перед таймером');
  }

  const jobs = await getCurrentChatScheduledJobs().catch(() => []);
  const planJobs = orderPlanJobs(jobs);
  const parentJob = planJobs.at(-1) ?? null;
  const rootDelay = getMenuTimerDelay(menu);
  const mode = getPlanTimerMode(menu);
  const typeDelayMs = mode === 'smart-paste-send' ? await getSavedSmartPasteTypeDelayMs() : 0;
  const queueDelaySeconds = getPlanQueueDelay(menu);
  const title = text.length > 28 ? `${text.slice(0, 28)}...` : text;
  const queueOptions = parentJob
    ? { afterJobId: parentJob.id, queueDelaySeconds }
    : {};

  await saveTimerPreferences(rootDelay, getMenuTimerMode(menu));
  const response = await sendRuntimeMessage({
    type: 'SCRIPT_SHELF_SCHEDULE_SNIPPET',
    text,
    title,
    source: 'composer-plan',
    delaySeconds: rootDelay.delaySeconds,
    mode,
    typeDelayMs,
    ...queueOptions,
    targetUrl: context.targetUrl,
    chatId: context.chatId,
    fanName: context.fanName,
  });

  if (!response?.ok) {
    throw new Error(response?.error || 'Не удалось добавить сообщение в цепочку');
  }

  setTimerButtonState(button, 'scheduled', parentJob ? 'Добавлено в цепочку' : `Таймер: ${formatDelay(rootDelay.delaySeconds)}`);
  logContentEvent('composer_plan_scheduled', {
    jobId: response.job?.id,
    parentJobId: parentJob?.id,
    queueDelaySeconds,
    mode,
  });
}

async function updatePlannedMessage(button, menu, jobId, text) {
  const context = getChatContext();
  if (!context.chatId) {
    throw new Error('Откройте чат Fansly перед таймером');
  }

  const mode = getPlanTimerMode(menu);
  const typeDelayMs = mode === 'smart-paste-send' ? await getSavedSmartPasteTypeDelayMs() : 0;
  const queueDelaySeconds = getPlanQueueDelay(menu);
  const title = text.length > 28 ? `${text.slice(0, 28)}...` : text;
  const response = await sendRuntimeMessage({
    type: 'SCRIPT_SHELF_UPDATE_SCHEDULED_SNIPPET',
    jobId,
    text,
    title,
    mode,
    typeDelayMs,
    queueDelaySeconds,
    targetUrl: context.targetUrl,
    chatId: context.chatId,
  });

  if (!response?.ok) {
    throw new Error(response?.error || 'Не удалось обновить сообщение');
  }

  setTimerButtonState(button, 'scheduled', 'Сообщение обновлено');
  logContentEvent('composer_plan_updated', {
    jobId,
    queueDelaySeconds,
    mode,
  });
}

function resetPlanEditor(menu) {
  menu.dataset.planEditingJobId = '';
  const textarea = menu.querySelector('[data-plan-message]');
  if (textarea) {
    textarea.value = '';
  }
  const addButton = menu.querySelector('[data-plan-add]');
  if (addButton) {
    addButton.textContent = '+ Добавить в цепочку';
  }
}

function startPlanEdit(menu, job) {
  menu.dataset.planEditingJobId = job.id;
  const textarea = menu.querySelector('[data-plan-message]');
  if (textarea) {
    textarea.value = job.text || job.title || '';
    textarea.focus();
  }
  setPlanTimerMode(menu, job.mode);
  if (job.afterJobId) {
    setPlanQueueDelay(menu, Number(job.queueDelaySeconds ?? job.delaySeconds ?? 0));
  }
  const addButton = menu.querySelector('[data-plan-add]');
  if (addButton) {
    addButton.textContent = 'Сохранить сообщение';
  }
}

function getPlanTimerMode(menu) {
  return normalizeTimerSendMode(menu.querySelector('[data-plan-mode]:checked')?.value);
}

function setPlanTimerMode(menu, mode) {
  const input = menu.querySelector(`[data-plan-mode][value="${normalizeTimerSendMode(mode)}"]`);
  if (input) {
    input.checked = true;
  }
}

function getPlanQueueDelay(menu) {
  const customMinutes = Number(menu.querySelector('[data-plan-minutes]')?.value ?? 0);
  const customSeconds = Number(menu.querySelector('[data-plan-seconds]')?.value ?? 0);
  if (customMinutes > 0 || customSeconds > 0) {
    return normalizeTimerDelay({ minutes: customMinutes, seconds: customSeconds }).delaySeconds;
  }

  return Number(menu.querySelector('[data-plan-delay]:checked')?.value ?? 0);
}

function setPlanQueueDelay(menu, totalSeconds) {
  const normalized = Math.max(0, Number(totalSeconds) || 0);
  const preset = menu.querySelector(`[data-plan-delay][value="${normalized}"]`);
  if (preset) {
    preset.checked = true;
    menu.querySelector('[data-plan-minutes]').value = 0;
    menu.querySelector('[data-plan-seconds]').value = 0;
    return;
  }

  const immediate = menu.querySelector('[data-plan-delay][value="0"]');
  if (immediate) {
    immediate.checked = true;
  }
  menu.querySelector('[data-plan-minutes]').value = Math.floor(normalized / 60);
  menu.querySelector('[data-plan-seconds]').value = normalized % 60;
}

function renderPlanMessages(menu, button, jobs) {
  const list = menu.querySelector('[data-plan-list]');
  const count = menu.querySelector('[data-plan-count]');
  if (!list) {
    return;
  }

  const orderedJobs = orderPlanJobs(jobs);
  if (count) {
    count.textContent = `${orderedJobs.length} в очереди`;
  }
  list.replaceChildren();

  if (!orderedJobs.length) {
    const empty = document.createElement('div');
    empty.className = 'script-shelf-plan-empty';
    empty.textContent = 'Нет запланированных сообщений';
    list.append(empty);
    return;
  }

  orderedJobs.forEach((job, index) => {
    const item = document.createElement('div');
    item.className = 'script-shelf-plan-item';
    item.dataset.planJobId = job.id;

    const order = document.createElement('span');
    order.className = 'script-shelf-plan-index';
    order.textContent = `#${index + 1}`;

    const main = document.createElement('div');
    main.className = 'script-shelf-plan-main';
    const text = document.createElement('span');
    text.className = 'script-shelf-plan-text';
    text.textContent = compactTimerText(job.text || job.title || 'Message', 58);
    text.title = job.text || job.title || '';
    const meta = document.createElement('span');
    meta.className = 'script-shelf-plan-meta';
    meta.textContent = getPlanJobMeta(orderedJobs, job);
    main.append(text, meta);

    const badge = document.createElement('span');
    badge.className = 'script-shelf-plan-badge';
    badge.textContent = job.mode === 'smart-paste-send' ? 'Smart' : 'Normal';

    const actions = document.createElement('div');
    actions.className = 'script-shelf-plan-actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.dataset.planEdit = job.id;
    edit.setAttribute('aria-label', 'Edit message');
    edit.textContent = '✎';
    edit.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      startPlanEdit(menu, job);
    });

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'script-shelf-plan-delete';
    remove.dataset.planDelete = job.id;
    remove.setAttribute('aria-label', 'Cancel message');
    remove.textContent = 'x';
    remove.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      void cancelComposerTimerJob(button, job.id);
    });

    actions.append(edit, remove);
    item.append(order, main, badge, actions);
    list.append(item);
  });
}

function getPlanJobMeta(jobs, job) {
  if (job.afterJobId) {
    const parentPosition = findJobPosition(jobs, job.afterJobId);
    const delay = Number(job.queueDelaySeconds ?? job.delaySeconds ?? 0);
    return delay > 0
      ? `после #${parentPosition} + ${formatDelay(delay)}`
      : `сразу после #${parentPosition}`;
  }

  return `через ${formatJobCountdown(job)}`;
}

function orderPlanJobs(jobs = []) {
  const byParent = new Map();
  const byId = new Map(jobs.map((job) => [job.id, job]));
  for (const job of jobs) {
    if (!job.afterJobId || !byId.has(job.afterJobId)) {
      continue;
    }
    const children = byParent.get(job.afterJobId) ?? [];
    children.push(job);
    byParent.set(job.afterJobId, children);
  }
  for (const children of byParent.values()) {
    children.sort((first, second) => first.createdAt - second.createdAt);
  }

  const ordered = [];
  const visited = new Set();
  const append = (job) => {
    if (!job || visited.has(job.id)) {
      return;
    }
    visited.add(job.id);
    ordered.push(job);
    for (const child of byParent.get(job.id) ?? []) {
      append(child);
    }
  };

  const roots = jobs
    .filter((job) => !job.afterJobId || !byId.has(job.afterJobId))
    .sort((first, second) => first.sendAt - second.sendAt);
  for (const root of roots) {
    append(root);
  }

  for (const job of jobs) {
    append(job);
  }

  return ordered;
}

function compactTimerText(text, maxLength = 26) {
  const normalized = String(text || 'Message').replace(/\s+/g, ' ').trim();
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}...` : normalized;
}

function renderActiveTimers(menu, button, jobs) {
  const container = menu.querySelector('[data-active-timers]');
  if (!container) {
    return;
  }

  container.replaceChildren();
  const header = document.createElement('div');
  header.className = 'script-shelf-active-timers-header';
  const headerTitle = document.createElement('span');
  headerTitle.textContent = 'Active timers';
  const count = document.createElement('span');
  count.textContent = String(jobs.length);
  header.append(headerTitle, count);
  container.append(header);

  if (!jobs.length) {
    const empty = document.createElement('span');
    empty.className = 'script-shelf-timer-hint';
    empty.textContent = 'No timers for this chat.';
    container.append(empty);
    return;
  }

  for (const job of jobs) {
    const item = document.createElement('div');
    item.className = 'script-shelf-active-timer';
    item.dataset.timerJobId = job.id;

    const time = document.createElement('span');
    time.className = 'script-shelf-active-timer-time';
    time.dataset.timerJobCountdown = job.id;
    time.textContent = formatJobCountdown(job);

    const text = document.createElement('span');
    text.className = 'script-shelf-active-timer-text';
    text.textContent = job.afterJobId
      ? `${job.text || job.title || 'Message'} (after #${findJobPosition(jobs, job.afterJobId)})`
      : job.text || job.title || 'Message';
    text.title = job.text || job.title || '';

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'script-shelf-active-timer-cancel';
    cancel.dataset.cancelTimerJob = job.id;
    cancel.setAttribute('aria-label', 'Cancel timer');
    cancel.textContent = 'x';
    cancel.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      void cancelComposerTimerJob(button, job.id);
    });

    item.append(time, text, cancel);
    container.append(item);
  }
}

function findJobPosition(jobs, jobId) {
  const index = jobs.findIndex((job) => job.id === jobId);
  return index >= 0 ? index + 1 : '?';
}

async function cancelComposerTimerJob(button, jobId) {
  if (!jobId) {
    return;
  }

  setTimerButtonState(button, 'pending', 'Cancelling timer...');
  const response = await sendRuntimeMessage({
    type: 'SCRIPT_SHELF_CANCEL_SCHEDULED_SNIPPET',
    jobId,
  });

  if (!response?.ok) {
    setTimerButtonState(button, 'error', response?.error || 'Could not cancel timer');
    return;
  }

  setTimerButtonState(button, 'scheduled', 'Timer cancelled');
  await refreshActiveTimerMenu(button);
  void updateComposerTimerIndicators();
}

async function refreshActiveTimerMenu(button) {
  await refreshTimerMenuData(button);
}

async function refreshTimerMenuData(button) {
  if (!activeTimerMenu || activeTimerMenuButton !== button) {
    return;
  }

  const jobs = await getCurrentChatScheduledJobs().catch(() => []);
  renderPlanMessages(activeTimerMenu, button, jobs);
}

function positionComposerTimerMenu(menu, button) {
  const buttonRect = button.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const margin = 10;
  const top = Math.max(margin, buttonRect.top - menuRect.height - margin);
  const left = Math.min(
    window.innerWidth - menuRect.width - margin,
    Math.max(margin, buttonRect.right - menuRect.width),
  );

  menu.style.top = `${top}px`;
  menu.style.left = `${left}px`;
}

function bindTimerMenuListeners() {
  if (timerMenuListenersBound) {
    return;
  }

  timerMenuListenersBound = true;
  document.addEventListener('click', handleTimerMenuOutsideClick, true);
  document.addEventListener('keydown', handleTimerMenuKeydown, true);
  window.addEventListener('resize', closeComposerTimerMenu);
}

function handleTimerMenuOutsideClick(event) {
  if (!activeTimerMenu) {
    return;
  }

  if (
    activeTimerMenu.contains(event.target) ||
    activeTimerMenuButton?.contains?.(event.target)
  ) {
    return;
  }

  closeComposerTimerMenu();
}

function handleTimerMenuKeydown(event) {
  if (event.key === 'Escape') {
    closeComposerTimerMenu();
  }
}

function closeComposerTimerMenu() {
  activeTimerMenu?.remove();
  activeTimerMenu = null;
  activeTimerMenuButton = null;
}

function setupComposerTimerIndicatorUpdates() {
  if (timerIndicatorInterval) {
    return;
  }

  timerIndicatorInterval = window.setInterval(() => {
    void updateComposerTimerIndicators();
  }, 1000);

  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[SCHEDULE_STORAGE_KEY]) {
      return;
    }
    if (activeTimerMenu && activeTimerMenuButton) {
      void refreshActiveTimerMenu(activeTimerMenuButton);
    }
    void updateComposerTimerIndicators();
  });
}

async function updateComposerTimerIndicators() {
  const buttons = [...document.querySelectorAll(`.${CHAT_TIMER_BUTTON_CLASS}`)];
  if (!buttons.length) {
    return;
  }

  const jobs = await getCurrentChatScheduledJobs().catch(() => []);
  const nextJob = jobs[0] ?? null;
  const countdown = nextJob ? formatJobCountdown(nextJob) : '';
  const text = jobs.length > 1 ? `${jobs.length} · ${countdown}` : countdown;
  const title = nextJob
    ? `${jobs.length} ${formatTimerCountWord(jobs.length)} для этого чата. Ближайшее: ${countdown}`
    : 'Поставить сообщение на таймер';

  for (const button of buttons) {
    const countdownElement = button.querySelector('[data-timer-countdown]');
    button.classList.toggle('timer-has-active', Boolean(nextJob));

    if (countdownElement) {
      countdownElement.hidden = !nextJob;
      countdownElement.textContent = text;
    }

    if (!button.dataset.state) {
      button.setAttribute('title', title);
    }
  }

  for (const element of document.querySelectorAll('[data-timer-job-countdown]')) {
    const job = jobs.find((item) => item.id === element.dataset.timerJobCountdown);
    if (job) {
      element.textContent = formatJobCountdown(job);
    }
  }
}

async function getCurrentChatScheduledJobs() {
  const context = getChatContext();
  const result = await chrome.storage.local.get(SCHEDULE_STORAGE_KEY);
  return Object.values(result[SCHEDULE_STORAGE_KEY] ?? {})
    .filter((job) => jobMatchesCurrentChat(job, context))
    .sort((first, second) => first.sendAt - second.sendAt);
}

function jobMatchesCurrentChat(job, context) {
  if (!context?.chatId) {
    return false;
  }

  if (job.chatId) {
    return String(job.chatId) === String(context.chatId);
  }

  if (job.targetUrl) {
    return normalizeTargetUrl(job.targetUrl) === context.targetUrl;
  }

  return false;
}

function getComposerText(composer) {
  if (!composer) {
    throw new Error('Поле сообщения не найдено');
  }

  if (typeof composer.value === 'string') {
    return composer.value.trim();
  }

  return String(composer.textContent || '').trim();
}

async function getSavedTimerDelay() {
  const result = await chrome.storage.local.get(STATE_STORAGE_KEY);
  const state = result[STATE_STORAGE_KEY] ?? {};
  const minutes = normalizeTimerPart(state.timerMinutes, DEFAULT_TIMER_MINUTES, 0, 1440);
  const seconds = normalizeTimerPart(state.timerSeconds, DEFAULT_TIMER_SECONDS, 0, 59);
  return normalizeTimerDelay({ minutes, seconds });
}

async function getSavedTimerSendMode() {
  const result = await chrome.storage.local.get(STATE_STORAGE_KEY);
  const state = result[STATE_STORAGE_KEY] ?? {};
  return normalizeTimerSendMode(state.timerSendMode);
}

function getMenuTimerMode(menu) {
  return normalizeTimerSendMode(
    menu.querySelector('[data-timer-mode]:checked')?.value,
  );
}

function getMenuTimerDelay(menu) {
  if (getTimerScheduleMode(menu) === 'clock') {
    return normalizeTimerClockDelay(menu.querySelector('[data-timer-clock]')?.value);
  }

  return normalizeTimerDelay({
    minutes: Number(menu.querySelector('[data-timer-minutes]')?.value),
    seconds: Number(menu.querySelector('[data-timer-seconds]')?.value),
  });
}

function setupTimerScheduleMode(menu) {
  const sync = () => {
    const isClock = getTimerScheduleMode(menu) === 'clock';
    const custom = menu.querySelector('.script-shelf-timer-custom');
    const clock = menu.querySelector('[data-timer-clock-row]');
    if (custom) {
      custom.hidden = isClock;
    }
    if (clock) {
      clock.hidden = !isClock;
    }
  };

  for (const input of menu.querySelectorAll('[data-timer-schedule-mode]')) {
    input.addEventListener('change', sync);
  }
  sync();
}

function setTimerScheduleMode(menu, mode) {
  const input = menu.querySelector(`[data-timer-schedule-mode][value="${mode === 'clock' ? 'clock' : 'delay'}"]`);
  if (input) {
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function getTimerScheduleMode(menu) {
  return menu.querySelector('[data-timer-schedule-mode]:checked')?.value === 'clock'
    ? 'clock'
    : 'delay';
}

function setDefaultTimerClockValue(menu, delaySeconds) {
  const input = menu.querySelector('[data-timer-clock]');
  if (!input) {
    return;
  }

  const target = new Date(Date.now() + Math.max(60, Number(delaySeconds) || 60) * 1000);
  input.value = `${padTime(target.getHours())}:${padTime(target.getMinutes())}`;
}

function normalizeTimerSendMode(value) {
  return value === 'smart-paste-send' ? 'smart-paste-send' : DEFAULT_TIMER_SEND_MODE;
}

function formatJobCountdown(job) {
  if (job?.afterJobId || job?.status === 'waiting') {
    return 'ждет';
  }

  return formatCountdown(job?.sendAt);
}

function normalizeTimerPart(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    if (fallback == null) {
      throw new Error('Значение таймера неверное');
    }
    return fallback;
  }
  return parsed;
}

function normalizeTimerDelay({ minutes, seconds }) {
  const normalizedMinutes = normalizeTimerPart(minutes, null, 0, 1440);
  const normalizedSeconds = normalizeTimerPart(seconds, null, 0, 59);
  const delaySeconds = normalizedMinutes * 60 + normalizedSeconds;

  if (delaySeconds < 1) {
    throw new Error('Таймер должен быть минимум 1 секунда');
  }

  return {
    minutes: normalizedMinutes,
    seconds: normalizedSeconds,
    delaySeconds,
  };
}

function normalizeTimerClockDelay(clockValue, now = new Date()) {
  const match = String(clockValue || '').match(/^(\d{2}):(\d{2})$/);
  if (!match) {
    throw new Error('Укажите время отправки');
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours > 23 || minutes > 59) {
    throw new Error('Время отправки неверное');
  }

  const target = new Date(now);
  target.setHours(hours, minutes, 0, 0);
  if (target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1);
  }

  const delaySeconds = Math.max(1, Math.ceil((target.getTime() - now.getTime()) / 1000));
  return {
    minutes: Math.floor(delaySeconds / 60),
    seconds: delaySeconds % 60,
    delaySeconds,
    clockTime: `${padTime(hours)}:${padTime(minutes)}`,
  };
}

async function saveTimerPreferences(delay, mode) {
  const result = await chrome.storage.local.get(STATE_STORAGE_KEY);
  const state = result[STATE_STORAGE_KEY] ?? {};
  await chrome.storage.local.set({
    [STATE_STORAGE_KEY]: {
      ...state,
      timerMinutes: delay.minutes,
      timerSeconds: delay.seconds,
      timerSendMode: normalizeTimerSendMode(mode),
    },
  });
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

function setTimerButtonState(button, state, title) {
  button.dataset.state = state;
  button.setAttribute('title', title);
  window.clearTimeout(button.scriptShelfTimerStateTimeout);

  if (state === 'scheduled' || state === 'error') {
    button.scriptShelfTimerStateTimeout = window.setTimeout(() => {
      button.dataset.state = '';
      button.setAttribute('title', 'Поставить сообщение на таймер');
    }, 1800);
  }
}

function formatDelay(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes && seconds) {
    return `${minutes} мин ${seconds} сек`;
  }
  if (minutes) {
    return `${minutes} мин`;
  }

  return `${seconds} сек`;
}

function formatCountdown(sendAt, now = Date.now()) {
  const remainingSeconds = Math.max(0, Math.ceil((Number(sendAt) - now) / 1000));
  if (remainingSeconds <= 0) {
    return '00:00';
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

function formatTimerCountWord(count) {
  const normalized = Math.abs(Number(count));
  const lastTwo = normalized % 100;
  const last = normalized % 10;

  if (lastTwo >= 11 && lastTwo <= 14) {
    return 'таймеров';
  }
  if (last === 1) {
    return 'таймер';
  }
  if (last >= 2 && last <= 4) {
    return 'таймера';
  }

  return 'таймеров';
}

function isVisibleElement(element) {
  const rect = element.getBoundingClientRect?.();
  return !rect || (rect.width > 0 && rect.height > 0);
}
