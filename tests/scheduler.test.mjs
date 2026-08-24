import test from 'node:test';
import assert from 'node:assert/strict';

import {
  alarmNameForId,
  activateDependentJobs,
  chooseScheduledFanslyTab,
  chooseFanslyTab,
  collectJobAndDependentIds,
  createScheduledMessage,
  getFanslyChatId,
  idFromAlarmName,
  jobMatchesSnippet,
  normalizeTargetUrl,
  normalizeDelayMinutes,
  normalizeDelaySeconds,
  normalizeQueueDelaySeconds,
} from '../scheduler.js';

test('normalizeDelayMinutes accepts 1-1440 minute range', () => {
  assert.equal(normalizeDelayMinutes('30'), 30);
  assert.equal(normalizeDelayMinutes(1440), 1440);
  assert.throws(() => normalizeDelayMinutes(0), /timer/i);
  assert.throws(() => normalizeDelayMinutes(1441), /timer/i);
  assert.throws(() => normalizeDelayMinutes('soon'), /timer/i);
});

test('normalizeDelaySeconds accepts minute and second inputs', () => {
  assert.equal(normalizeDelaySeconds({ minutes: 0, seconds: 10 }), 10);
  assert.equal(normalizeDelaySeconds({ minutes: 1, seconds: 0 }), 60);
  assert.equal(normalizeDelaySeconds({ minutes: 1, seconds: 30 }), 90);
  assert.throws(() => normalizeDelaySeconds({ minutes: 0, seconds: 0 }), /timer/i);
  assert.throws(() => normalizeDelaySeconds({ minutes: 1, seconds: 60 }), /timer/i);
  assert.throws(() => normalizeDelaySeconds({ minutes: 1.5, seconds: 0 }), /timer/i);
});

test('normalizeQueueDelaySeconds accepts immediate and delayed queue sends', () => {
  assert.equal(normalizeQueueDelaySeconds(0), 0);
  assert.equal(normalizeQueueDelaySeconds(30), 30);
  assert.throws(() => normalizeQueueDelaySeconds(-1), /queue/i);
});

test('createScheduledMessage stores exact send time and timer send mode', () => {
  const job = createScheduledMessage({
    text: ' Hello ',
    delaySeconds: 90,
    now: () => 1000,
    id: () => 'job-1',
  });

  assert.deepEqual(job, {
    id: 'job-1',
    text: 'Hello',
    mode: 'paste-send',
    typeDelayMs: 0,
    sendDelayMs: 800,
    delaySeconds: 90,
    delayMinutes: 1.5,
    createdAt: 1000,
    sendAt: 91000,
  });
});

test('createScheduledMessage can wait for another scheduled message', () => {
  const job = createScheduledMessage({
    text: 'Second',
    afterJobId: 'job-1',
    queueDelaySeconds: 30,
    now: () => 1000,
    id: () => 'job-2',
  });

  assert.equal(job.afterJobId, 'job-1');
  assert.equal(job.queueDelaySeconds, 30);
  assert.equal(job.delaySeconds, 30);
  assert.equal(job.status, 'waiting');
});

test('activateDependentJobs schedules waiting jobs from send completion time', () => {
  const jobs = {
    first: { id: 'first', text: 'First', status: 'scheduled', sendAt: 1000, createdAt: 1 },
    second: {
      id: 'second',
      text: 'Second',
      afterJobId: 'first',
      status: 'waiting',
      queueDelaySeconds: 30,
      sendAt: 2000,
      createdAt: 2,
    },
  };

  const activated = activateDependentJobs(jobs, 'first', 5000);

  assert.deepEqual(activated.map((job) => job.id), ['second']);
  assert.equal(jobs.second.status, 'scheduled');
  assert.equal(jobs.second.parentJobId, 'first');
  assert.equal(jobs.second.afterJobId, undefined);
  assert.equal(jobs.second.sendAt, 35000);
});

test('collectJobAndDependentIds includes queued descendants', () => {
  const jobs = {
    first: { id: 'first' },
    second: { id: 'second', afterJobId: 'first' },
    third: { id: 'third', afterJobId: 'second' },
    other: { id: 'other' },
  };

  assert.deepEqual(
    collectJobAndDependentIds(jobs, ['first']).sort(),
    ['first', 'second', 'third'],
  );
});

test('createScheduledMessage can store Smart Paste timer mode', () => {
  const job = createScheduledMessage({
    text: 'Smart hello',
    delaySeconds: 10,
    mode: 'smart-paste-send',
    typeDelayMs: 140,
    now: () => 5000,
    id: () => 'job-smart',
  });

  assert.equal(job.mode, 'smart-paste-send');
  assert.equal(job.typeDelayMs, 140);
  assert.equal(job.sendAt, 15000);
  assert.throws(
    () => createScheduledMessage({ text: 'Bad', delaySeconds: 10, mode: 'smart-paste' }),
    /mode/i,
  );
});

test('createScheduledMessage keeps snippet metadata for popup indicators', () => {
  const job = createScheduledMessage({
    text: 'Ping',
    delayMinutes: 5,
    snippetId: 'snippet-1',
    title: 'Follow up',
    targetUrl: 'https://fansly.com/messages/123?x=1',
    fanName: 'Anna Lie',
    tabId: 9,
    now: () => 2000,
    id: () => 'job-2',
  });

  assert.equal(job.snippetId, 'snippet-1');
  assert.equal(job.title, 'Follow up');
  assert.equal(job.targetUrl, 'https://fansly.com/messages/123');
  assert.equal(job.chatId, '123');
  assert.equal(job.fanName, 'Anna Lie');
  assert.equal(job.tabId, 9);
});

test('jobMatchesSnippet prefers snippet ids and falls back to text', () => {
  assert.equal(
    jobMatchesSnippet({ snippetId: 'snippet-1', text: 'A' }, { id: 'snippet-1', text: 'B' }),
    true,
  );
  assert.equal(
    jobMatchesSnippet({ snippetId: 'snippet-1', text: 'A' }, { id: 'snippet-2', text: 'A' }),
    false,
  );
  assert.equal(jobMatchesSnippet({ text: 'A' }, { id: 'snippet-2', text: 'A' }), true);
  assert.equal(jobMatchesSnippet({ text: 'A' }, { id: 'snippet-2', text: 'B' }), false);
});

test('alarm names round trip scheduled message ids', () => {
  const name = alarmNameForId('job-1');

  assert.equal(idFromAlarmName(name), 'job-1');
  assert.equal(idFromAlarmName('other'), null);
});

test('chooseFanslyTab prefers message tabs', () => {
  const tabs = [
    { id: 1, url: 'https://fansly.com/home', active: true },
    { id: 2, url: 'https://fansly.com/messages/123', active: false },
    { id: 3, url: 'https://example.com/messages/123', active: true },
  ];

  assert.equal(chooseFanslyTab(tabs).id, 2);
  assert.equal(chooseFanslyTab([{ id: 4, url: 'https://fansly.com/home', active: true }]).id, 4);
  assert.equal(chooseFanslyTab([{ id: 5, url: 'https://example.com', active: true }]), null);
});

test('chooseScheduledFanslyTab sends only to the scheduled chat', () => {
  const tabs = [
    { id: 1, url: 'https://fansly.com/messages/111', active: true },
    { id: 2, url: 'https://fansly.com/messages/222', active: false },
  ];

  assert.equal(chooseScheduledFanslyTab(tabs, { chatId: '222' }).id, 2);
  assert.equal(chooseScheduledFanslyTab(tabs, { chatId: '333' }), null);
  assert.equal(chooseScheduledFanslyTab(tabs, {}), null);
});

test('chat url helpers normalize Fansly message targets', () => {
  assert.equal(getFanslyChatId('https://fansly.com/messages/123?x=1'), '123');
  assert.equal(getFanslyChatId('https://fansly.com/home'), '');
  assert.equal(normalizeTargetUrl('https://fansly.com/messages/123?x=1#top'), 'https://fansly.com/messages/123');
});
