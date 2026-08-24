import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applySnippetToPage,
  findComposer,
  findSendControl,
  insertIntoComposer,
  resolveSnippetAction,
  typeIntoComposer,
  validateScheduledTarget,
} from '../fanslyAutomation.js';

test('resolveSnippetAction maps popup gestures to copy and send modes', () => {
  assert.equal(resolveSnippetAction({ type: 'click', shiftKey: false }), 'paste-send');
  assert.equal(resolveSnippetAction({ type: 'click', shiftKey: true }), 'copy');
  assert.equal(resolveSnippetAction({ type: 'contextmenu', shiftKey: true }), 'smart-paste');
  assert.equal(resolveSnippetAction({ type: 'contextmenu', shiftKey: false }), 'smart-paste-send');
});

test('findComposer prefers the focused editable element', () => {
  const inactive = createInput('');
  const active = createEditable('');
  const doc = createDocument({
    activeElement: active,
    textboxes: [inactive, active],
    buttons: [],
  });

  assert.equal(findComposer(doc), active);
});

test('findComposer ignores Spicy Scripts timer menu textareas', () => {
  const fanslyComposer = createInput('fansly');
  const planTextarea = createInput('plan');
  planTextarea.inExtensionUi = true;
  const doc = createDocument({
    activeElement: planTextarea,
    textboxes: [fanslyComposer, planTextarea],
    buttons: [],
  });

  assert.equal(findComposer(doc), fanslyComposer);
});

test('findComposer returns null when only extension UI textarea exists', () => {
  const planTextarea = createInput('plan');
  planTextarea.inExtensionUi = true;
  const doc = createDocument({
    activeElement: planTextarea,
    textboxes: [planTextarea],
    buttons: [],
  });

  assert.equal(findComposer(doc), null);
});

test('insertIntoComposer writes to input-like elements and dispatches input events', () => {
  const input = createInput('');

  const result = insertIntoComposer(input, 'Hello');

  assert.equal(result.ok, true);
  assert.equal(input.value, 'Hello');
  assert.deepEqual(input.events, ['input', 'change']);
});

test('insertIntoComposer writes to contenteditable elements', () => {
  const editable = createEditable('');

  const result = insertIntoComposer(editable, 'Smart body');

  assert.equal(result.ok, true);
  assert.equal(editable.textContent, 'Smart body');
  assert.deepEqual(editable.events, ['input']);
});

test('typeIntoComposer writes input-like elements one character at a time when delayed', async () => {
  const input = createInput('');

  const result = await typeIntoComposer(input, 'Hey', { delayMs: 1 });

  assert.equal(result.ok, true);
  assert.equal(input.value, 'Hey');
  assert.deepEqual(input.events, ['input', 'input', 'input', 'change']);
});

test('typeIntoComposer uses fast insertion when delay is zero', async () => {
  const input = createInput('');

  const result = await typeIntoComposer(input, 'Fast background text', { delayMs: 0 });

  assert.equal(result.ok, true);
  assert.equal(input.value, 'Fast background text');
  assert.deepEqual(input.events, ['input', 'change']);
});

test('typeIntoComposer types hidden input text in chunks', async () => {
  const input = createInput('');
  input.ownerDocument = { hidden: true };

  const result = await typeIntoComposer(input, 'Hidden tab text!', { delayMs: 140 });

  assert.equal(result.ok, true);
  assert.equal(input.value, 'Hidden tab text!');
  assert.equal(input.events.filter((event) => event === 'input').length, 3);
  assert.equal(input.events.at(-1), 'change');
});

test('typeIntoComposer switches to chunks when the input tab becomes hidden mid-type', async () => {
  const input = createInput('');
  input.ownerDocument = {
    get hidden() {
      return input.events.length >= 1;
    },
  };

  const result = await typeIntoComposer(input, 'ABCDEFGHI', { delayMs: 1 });

  assert.equal(result.ok, true);
  assert.equal(input.value, 'ABCDEFGHI');
  assert.deepEqual(input.events, ['input', 'input', 'input', 'change']);
});

test('typeIntoComposer switches to chunks for contenteditable text when the tab becomes hidden mid-type', async () => {
  const editable = createEditable('');
  editable.ownerDocument = {
    get hidden() {
      return editable.events.length >= 1;
    },
  };

  const result = await typeIntoComposer(editable, 'WXYZABCD', { delayMs: 1 });

  assert.equal(result.ok, true);
  assert.equal(editable.textContent, 'WXYZABCD');
  assert.deepEqual(editable.events, ['input', 'input', 'input']);
});


test('findSendControl chooses an enabled send-labelled button', () => {
  const cancel = createButton('Cancel');
  const send = createButton('Send');
  const doc = createDocument({
    activeElement: null,
    textboxes: [],
    buttons: [cancel, send],
  });

  assert.equal(findSendControl(doc), send);
});

test('findSendControl supports Fansly custom send control near composer', () => {
  const composerRoot = createElement({
    value: undefined,
    textContent: '',
    tagName: 'DIV',
    attributes: { class: 'message-content' },
  });
  const composer = createInput('');
  composer.parentElement = {
    closest(selector) {
      return selector === '.message-content' ? composerRoot : null;
    },
  };
  const send = createElement({
    value: undefined,
    textContent: '',
    tagName: 'APP-BUTTON',
    attributes: { class: 'send-button' },
  });
  composerRoot.querySelectorAll = (selector) => (selector.includes('.send-button') ? [send] : []);
  const doc = createDocument({
    activeElement: composer,
    textboxes: [composer],
    buttons: [],
  });

  assert.equal(findSendControl(doc, composer), send);
});

test('applySnippetToPage inserts text and clicks send control', async () => {
  const composer = createEditable('');
  const send = createButton('Send');
  const doc = createDocument({
    activeElement: composer,
    textboxes: [composer],
    buttons: [send],
  });

  const result = await applySnippetToPage(doc, {
    text: 'Ready to send',
    mode: 'paste-send',
  });

  assert.equal(result.ok, true);
  assert.equal(composer.textContent, 'Ready to send');
  assert.equal(send.clicks, 1);
});

test('applySnippetToPage types Smart Paste progressively before clicking send', async () => {
  const composer = createInput('');
  const send = createButton('Send');
  const doc = createDocument({
    activeElement: composer,
    textboxes: [composer],
    buttons: [send],
  });

  const result = await applySnippetToPage(doc, {
    text: 'ABC',
    mode: 'smart-paste-send',
    typeDelayMs: 1,
    sendDelayMs: 0,
  });

  assert.equal(result.ok, true);
  assert.equal(composer.value, 'ABC');
  assert.deepEqual(composer.events, ['input', 'input', 'input', 'change']);
  assert.equal(send.clicks, 1);
});

test('applySnippetToPage waits for send confirmation when requested', async () => {
  const composer = createInput('');
  const send = createButton('Send');
  send.click = () => {
    send.clicks += 1;
    setTimeout(() => {
      composer.value = '';
    }, 10);
  };
  const doc = createDocument({
    activeElement: composer,
    textboxes: [composer],
    buttons: [send],
  });

  const result = await applySnippetToPage(doc, {
    text: 'Queued send',
    mode: 'smart-paste-send',
    typeDelayMs: 0,
    sendDelayMs: 0,
    waitForSendConfirmation: true,
    sendConfirmationTimeoutMs: 100,
  });

  assert.equal(result.ok, true);
  assert.equal(composer.value, '');
  assert.equal(send.clicks, 1);
});

test('applySnippetToPage fails when send confirmation never arrives', async () => {
  const composer = createInput('');
  const send = createButton('Send');
  const doc = createDocument({
    activeElement: composer,
    textboxes: [composer],
    buttons: [send],
  });

  const result = await applySnippetToPage(doc, {
    text: 'Stuck send',
    mode: 'paste-send',
    waitForSendConfirmation: true,
    sendConfirmationTimeoutMs: 5,
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /confirm/i);
  assert.equal(send.clicks, 1);
});

test('validateScheduledTarget rejects sends for another chat', () => {
  const result = validateScheduledTarget(
    { expectedChatId: '111', expectedTargetUrl: 'https://fansly.com/messages/111' },
    { chatId: '222', targetUrl: 'https://fansly.com/messages/222' },
  );

  assert.equal(result.ok, false);
  assert.match(result.error, /chat/i);
});

test('applySnippetToPage supports fast Smart Paste without sending when delay is zero', async () => {
  const composer = createInput('');
  const send = createButton('Send');
  const doc = createDocument({
    activeElement: composer,
    textboxes: [composer],
    buttons: [send],
  });

  const result = await applySnippetToPage(doc, {
    text: 'ABC',
    mode: 'smart-paste',
    typeDelayMs: 0,
  });

  assert.equal(result.ok, true);
  assert.equal(composer.value, 'ABC');
  assert.deepEqual(composer.events, ['input', 'change']);
  assert.equal(send.clicks, 0);
});

test('applySnippetToPage refuses to send when send control is missing', async () => {
  const composer = createEditable('');
  const doc = createDocument({
    activeElement: composer,
    textboxes: [composer],
    buttons: [],
  });

  const result = await applySnippetToPage(doc, {
    text: 'Do not send blindly',
    mode: 'paste-send',
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /send/i);
});

function createDocument({ activeElement, textboxes, buttons }) {
  return {
    activeElement,
    querySelectorAll(selector) {
      if (selector.includes('textarea') || selector.includes('contenteditable')) {
        return textboxes;
      }
      if (selector.includes('button')) {
        return buttons;
      }
      return [];
    },
  };
}

function createInput(value) {
  return createElement({
    value,
    textContent: '',
    tagName: 'TEXTAREA',
    attributes: {},
  });
}

function createEditable(textContent) {
  return createElement({
    value: undefined,
    textContent,
    tagName: 'DIV',
    attributes: { contenteditable: 'true', role: 'textbox' },
  });
}

function createButton(label) {
  const button = createElement({
    value: undefined,
    textContent: label,
    tagName: 'BUTTON',
    attributes: { 'aria-label': label },
  });
  button.clicks = 0;
  button.click = () => {
    button.clicks += 1;
  };
  return button;
}

function createElement({ value, textContent, tagName, attributes }) {
  return {
    value,
    textContent,
    className: attributes.class || '',
    tagName,
    attributes,
    disabled: false,
    isContentEditable: attributes.contenteditable === 'true',
    events: [],
    focusCalls: 0,
    focus() {
      this.focusCalls += 1;
    },
    dispatchEvent(event) {
      this.events.push(event.type);
      return true;
    },
    getAttribute(name) {
      return this.attributes[name] ?? null;
    },
    classList: {
      contains: (className) =>
        String(attributes.class || '')
          .split(/\s+/)
          .includes(className),
    },
    matches(selector) {
      if (selector === '[contenteditable="true"]') {
        return this.attributes.contenteditable === 'true';
      }
      return false;
    },
    closest(selector) {
      if (this.inExtensionUi && selector.includes('script-shelf-chat-timer-menu')) {
        return {};
      }
      return null;
    },
    getBoundingClientRect() {
      return { width: 100, height: 24 };
    },
  };
}
