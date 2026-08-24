export const SCHEDULE_STORAGE_KEY = 'scriptShelfScheduledMessages';
export const ALARM_PREFIX = 'script-shelf-send:';
export const SCHEDULED_SEND_DELAY_MS = 800;

const MAX_DELAY_SECONDS = 1440 * 60;

export function normalizeDelayMinutes(value) {
  const delay = Number(value);
  if (!Number.isFinite(delay) || delay < 1 || delay > 1440) {
    throw new Error('Timer must be between 1 and 1440 minutes');
  }

  return delay;
}

export function normalizeDelaySeconds({ minutes = 0, seconds = 0 } = {}) {
  const normalizedMinutes = Number(minutes);
  const normalizedSeconds = Number(seconds);

  if (
    !Number.isInteger(normalizedMinutes) ||
    !Number.isInteger(normalizedSeconds) ||
    normalizedMinutes < 0 ||
    normalizedSeconds < 0 ||
    normalizedSeconds > 59
  ) {
    throw new Error('Timer must use whole minutes and 0-59 seconds');
  }

  const totalSeconds = normalizedMinutes * 60 + normalizedSeconds;
  if (totalSeconds < 1 || totalSeconds > MAX_DELAY_SECONDS) {
    throw new Error('Timer must be between 1 second and 1440 minutes');
  }

  return totalSeconds;
}

export function createScheduledMessage({
  text,
  delaySeconds,
  delayMinutes,
  mode = 'paste-send',
  typeDelayMs = 0,
  afterJobId = '',
  queueDelaySeconds = null,
  snippetId = '',
  title = '',
  source = '',
  targetUrl = '',
  chatId = '',
  fanName = '',
  tabId = null,
  now = Date.now,
  id = createId,
} = {}) {
  const trimmedText = String(text ?? '').trim();
  if (!trimmedText) {
    throw new Error('Script content is empty');
  }
  if (!['paste-send', 'smart-paste-send'].includes(mode)) {
    throw new Error('Timer send mode is invalid');
  }

  const normalizedQueueDelaySeconds = afterJobId
    ? normalizeQueueDelaySeconds(queueDelaySeconds ?? delaySeconds ?? 0)
    : null;
  const normalizedDelaySeconds = normalizedQueueDelaySeconds ??
    (delaySeconds == null
      ? normalizeDelayMinutes(delayMinutes) * 60
      : normalizeTotalDelaySeconds(delaySeconds));
  const createdAt = now();

  const job = {
    id: typeof id === 'function' ? id() : String(id),
    text: trimmedText,
    mode,
    typeDelayMs: mode === 'smart-paste-send' ? Math.max(0, Number(typeDelayMs) || 0) : 0,
    sendDelayMs: SCHEDULED_SEND_DELAY_MS,
    delaySeconds: normalizedDelaySeconds,
    delayMinutes: normalizedDelaySeconds / 60,
    createdAt,
    sendAt: createdAt + normalizedDelaySeconds * 1000,
  };

  if (afterJobId) {
    job.afterJobId = String(afterJobId);
    job.queueDelaySeconds = normalizedQueueDelaySeconds;
    job.status = 'waiting';
  }
  if (snippetId) {
    job.snippetId = String(snippetId);
  }
  if (title) {
    job.title = String(title);
  }
  if (source) {
    job.source = String(source);
  }
  if (targetUrl) {
    job.targetUrl = normalizeTargetUrl(targetUrl);
  }
  if (chatId) {
    job.chatId = String(chatId);
  } else if (targetUrl) {
    const parsedChatId = getFanslyChatId(targetUrl);
    if (parsedChatId) {
      job.chatId = parsedChatId;
    }
  }
  if (fanName) {
    job.fanName = String(fanName).trim();
  }
  if (Number.isInteger(tabId)) {
    job.tabId = tabId;
  }

  return job;
}

export function alarmNameForId(id) {
  return `${ALARM_PREFIX}${id}`;
}

export function idFromAlarmName(name) {
  return String(name || '').startsWith(ALARM_PREFIX) ? String(name).slice(ALARM_PREFIX.length) : null;
}

export function chooseFanslyTab(tabs = []) {
  const candidates = tabs.filter((tab) => typeof tab.id === 'number' && isFanslyUrl(tab.url));
  return (
    candidates.find((tab) => tab.url.includes('/messages/')) ??
    candidates.find((tab) => tab.active) ??
    candidates[0] ??
    null
  );
}

export function chooseScheduledFanslyTab(tabs = [], job = {}) {
  const candidates = tabs.filter((tab) => typeof tab.id === 'number' && isFanslyUrl(tab.url));
  if (!candidates.length) {
    return null;
  }

  if (job.chatId) {
    const chatId = String(job.chatId);
    return (
      candidates.find((tab) => getFanslyChatId(tab.url) === chatId) ??
      null
    );
  }

  if (job.targetUrl) {
    const targetUrl = normalizeTargetUrl(job.targetUrl);
    return candidates.find((tab) => normalizeTargetUrl(tab.url) === targetUrl) ?? null;
  }

  return null;
}

export function jobMatchesSnippet(job, snippet = {}) {
  if (!job) {
    return false;
  }

  if (job.snippetId && snippet.id) {
    return job.snippetId === snippet.id;
  }

  return Boolean(snippet.text && job.text === snippet.text);
}

export function getFanslyChatId(url = '') {
  return String(url).match(/\/messages\/(\d+)/i)?.[1] ?? '';
}

export function normalizeTargetUrl(url = '') {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    parsed.search = '';
    return parsed.toString();
  } catch {
    return String(url || '').split('#')[0].split('?')[0];
  }
}

function createId() {
  if (globalThis.crypto?.randomUUID) {
    return `scheduled-${globalThis.crypto.randomUUID()}`;
  }

  return `scheduled-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isFanslyUrl(url = '') {
  return /^https:\/\/([^.]+\.)?fansly\.com\//i.test(url);
}

function normalizeTotalDelaySeconds(value) {
  const totalSeconds = Number(value);
  if (!Number.isInteger(totalSeconds) || totalSeconds < 1 || totalSeconds > MAX_DELAY_SECONDS) {
    throw new Error('Timer must be between 1 second and 1440 minutes');
  }

  return totalSeconds;
}

export function normalizeQueueDelaySeconds(value) {
  const totalSeconds = Number(value);
  if (!Number.isInteger(totalSeconds) || totalSeconds < 0 || totalSeconds > MAX_DELAY_SECONDS) {
    throw new Error('Queue delay must be between 0 seconds and 1440 minutes');
  }

  return totalSeconds;
}

export function activateDependentJobs(jobs, parentJobId, now = Date.now()) {
  const directDependents = Object.values(jobs)
    .filter((job) => job.afterJobId === parentJobId)
    .sort((first, second) => first.createdAt - second.createdAt);

  for (const job of directDependents) {
    const queueDelaySeconds = Number(job.queueDelaySeconds ?? job.delaySeconds ?? 0);
    job.parentJobId = parentJobId;
    job.status = 'scheduled';
    delete job.afterJobId;
    job.sendAt = now + Math.max(0, queueDelaySeconds) * 1000;
  }

  return directDependents;
}

export function collectJobAndDependentIds(jobs, jobIds) {
  const collected = new Set(jobIds.filter(Boolean));
  let changed = true;

  while (changed) {
    changed = false;
    for (const job of Object.values(jobs)) {
      if (job.afterJobId && collected.has(job.afterJobId) && !collected.has(job.id)) {
        collected.add(job.id);
        changed = true;
      }
    }
  }

  return [...collected];
}
