const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const express = require('express');
const cron = require('node-cron').default;
const { Types } = require('mongoose');
const { generateToken } = require('../src/utils/jwt');
const GlobalSetting = require('../src/models/global-setting.model').default;
const Training = require('../src/models/training.model').default;
const User = require('../src/models/user.model').default;
const bindingService = require('../src/services/association-oj-bindings.service');
const crawlerService = require('../src/services/crawler.service');
const trainingSync = require('../src/services/training-sync.service');
const { parseAndSyncRank } = require('../src/utils/vjudge');
const { initScheduledJobs } = require('../src/jobs/schedule');
const trainingRoutes = require('../src/routes/training.routes').default;

const settingsKey = 'TRAINING_AUTO_SYNC_DEADLINE';
const deadline = '2026-11-25 18:30:00';
const cutoff = Date.parse('2026-11-25T10:30:00Z');
const vjudgeRank = {
  participants: { 1: ['active'] },
  submissions: [[1, 0, 1, 20]],
};

test('VJudge uses the account name from current participant objects and supports legacy arrays', async t => {
  const modern = new Types.ObjectId();
  const legacy = new Types.ObjectId();
  t.mock.method(User, 'find', async () => [
    { _id: modern, ojInfo: { vjudge: 'Modern' } },
    { _id: legacy, ojInfo: { vjudge: 'legacy' } },
  ]);
  t.mock.method(axios, 'get', async () => ({ data: {
    participants: { 1: { type: 'user', name: 'modern', nickname: 'legacy' }, 2: ['legacy', '队员'] },
    submissions: [[1, 0, 1, 20], [1, 1, 1, 40], [2, 0, 1, 60]],
  } }));
  t.mock.method(Training.prototype, 'save', async function () { return this; });
  const training = new Training({ platform: 'VJUDGE', vjudgeContestId: '42', problemCount: 2, targetCount: 2 });
  await parseAndSyncRank(training);
  assert.deepEqual(training.ranklist.map(row => [row.userId, row.solved, row.isPassed]), [
    [modern, 2, true], [legacy, 1, false],
  ]);
});

test('migration preserves the full original Beijing cutoff day and skips explicitly configured records', async t => {
  let value = null;
  t.mock.method(GlobalSetting, 'findOne', filter => {
    assert.deepEqual(filter, { key: settingsKey });
    return { lean: async () => value && { value } };
  });
  const update = t.mock.method(Training, 'updateMany', async (filter, { $set, $inc }, options) => {
    assert.deepEqual(filter.autoSyncDeadline, { $exists: false });
    assert.deepEqual(filter.platform.$in, trainingSync.trainingSyncPlatforms);
    assert.equal($set.autoSyncDeadline.toISOString(), '2026-11-25T16:00:00.000Z');
    assert.equal($inc.__v, 1);
    assert.equal(options.timestamps, false);
  });
  await trainingSync.migrateLegacyTrainingSyncDeadline();
  value = '2026-02-30';
  await trainingSync.migrateLegacyTrainingSyncDeadline();
  assert.equal(update.mock.callCount(), 0);
  value = '2026-11-25';
  await trainingSync.migrateLegacyTrainingSyncDeadline();
  assert.equal(update.mock.callCount(), 1);
});

test('each cutoff is checked independently, including when a remote request crosses its cutoff', async t => {
  let now = cutoff - 1;
  t.mock.method(Date, 'now', () => now);
  const trainings = [1, 2, 3, 4, 5].map(vjudgeContestId => new Training({
    platform: 'VJUDGE',
    vjudgeContestId,
    autoSyncDeadline: vjudgeContestId === 5 ? null : new Date(cutoff + (vjudgeContestId === 3 ? 1000 : 0)),
    startTime: new Date(now - 1000),
    problemCount: 2,
    targetCount: 1,
    ranklist: [{ userId: new Types.ObjectId(), solved: 2, realName: '原队员' }],
  }));
  t.mock.method(Training, 'find', filter => {
    assert.deepEqual(filter.platform.$in, ['VJUDGE', 'NOWCODER', 'CWNUOJ', 'ASSOCIATION_BOARD', 'VP_SYSTEM']);
    assert.equal(filter.startTime.$lte.getTime(), now);
    assert.equal(filter.autoSyncDeadline.$gt.getTime(), now);
    return { select: () => ({ sort: () => ({ lean: async () => trainings.filter(training => training.autoSyncDeadline > filter.autoSyncDeadline.$gt).map(({ _id }) => ({ _id })) }) }) };
  });
  t.mock.method(Training, 'findOne', async ({ _id, autoSyncDeadline }) =>
    trainings.find(training => training._id.equals(_id) && training.autoSyncDeadline > autoSyncDeadline.$gt));
  const activeId = new Types.ObjectId();
  t.mock.method(User, 'find', async () => [{ _id: activeId, ojInfo: { vjudge: 'active' } }]);
  const fetched = [];
  t.mock.method(axios, 'get', async url => {
    fetched.push(url.split('/').pop());
    if (url.endsWith('/1')) throw new Error('source unavailable');
    if (url.endsWith('/2')) now++;
    return { data: vjudgeRank };
  });
  const saved = [];
  t.mock.method(Training.prototype, 'save', async function () { saved.push(this); });
  t.mock.method(console, 'error', () => {});

  assert.deepEqual(await trainingSync.syncScheduledTrainings(), { synced: 1, failed: 1, skipped: 2 });
  assert.deepEqual(fetched, ['1', '2', '3']);
  assert.deepEqual(saved, [trainings[2]]);
  assert.ok(saved[0].lastSyncedAt instanceof Date);
  assert.deepEqual(saved[0].ranklist.map(row => row.solved), [1, 2]);
  assert.equal(saved[0].ranklist[1].realName, '原队员');
});

test('daily cron syncs Rating after bindings, then awaits brushing stats before training', async t => {
  const order = [];
  let dailyJob;
  let reply;
  t.mock.method(cron, 'schedule', (expression, run, options) => {
    if (expression !== '0 3 * * *') return;
    assert.deepEqual(options, { timezone: 'Asia/Shanghai', noOverlap: true });
    dailyJob = run;
  });
  t.mock.method(bindingService, 'syncAllMemberOjAccounts', async () => {
    order.push('bindings');
    return { synced: 0, skipped: 0, failed: 0 };
  });
  const ratings = t.mock.method(require('../src/services/external-rating.service'), 'syncExternalRatings', async () => {
    order.push('ratings');
    return { total: 1, count: 1, failed: 0, skipped: 0 };
  });
  const practice = t.mock.method(crawlerService, 'refreshAllMembers', async () => {
    await new Promise(resolve => { reply = resolve; });
    order.push('practice');
    return { successCount: 1, failCount: 1 };
  });
  t.mock.method(trainingSync, 'syncScheduledTrainings', async () => {
    order.push('training');
    return { synced: 1, skipped: 0, failed: 0 };
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});

  initScheduledJobs();
  const run = dailyJob();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['bindings', 'ratings']);
  reply();
  await run;
  assert.deepEqual(order, ['bindings', 'ratings', 'practice', 'training']);

  practice.mock.mockImplementation(async () => { throw new Error('batch failed'); });
  await dailyJob();
  assert.deepEqual(order, ['bindings', 'ratings', 'practice', 'training', 'bindings', 'ratings']);

  order.length = 0;
  ratings.mock.mockImplementation(async () => { throw new Error('Rating source unavailable'); });
  practice.mock.mockImplementation(async () => { order.push('practice'); return { successCount: 1, failCount: 0 }; });
  await dailyJob();
  assert.deepEqual(order, ['bindings', 'practice', 'training']);
});

test('historical sync refreshes website bindings first, bypasses scheduling deadlines and keeps unlinked scores', async t => {
  const activeId = new Types.ObjectId();
  const history = new Training({
    platform: 'VJUDGE', vjudgeContestId: '42', autoSyncDeadline: null, problemCount: 2, targetCount: 1,
    ranklist: [{ userId: activeId, solved: 2, isPassed: true }],
  });
  const accounts = t.mock.method(bindingService, 'syncAllMemberOjAccounts', async () => ({ synced: 0, skipped: 0, failed: 1 }));
  const find = t.mock.method(Training, 'find', filter => {
    assert.equal(filter.autoSyncDeadline, undefined);
    return { select: () => ({ sort: () => ({ lean: async () => [history] }) }) };
  });
  await assert.rejects(trainingSync.syncTrainingHistory(), /本次历史成绩未更新/);
  assert.equal(find.mock.callCount(), 0);

  accounts.mock.mockImplementation(async () => ({ synced: 1, skipped: 0, failed: 0 }));
  t.mock.method(Training, 'findOne', async () => history);
  t.mock.method(User, 'find', async filter => {
    assert.deepEqual(filter.$or[1]._id.$in, [activeId]);
    return [{ _id: activeId, ojInfo: {} }];
  });
  t.mock.method(axios, 'get', async () => ({ data: vjudgeRank }));
  const save = t.mock.method(Training.prototype, 'save', async function () { return this; });
  const result = await trainingSync.syncTrainingHistory();
  assert.deepEqual(result.synced, [String(history._id)]);
  assert.deepEqual(result.failed, []);
  assert.equal(save.mock.callCount(), 1);
  assert.equal(history.ranklist[0].solved, 2);
  assert.equal(history.autoSyncDeadline, null);
});

test('settings and manual sync require training managers, and manual sync works after cutoff', async t => {
  const app = express();
  app.use(express.json());
  app.use('/training', trainingRoutes);
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (path, role, method = 'GET', body) => {
    const token = generateToken({ role, userId: 'local-user', username: 'local-user', authSource: 'association' });
    return fetch(`http://127.0.0.1:${server.address().port}/training/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  };

  t.mock.method(GlobalSetting, 'findOne', () => ({ lean: async () => null }));
  const training = new Training({ platform: 'VJUDGE', vjudgeContestId: '42', problemCount: 1, targetCount: 1 });
  const other = new Training({ platform: 'VJUDGE' });
  const list = [training, other];
  const update = t.mock.method(Training, 'findOneAndUpdate', ({ _id, platform }, { $set, $inc }) => ({
    select: () => ({ lean: async () => {
      const match = list.find(item => item._id.equals(_id) && platform.$in.includes(item.platform));
      if (!match) return null;
      assert.equal($inc.__v, 1);
      match.autoSyncDeadline = $set.autoSyncDeadline;
      return { autoSyncDeadline: match.autoSyncDeadline };
    } }),
  }));
  t.mock.method(Training, 'find', () => ({ sort: async () => list }));
  t.mock.method(Training, 'findById', async () => training);
  t.mock.method(Training.prototype, 'save', async function () { return this; });
  t.mock.method(User, 'find', async () => []);
  const remote = t.mock.method(axios, 'get', async () => ({ data: vjudgeRank }));
  t.mock.method(Date, 'now', () => cutoff + 1);
  const settings = `${training._id}/sync-settings`;
  const readList = async () => (await (await request('', 'Member')).json()).data;

  assert.equal((await request(settings, 'Member', 'PUT', { deadline })).status, 403);
  assert.equal((await request('42/refresh', 'Member', 'POST')).status, 403);
  assert.equal(remote.mock.callCount(), 0);
  assert.equal((await request(settings, 'Captain', 'PUT', { deadline: '2026-02-30 18:30:00' })).status, 400);
  assert.equal((await request(settings, 'Captain', 'PUT', { deadline: '2026-11-25 24:00:00' })).status, 400);
  assert.equal(update.mock.callCount(), 0);
  assert.equal((await request(settings, 'Captain', 'PUT', { deadline })).status, 200);
  assert.equal(training.autoSyncDeadline.getTime(), cutoff);
  assert.deepEqual((await readList()).map(item => item.autoSyncDeadline), [deadline, null]);

  const manual = await (await request('42/refresh', 'Captain', 'POST')).json();
  assert.equal(manual.success, true, manual.message);
  assert.ok(manual.data.lastSyncedAt);
  assert.equal(remote.mock.callCount(), 1);
  assert.equal((await request(settings, 'Captain', 'PUT', { deadline: null })).status, 200);
  assert.deepEqual((await readList()).map(item => item.autoSyncDeadline), [null, null]);
});
