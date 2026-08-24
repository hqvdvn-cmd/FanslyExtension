import {
  describeError,
  logExtensionEvent,
} from './extensionLogger.js';

import {
  SCHEDULE_STORAGE_KEY,
  activateDependentJobs,
  alarmNameForId,
  chooseScheduledFanslyTab,
  collectJobAndDependentIds,
  createScheduledMessage,
  idFromAlarmName,
  normalizeQueueDelaySeconds,
} from './scheduler.js';

import {
  createInitialState,
  getSmartPasteTypeDelayMs,
  normalizeState,
} from './snippetStore.js';

const STATE_STORAGE_KEY = 'scriptShelfState';

const CLIPBOARD_CONTEXT_MENU_ITEMS = [
  {
    id: 'script-shelf-send-smart-paste',
    title: 'Send Smart Paste',
    mode: 'smart-paste-send',
  },
  {
    id: 'script-shelf-normal-smart-paster',
    title: 'Normal Smart Paster',
    mode: 'smart-paste',
  },
];

const CLIPBOARD_COMMAND_MODES = {
  'spicy-send-smart-paste': 'smart-paste-send',
  'spicy-normal-smart-paste': 'smart-paste',
};

const NOTIFICATION_ICON_URL = 'pic/1-128.png';
const TIMER_RETRY_DELAY_MS = 30_000;

setupContextMenus();
void logExtensionEvent('background', 'startup');
void applySavedThemeIcon();

chrome.runtime.onStartup?.addListener(() => {
  void applySavedThemeIcon();
});

chrome.runtime.onInstalled?.addListener(() => {
  void applySavedThemeIcon();
});

chrome.storage.onChanged?.addListener((changes, areaName) => {
  if (areaName !== 'local' || !changes[STATE_STORAGE_KEY]) {
    return;
  }

  applyThemeIcon(changes[STATE_STORAGE_KEY].newValue?.theme);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'SCRIPT_SHELF_LOG_EVENT') {
    logExtensionEvent(message.source, message.event, message.details)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => {
        sendResponse({ ok: false, error: error.message || 'Could not write log' });
      });

    return true;
  }

  if (message?.type === 'SCRIPT_SHELF_CANCEL_SCHEDULED_SNIPPET') {
    cancelScheduledSnippet(message)
      .then(sendResponse)
      .catch((error) => {
        void logExtensionEvent('background', 'cancel_failed', {
          error: describeError(error),
          snippetId: message?.snippetId,
        });
        sendResponse({ ok: false, error: error.message || 'Could not cancel timer' });
      });

    return true;
  }

  if (message?.type === 'SCRIPT_SHELF_UPDATE_SCHEDULED_SNIPPET') {
    updateScheduledSnippet(message)
      .then(sendResponse)
      .catch((error) => {
        void logExtensionEvent('background', 'update_schedule_failed', {
          error: describeError(error),
          jobId: message?.jobId,
        });
        sendResponse({ ok: false, error: error.message || 'Could not update timer' });
      });

    return true;
  }

  if (message?.type !== 'SCRIPT_SHELF_SCHEDULE_SNIPPET') {
    return false;
  }

  scheduleSnippet(message)
    .then(sendResponse)
    .catch((error) => {
      void logExtensionEvent('background', 'schedule_failed', {
        error: describeError(error),
        snippetId: message?.snippetId,
      });
      sendResponse({ ok: false, error: error.message || 'Could not schedule message' });
    });

  return true;
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const item = CLIPBOARD_CONTEXT_MENU_ITEMS.find((menuItem) => menuItem.id === info.menuItemId);
  if (!item || !tab?.id) {
    return;
  }

  void sendClipboardActionToTab(tab.id, item.mode, 'context_menu');
});

chrome.commands?.onCommand.addListener((command, tab) => {
  const mode = CLIPBOARD_COMMAND_MODES[command];
  if (!mode) {
    return;
  }

  void handleClipboardCommand(mode, tab, command);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!idFromAlarmName(alarm.name)) {
    return;
  }

  void logExtensionEvent('background', 'alarm_received', { alarmName: alarm.name });
  void sendScheduledSnippet(alarm.name);
});

function setupContextMenus() {
  if (!chrome.contextMenus) {
    return;
  }

  chrome.contextMenus.removeAll(() => {
    for (const item of CLIPBOARD_CONTEXT_MENU_ITEMS) {
      chrome.contextMenus.create({
        id: item.id,
        title: item.title,
        contexts: ['editable'],
        documentUrlPatterns: ['https://fansly.com/*', 'https://*.fansly.com/*'],
      });
    }
  });
}

async function handleClipboardCommand(mode, commandTab, command) {
  const tab = await resolveActiveFanslyTab(commandTab);
  if (!tab?.id) {
    await logExtensionEvent('background', 'clipboard_command_no_tab', { command, mode });
    return;
  }

  await sendClipboardActionToTab(tab.id, mode, 'command');
}

async function resolveActiveFanslyTab(commandTab) {
  if (commandTab?.id && isFanslyUrl(commandTab.url)) {
    return commandTab;
  }

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab?.id && isFanslyUrl(activeTab.url)) {
    return activeTab;
  }

  return null;
}

function isFanslyUrl(url = '') {
  return /^https:\/\/([^/]+\.)?fansly\.com\//i.test(String(url || ''));
}

async function sendClipboardActionToTab(tabId, mode, source) {
  const typeDelayMs = await getSavedSmartPasteTypeDelayMs();
  const payload = {
    type: 'SCRIPT_SHELF_APPLY_CLIPBOARD',
    mode,
    typeDelayMs,
  };

  await logExtensionEvent('background', 'clipboard_action_send', {
    tabId,
    mode,
    source,
    typeDelayMs,
  });

  const firstAttempt = await sendMessageToTab(tabId, payload);
  if (firstAttempt.ok) {
    return firstAttempt.response;
  }

  if (!isMissingReceiverError(firstAttempt.error)) {
    await logExtensionEvent('background', 'clipboard_action_failed', {
      tabId,
      mode,
      source,
      error: firstAttempt.error,
    });
    return null;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['fanslyContent.js'],
    });
  } catch (error) {
    await logExtensionEvent('background', 'clipboard_content_inject_failed', {
      tabId,
      mode,
      source,
      error: describeError(error),
    });
    return null;
  }

  const secondAttempt = await sendMessageToTab(tabId, payload);
  if (!secondAttempt.ok) {
    await logExtensionEvent('background', 'clipboard_send_after_inject_failed', {
      tabId,
      mode,
      source,
      error: secondAttempt.error,
    });
    return null;
  }

  return secondAttempt.response;
}

async function getSavedSmartPasteTypeDelayMs() {
  const result = await chrome.storage.local.get(STATE_STORAGE_KEY);
  return getSmartPasteTypeDelayMs(normalizeState(result[STATE_STORAGE_KEY] ?? createInitialState()));
}

async function applySavedThemeIcon() {
  const result = await chrome.storage.local.get(STATE_STORAGE_KEY);
  applyThemeIcon(result[STATE_STORAGE_KEY]?.theme);
}

function applyThemeIcon(theme) {
  if (!chrome.action?.setIcon) {
    return;
  }

  const iconName = theme === 'dark' ? '2' : '1';
  chrome.action.setIcon({
    path: {
      16: `pic/${iconName}-16.png`,
      32: `pic/${iconName}-32.png`,
      48: `pic/${iconName}-48.png`,
      128: `pic/${iconName}-128.png`,
    },
  });
}

async function scheduleSnippet(message) {
  await logExtensionEvent('background', 'schedule_request', {
    snippetId: message.snippetId,
    title: message.title,
    source: message.source,
    delaySeconds: message.delaySeconds,
    delayMinutes: message.delayMinutes,
    targetUrl: message.targetUrl,
    chatId: message.chatId,
    fanName: message.fanName,
    tabId: message.tabId,
    afterJobId: message.afterJobId,
    queueDelaySeconds: message.queueDelaySeconds,
    textLength: String(message.text || '').length,
  });

  const jobs = await getScheduledJobs();
  const parentJob = message.afterJobId ? jobs[message.afterJobId] : null;
  if (message.afterJobId && !parentJob) {
    throw new Error('Queue parent message was not found');
  }
  if (parentJob && !jobMatchesTarget(parentJob, message)) {
    throw new Error('Queue parent message belongs to another chat');
  }

  const job = createScheduledMessage({
    text: message.text,
    delaySeconds: message.delaySeconds,
    delayMinutes: message.delayMinutes,
    mode: message.mode,
    typeDelayMs: message.typeDelayMs,
    afterJobId: message.afterJobId,
    queueDelaySeconds: message.queueDelaySeconds,
    snippetId: message.snippetId,
    title: message.title,
    source: message.source,
    targetUrl: message.targetUrl,
    chatId: message.chatId,
    fanName: message.fanName,
    tabId: message.tabId,
  });

  if (parentJob) {
    job.sendAt = estimateQueuedSendAt(parentJob, job);
  }

  jobs[job.id] = job;
  await setScheduledJobs(jobs);
  if (!job.afterJobId) {
    await chrome.alarms.create(alarmNameForId(job.id), { when: job.sendAt });
  }

  await logExtensionEvent('background', 'schedule_created', {
    jobId: job.id,
    snippetId: job.snippetId,
    title: job.title,
    mode: job.mode,
    typeDelayMs: job.typeDelayMs,
    sendDelayMs: job.sendDelayMs,
    sendAt: job.sendAt,
    delaySeconds: job.delaySeconds,
    delayMinutes: job.delayMinutes,
    targetUrl: job.targetUrl,
    chatId: job.chatId,
    fanName: job.fanName,
    tabId: job.tabId,
    afterJobId: job.afterJobId,
    queueDelaySeconds: job.queueDelaySeconds,
  });

  return { ok: true, job };
}

async function cancelScheduledSnippet(message) {
  await logExtensionEvent('background', 'cancel_request', {
    jobId: message.jobId,
    snippetId: message.snippetId,
    targetUrl: message.targetUrl,
    chatId: message.chatId,
    textLength: String(message.text || '').length,
  });

  const jobs = await getScheduledJobs();
  const directCancelledIds = message.jobId && jobs[message.jobId]
    ? [message.jobId]
    : Object.values(jobs)
      .filter((job) => jobMatchesCancelRequest(job, message))
      .map((job) => job.id);
  const cancelledIds = collectJobAndDependentIds(jobs, directCancelledIds);

  await Promise.all(cancelledIds.map((id) => chrome.alarms.clear(alarmNameForId(id))));

  for (const id of cancelledIds) {
    delete jobs[id];
  }

  await setScheduledJobs(jobs);

  await logExtensionEvent('background', 'cancel_complete', {
    jobId: message.jobId,
    snippetId: message.snippetId,
    cancelledIds,
    knownJobIds: Object.keys(jobs),
  });

  return { ok: true, cancelledIds };
}

async function updateScheduledSnippet(message) {
  await logExtensionEvent('background', 'update_schedule_request', {
    jobId: message.jobId,
    mode: message.mode,
    queueDelaySeconds: message.queueDelaySeconds,
    textLength: String(message.text || '').length,
  });

  const jobs = await getScheduledJobs();
  const job = jobs[message.jobId];
  if (!job) {
    throw new Error('Timer was not found');
  }
  if (!jobMatchesTarget(job, message)) {
    throw new Error('Timer belongs to another chat');
  }

  const text = String(message.text ?? '').trim();
  if (!text) {
    throw new Error('Script content is empty');
  }

  const mode = message.mode === 'smart-paste-send' ? 'smart-paste-send' : 'paste-send';
  job.text = text;
  job.title = String(message.title || (text.length > 28 ? `${text.slice(0, 28)}...` : text));
  job.mode = mode;
  job.typeDelayMs = mode === 'smart-paste-send' ? Math.max(0, Number(message.typeDelayMs) || 0) : 0;
  job.updatedAt = Date.now();

  if (job.afterJobId) {
    const queueDelaySeconds = normalizeQueueDelaySeconds(message.queueDelaySeconds ?? job.queueDelaySeconds ?? 0);
    job.queueDelaySeconds = queueDelaySeconds;
    job.delaySeconds = queueDelaySeconds;
    job.delayMinutes = queueDelaySeconds / 60;
    const parentJob = jobs[job.afterJobId];
    if (parentJob) {
      job.sendAt = estimateQueuedSendAt(parentJob, job);
    }
  }
  refreshQueuedEstimateTree(jobs, job.id);

  await setScheduledJobs(jobs);
  await logExtensionEvent('background', 'update_schedule_complete', {
    jobId: job.id,
    mode: job.mode,
    queueDelaySeconds: job.queueDelaySeconds,
    sendAt: job.sendAt,
  });

  return { ok: true, job };
}

async function sendScheduledSnippet(alarmName) {
  const jobId = idFromAlarmName(alarmName);
  if (!jobId) {
    return;
  }

  const jobs = await getScheduledJobs();
  const job = jobs[jobId];
  if (!job) {
    await logExtensionEvent('background', 'timer_job_missing', { jobId });
    return;
  }

  await logExtensionEvent('background', 'timer_job_loaded', {
    jobId,
    snippetId: job.snippetId,
    title: job.title,
    mode: job.mode,
    sendAt: job.sendAt,
    now: Date.now(),
  });

  const tabs = await chrome.tabs.query({
    url: ['https://fansly.com/*', 'https://*.fansly.com/*'],
  });
  const firstTab = chooseScheduledFanslyTab(tabs, job);
  await logExtensionEvent('background', 'timer_tabs_queried', {
    jobId,
    targetUrl: job.targetUrl,
    chatId: job.chatId,
    fanName: job.fanName,
    tabs: tabs.map((tab) => ({
      id: tab.id,
      active: tab.active,
      url: tab.url,
      title: tab.title,
    })),
    selectedTabId: firstTab?.id ?? null,
    selectedUrl: firstTab?.url ?? null,
  });

  if (!firstTab) {
    console.warn('Script Shelf timer skipped: target Fansly chat tab is not open');
    await logExtensionEvent('background', 'timer_target_tab_missing', {
      jobId,
      targetUrl: job.targetUrl,
      chatId: job.chatId,
      fanName: job.fanName,
    });
    await rescheduleTimerJob(job, 'target-tab-missing');
    await notifyTimerTriggered(job, {
      status: 'missing-tab',
      message: 'Timer fired, but the target Fansly chat tab is not open.',
    });
    return;
  }

  const sendResult = await sendSnippetMessageToTab(firstTab.id, {
    type: 'SCRIPT_SHELF_APPLY_SNIPPET',
    text: job.text,
    mode: job.mode || 'paste-send',
    typeDelayMs: job.typeDelayMs ?? 0,
    sendDelayMs: job.sendDelayMs ?? 800,
    waitForSendConfirmation: true,
    expectedChatId: job.chatId,
    expectedTargetUrl: job.targetUrl,
  }, jobId);

  if (!sendResult.ok) {
    await rescheduleTimerJob(job, 'send-message-failed');
    await notifyTimerTriggered(job, {
      status: 'failed',
      message: 'Timer fired, but Spicy Scripts could not reach the Fansly tab.',
    });
    return;
  }

  const response = sendResult.response;
  await logExtensionEvent('background', 'timer_content_response', {
    jobId,
    tabId: firstTab.id,
    response,
  });

  if (!response?.ok) {
    console.warn('Script Shelf timer failed:', response?.error || 'Fansly did not respond');
    await rescheduleTimerJob(job, 'content-response-failed');
    await notifyTimerTriggered(job, {
      status: 'failed',
      message: response?.error || 'Timer fired, but Fansly did not confirm the send.',
    });
    return;
  }

  const activatedJobs = activateDependentJobs(jobs, jobId, Date.now());
  delete jobs[jobId];
  await setScheduledJobs(jobs);
  await Promise.all(
    activatedJobs.map((queuedJob) =>
      chrome.alarms.create(alarmNameForId(queuedJob.id), {
        when: Math.max(Date.now() + 100, queuedJob.sendAt),
      }),
    ),
  );

  await logExtensionEvent('background', 'timer_job_sent_and_deleted', {
    jobId,
    tabId: firstTab.id,
    activatedJobIds: activatedJobs.map((queuedJob) => queuedJob.id),
  });
  await notifyTimerTriggered(job, {
    status: 'sent',
    message: 'Timer fired and the message was sent.',
  });
}

async function notifyTimerTriggered(job, { status, message }) {
  if (!chrome.notifications?.create) {
    return;
  }

  const title = status === 'sent'
    ? 'Spicy Scripts timer sent'
    : 'Spicy Scripts timer fired';
  const target = job.fanName || job.chatId || 'Fansly chat';
  const preview = String(job.text || job.title || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  const notificationMessage = preview
    ? `${message}\n${target}: ${preview}`
    : `${message}\n${target}`;

  try {
    await chrome.notifications.create(`script-shelf-timer-${job.id}-${status}`, {
      type: 'basic',
      iconUrl: NOTIFICATION_ICON_URL,
      title,
      message: notificationMessage,
      priority: 1,
    });
    await logExtensionEvent('background', 'timer_notification_created', {
      jobId: job.id,
      status,
      title,
      target,
    });
  } catch (error) {
    await logExtensionEvent('background', 'timer_notification_failed', {
      jobId: job.id,
      status,
      error: describeError(error),
    });
  }
}

async function getScheduledJobs() {
  const result = await chrome.storage.local.get(SCHEDULE_STORAGE_KEY);
  return result[SCHEDULE_STORAGE_KEY] ?? {};
}

async function setScheduledJobs(jobs) {
  await chrome.storage.local.set({ [SCHEDULE_STORAGE_KEY]: jobs });
}

async function rescheduleTimerJob(job, reason) {
  const jobs = await getScheduledJobs();
  if (!jobs[job.id]) {
    return;
  }

  const nextSendAt = Date.now() + TIMER_RETRY_DELAY_MS;
  jobs[job.id] = {
    ...jobs[job.id],
    status: 'scheduled',
    lastError: reason,
    sendAt: nextSendAt,
  };
  await setScheduledJobs(jobs);
  await chrome.alarms.create(alarmNameForId(job.id), { when: nextSendAt });
  await logExtensionEvent('background', 'timer_job_rescheduled', {
    jobId: job.id,
    reason,
    sendAt: nextSendAt,
  });
}

function estimateQueuedSendAt(parentJob, job) {
  const parentSendAt = Number(parentJob?.sendAt);
  const queueDelaySeconds = Number(job?.queueDelaySeconds ?? job?.delaySeconds ?? 0);
  const base = Number.isFinite(parentSendAt) ? parentSendAt : Date.now();
  return base + Math.max(0, queueDelaySeconds) * 1000;
}

function refreshQueuedEstimateTree(jobs, parentJobId) {
  const parentJob = jobs[parentJobId];
  if (!parentJob) {
    return;
  }

  const children = Object.values(jobs)
    .filter((job) => job.afterJobId === parentJobId)
    .sort((first, second) => first.createdAt - second.createdAt);
  for (const child of children) {
    child.sendAt = estimateQueuedSendAt(parentJob, child);
    refreshQueuedEstimateTree(jobs, child.id);
  }
}

function jobMatchesCancelRequest(job, message) {
  if (!job) {
    return false;
  }

  if (message.jobId) {
    return job.id === message.jobId;
  }

  if (job.snippetId && message.snippetId) {
    if (!jobMatchesTarget(job, message)) {
      return false;
    }
    return job.snippetId === message.snippetId;
  }

  return Boolean(message.text && job.text === message.text && jobMatchesTarget(job, message));
}

function jobMatchesTarget(job, message) {
  if (message.chatId && job.chatId) {
    return String(message.chatId) === String(job.chatId);
  }

  if (message.targetUrl && job.targetUrl) {
    return String(message.targetUrl) === String(job.targetUrl);
  }

  return true;
}

async function sendSnippetMessageToTab(tabId, payload, jobId) {
  const firstAttempt = await sendMessageToTab(tabId, payload);
  if (firstAttempt.ok) {
    return firstAttempt;
  }

  await logExtensionEvent('background', 'timer_send_message_exception', {
    jobId,
    tabId,
    error: firstAttempt.error,
  });

  if (!isMissingReceiverError(firstAttempt.error)) {
    return firstAttempt;
  }

  await logExtensionEvent('background', 'timer_content_inject_attempt', { jobId, tabId });

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['fanslyContent.js'],
    });
    await logExtensionEvent('background', 'timer_content_inject_ok', { jobId, tabId });
  } catch (error) {
    await logExtensionEvent('background', 'timer_content_inject_failed', {
      jobId,
      tabId,
      error: describeError(error),
    });
    return { ok: false, error: describeError(error) };
  }

  const secondAttempt = await sendMessageToTab(tabId, payload);
  if (!secondAttempt.ok) {
    await logExtensionEvent('background', 'timer_send_after_inject_failed', {
      jobId,
      tabId,
      error: secondAttempt.error,
    });
  }

  return secondAttempt;
}

async function sendMessageToTab(tabId, payload) {
  try {
    return {
      ok: true,
      response: await chrome.tabs.sendMessage(tabId, payload),
    };
  } catch (error) {
    return {
      ok: false,
      error: describeError(error),
    };
  }
}

function isMissingReceiverError(error) {
  const message = String(error?.message || error || '');
  return /receiving end does not exist|could not establish connection/i.test(message);
}
