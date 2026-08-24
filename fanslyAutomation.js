const COMPOSER_SELECTOR = [
  'textarea.message-input',
  'textarea',
  'input[type="text"]',
  'input:not([type])',
  '[contenteditable="true"]',
  '[role="textbox"]',
  '.ProseMirror',
].join(',');
const EXTENSION_UI_SELECTOR = '[data-script-shelf-timer-menu], .script-shelf-chat-timer-menu';

const SEND_SELECTOR = [
  'app-button.send-button',
  '.send-button',
  'button',
  '[role="button"]',
  'input[type="submit"]',
].join(',');

const SEND_WORDS = ['send', 'submit', 'paper-plane'];
const SMART_TYPE_DELAY_MS = 140;
const SMART_HIDDEN_TYPE_DELAY_MS = 20;
const SMART_HIDDEN_CHUNK_SIZE = 6;
const SMART_SEND_DELAY_MS = 450;
const SEND_CONFIRMATION_TIMEOUT_MS = 8000;
const SEND_CONFIRMATION_POLL_MS = 80;

export function resolveSnippetAction(event) {
  if (event.type === 'click' && event.shiftKey) {
    return 'copy';
  }
  if (event.type === 'click') {
    return 'paste-send';
  }
  if (event.type === 'contextmenu' && event.shiftKey) {
    return 'smart-paste';
  }
  if (event.type === 'contextmenu') {
    return 'smart-paste-send';
  }

  return null;
}

export async function applySnippetToPage(doc, message) {
  const text = String(message?.text ?? '');
  const mode = message?.mode;

  if (!text.trim()) {
    return { ok: false, error: 'Script content is empty' };
  }
  if (!['paste-send', 'smart-paste', 'smart-paste-send'].includes(mode)) {
    return { ok: false, error: 'Unsupported Fansly action' };
  }

  const composer = findComposer(doc);
  if (!composer) {
    return { ok: false, error: 'Fansly message input was not found' };
  }

  const typeOptions =
    message?.typeDelayMs === undefined ? {} : { delayMs: Number(message.typeDelayMs) };
  const insertResult =
    ['smart-paste', 'smart-paste-send'].includes(mode)
      ? await typeIntoComposer(composer, text, typeOptions)
      : insertIntoComposer(composer, text);
  if (!insertResult.ok) {
    return insertResult;
  }
  if (!composerContains(composer, text)) {
    return { ok: false, error: 'Message input did not receive the full script' };
  }

  if (mode === 'smart-paste') {
    return { ok: true };
  }

  if (mode === 'smart-paste-send') {
    await wait(Number(message?.sendDelayMs ?? SMART_SEND_DELAY_MS));
  }

  const sendControl = findSendControl(doc, composer);
  if (!sendControl) {
    return { ok: false, error: 'Fansly send button was not found' };
  }

  sendControl.click();
  if (message?.waitForSendConfirmation) {
    const confirmed = await waitForSendConfirmation(composer, text, {
      timeoutMs: Number(message?.sendConfirmationTimeoutMs ?? SEND_CONFIRMATION_TIMEOUT_MS),
      pollMs: Number(message?.sendConfirmationPollMs ?? SEND_CONFIRMATION_POLL_MS),
    });
    if (!confirmed) {
      return { ok: false, error: 'Fansly send was not confirmed' };
    }
  }
  return { ok: true };
}

export function validateScheduledTarget(message = {}, context = {}) {
  const expectedChatId = String(message.expectedChatId || message.chatId || '').trim();
  const actualChatId = String(context.chatId || '').trim();
  if (expectedChatId && expectedChatId !== actualChatId) {
    return {
      ok: false,
      error: `Scheduled chat mismatch: expected ${expectedChatId}, current ${actualChatId || 'unknown'}`,
    };
  }

  const expectedTargetUrl = normalizeTargetUrl(message.expectedTargetUrl || message.targetUrl || '');
  const actualTargetUrl = normalizeTargetUrl(context.targetUrl || '');
  if (expectedTargetUrl && actualTargetUrl && expectedTargetUrl !== actualTargetUrl) {
    return {
      ok: false,
      error: 'Scheduled target URL mismatch',
    };
  }

  return { ok: true };
}

export function findComposer(doc) {
  const candidates = Array.from(doc.querySelectorAll(COMPOSER_SELECTOR))
    .filter(isEditable)
    .filter((element) => !element.closest?.(EXTENSION_UI_SELECTOR));

  if (candidates.includes(doc.activeElement)) {
    return doc.activeElement;
  }

  return candidates.at(-1) ?? null;
}

export function insertIntoComposer(element, text, options = {}) {
  try {
    element.focus?.();

    if (typeof element.value === 'string') {
      setNativeValue(element, text);
      dispatchInput(element);
      dispatchChange(element);
      return { ok: true };
    }

    if (isContentEditable(element)) {
      element.textContent = text;
      dispatchInput(element, options.smartPaste ? 'insertFromPaste' : 'insertText');
      return { ok: true };
    }

    return { ok: false, error: 'Unsupported message input type' };
  } catch (error) {
    return { ok: false, error: error.message || 'Could not insert script' };
  }
}

export async function typeIntoComposer(element, text, options = {}) {
  const requestedDelayMs = Number(options.delayMs ?? SMART_TYPE_DELAY_MS);
  const activeDelayMs = Math.max(0, requestedDelayMs);

  try {
    element.focus?.();

    if (activeDelayMs === 0 && !isHiddenDocument(element)) {
      return insertIntoComposer(element, text, { smartPaste: true });
    }

    if (typeof element.value === 'string') {
      setNativeValue(element, '');
      const characters = Array.from(text);
      for (let index = 0; index < characters.length;) {
        const chunk = getNextTypeChunk(element, characters, index);
        setNativeValue(element, `${element.value}${chunk}`);
        dispatchInput(element, getInputTypeForChunk(chunk), chunk);
        await wait(getCurrentTypeDelayMs(element, activeDelayMs));
        index += Array.from(chunk).length;
      }
      dispatchChange(element);
      return { ok: true };
    }

    if (isContentEditable(element)) {
      element.textContent = '';
      const characters = Array.from(text);
      for (let index = 0; index < characters.length;) {
        const chunk = getNextTypeChunk(element, characters, index);
        element.textContent = `${element.textContent ?? ''}${chunk}`;
        dispatchInput(element, getInputTypeForChunk(chunk), chunk);
        await wait(getCurrentTypeDelayMs(element, activeDelayMs));
        index += Array.from(chunk).length;
      }
      return { ok: true };
    }

    return { ok: false, error: 'Unsupported message input type' };
  } catch (error) {
    return { ok: false, error: error.message || 'Could not type script' };
  }
}

function getCurrentTypeDelayMs(element, activeDelayMs) {
  return isHiddenDocument(element) ? SMART_HIDDEN_TYPE_DELAY_MS : activeDelayMs;
}

function getNextTypeChunk(element, characters, index) {
  const size = isHiddenDocument(element) ? SMART_HIDDEN_CHUNK_SIZE : 1;
  return characters.slice(index, index + size).join('');
}

function getInputTypeForChunk(chunk) {
  return Array.from(chunk).length > 1 ? 'insertFromPaste' : 'insertText';
}

export function findSendControl(doc, composer = null) {
  const scopedRoot = composer?.parentElement?.closest?.('.message-content');
  const roots = scopedRoot ? [scopedRoot, doc] : [doc];

  for (const root of roots) {
    const candidates = Array.from(root.querySelectorAll(SEND_SELECTOR)).filter(isClickable);
    const sendControl = candidates.find(hasSendLabel);
    if (sendControl) {
      return sendControl;
    }
  }

  return null;
}

function composerContains(element, text) {
  if (typeof element.value === 'string') {
    return element.value === text;
  }

  return (element.textContent ?? '').trim() === text.trim();
}

async function waitForSendConfirmation(composer, text, options = {}) {
  const timeoutMs = Math.max(0, Number(options.timeoutMs ?? SEND_CONFIRMATION_TIMEOUT_MS));
  const pollMs = Math.max(10, Number(options.pollMs ?? SEND_CONFIRMATION_POLL_MS));
  const deadline = Date.now() + timeoutMs;

  while (Date.now() <= deadline) {
    if (!composerContains(composer, text)) {
      return true;
    }
    await wait(pollMs);
  }

  return !composerContains(composer, text);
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

function isEditable(element) {
  if (!isVisible(element) || element.disabled) {
    return false;
  }

  const tag = element.tagName?.toLowerCase();
  if (tag === 'textarea') {
    return true;
  }
  if (tag === 'input') {
    const type = (element.getAttribute?.('type') ?? 'text').toLowerCase();
    return ['text', 'search', ''].includes(type);
  }

  return isContentEditable(element) || element.getAttribute?.('role') === 'textbox';
}

function isContentEditable(element) {
  return element.isContentEditable || element.matches?.('[contenteditable="true"]');
}

function isClickable(element) {
  return (
    isVisible(element) &&
    !element.disabled &&
    element.getAttribute?.('aria-disabled') !== 'true' &&
    !element.classList?.contains('disabled')
  );
}

function hasSendLabel(element) {
  const label = [
    element.textContent,
    element.className?.toString?.(),
    element.getAttribute?.('aria-label'),
    element.getAttribute?.('title'),
    element.getAttribute?.('data-testid'),
    element.getAttribute?.('type'),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return SEND_WORDS.some((word) => label.includes(word));
}

function isVisible(element) {
  const rect = element.getBoundingClientRect?.();
  return !rect || rect.width > 0 || rect.height > 0;
}

function isHiddenDocument(element) {
  return Boolean(element.ownerDocument?.hidden);
}

function dispatchInput(element, inputType = 'insertText', data = null) {
  const EventCtor = globalThis.InputEvent ?? globalThis.Event;
  element.dispatchEvent?.(
    new EventCtor('input', {
      bubbles: true,
      cancelable: true,
      inputType,
      data,
    }),
  );
}

function dispatchChange(element) {
  const EventCtor = globalThis.Event;
  element.dispatchEvent?.(
    new EventCtor('change', {
      bubbles: true,
      cancelable: true,
    }),
  );
}

function setNativeValue(element, value) {
  const view = element.ownerDocument?.defaultView;
  const tag = element.tagName?.toLowerCase();
  const prototype =
    tag === 'textarea'
      ? view?.HTMLTextAreaElement?.prototype
      : view?.HTMLInputElement?.prototype;
  const valueSetter = prototype && Object.getOwnPropertyDescriptor(prototype, 'value')?.set;

  if (valueSetter) {
    valueSetter.call(element, value);
    return;
  }

  element.value = value;
}

function wait(ms) {
  if (!ms) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}
