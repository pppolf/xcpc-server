const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getLeaderboard } = require('../src/controllers/rating.controller');
const { setSeason } = require('../src/controllers/config.controller');
const config = require('../src/services/config.service');
const User = require('../src/models/user.model').default;
const ContestRecord = require('../src/models/contest-record.model').default;
const SeasonRating = require('../src/models/season-rating.model').default;

const season = '2025-2026';
const nextSeason = '2026-2027';

function member(studentId, website, cwnuoj) {
  const websiteId = String(100 + Number(studentId));
  const ojUid = String(200 + Number(studentId));
  return {
    _id: 'member-' + studentId, studentId, realName: '队员' + studentId,
    college: '测试学院', role: 'Member', status: 'Active', trainingTeam: 'First',
    associationIdentity: { userId: websiteId, studentId },
    associationOjSyncedUserId: websiteId, ojInfo: { cwnuoj: ojUid },
    ratingInfo: { websiteId, ojUid, website, cwnuoj }, rating: 9999,
  };
}

function mockMemberQuery(t, members) {
  t.mock.method(User, 'find', filter => {
    assert.deepEqual(filter.role, { $ne: 'Teacher' });
    return { select: () => ({ lean: async () => structuredClone(members) }) };
  });
}

async function request(handler, payload) {
  const res = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; },
  };
  await handler(payload, res);
  return res.body;
}

test('current leaderboard orders computed scores descending, breaking ties by student ID', async t => {
  t.mock.method(config, 'getCurrentSeason', () => nextSeason);
  t.mock.method(SeasonRating, 'distinct', async () => [season]);
  const legacyOnly = { ...member('04', null, null), ratingInfo: { contest: 8500, legacy: 1499 } };
  mockMemberQuery(t, [
    member('02', 0, 1001), legacyOnly, member('03', 2000, 500), member('01', 1001, null),
  ]);

  const { success, data } = await request(getLeaderboard, { query: {} });
  assert.equal(success, true);
  assert.equal(data.isCurrent, true);
  assert.deepEqual(data.seasons, [nextSeason, season]);
  assert.deepEqual(data.list.map(row => [row.studentId, row.total, row.website, row.cwnuoj, row.ratingRule]), [
    ['03', 1250, 2000, 500, 'external'],
    ['01', 500.5, 1001, null, 'external'],
    ['02', 500.5, 0, 1001, 'external'],
    ['04', 0, null, null, 'external'],
  ]);
});

test('historical leaderboard returns archived totals and only supplies sources recorded by the new rule', async t => {
  t.mock.method(config, 'getCurrentSeason', () => nextSeason);
  t.mock.method(SeasonRating, 'distinct', async () => [season]);
  const currentMember = member('01', 4000, 4000);
  const legacy = {
    userId: currentMember, trainingTeam: 'Second', finalRating: 1300.25,
    contestScore: 1000, practiceScore: 250, rank: 1,
  };
  const external = {
    userId: member('02', 3000, 3000), finalRating: 0, ratingRule: 'external',
    website: 0, cwnuoj: null, rank: 2,
  };
  t.mock.method(SeasonRating, 'find', filter => {
    assert.deepEqual(filter, { season });
    return {
      populate() { return this; },
      sort(order) {
        assert.equal(order.finalRating, -1);
        return this;
      },
      lean: async () => [legacy, external],
    };
  });

  const { success, data } = await request(getLeaderboard, { query: { season } });
  assert.equal(success, true);
  assert.equal(data.isCurrent, false);
  assert.equal(data.season, season);
  assert.deepEqual(data.list.map(row => [row.total, row.ratingRule, row.website, row.cwnuoj]), [
    [1300.25, 'legacy', null, null], [0, 'external', 0, null],
  ]);
  assert.equal(data.list[0].trainingTeam, 'Second');
});

test('retrying a season switch keeps earlier snapshots and never resets live member ratings', async t => {
  const members = [member('02', null, 801), member('01', 1099, 602)];
  mockMemberQuery(t, members);
  const memberWrites = ['updateMany', 'updateOne', 'findOneAndUpdate', 'bulkWrite'].map(method =>
    t.mock.method(User, method, () => assert.fail('Season switch must not update member ratings'))
  );
  let activeSeason = season;
  t.mock.method(config, 'getCurrentSeason', () => activeSeason);
  let attempts = 0;
  t.mock.method(config, 'updateCurrentSeason', async value => {
    if (++attempts === 1) throw new Error('simulated config write failure after snapshot');
    activeSeason = value;
  });
  t.mock.method(ContestRecord, 'updateMany', async () => ({ modifiedCount: 0 }));
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  const prior = { season, userId: members[0]._id, finalRating: 990, contestScore: 730, practiceScore: 260 };
  const snapshots = new Map([[prior.userId, structuredClone(prior)]]);
  const archive = t.mock.method(SeasonRating, 'bulkWrite', async operations => {
    for (const { updateOne } of operations) {
      const { filter, update, upsert } = updateOne;
      assert.deepEqual(filter, { userId: update.$setOnInsert?.userId, season });
      assert.equal(upsert, true);
      assert.equal(updateOne.timestamps, false);
      assert.deepEqual(Object.keys(update), ['$setOnInsert']);
      if (!snapshots.has(filter.userId)) snapshots.set(filter.userId, structuredClone(update.$setOnInsert));
    }
  });

  const switchSeason = () => request(setSeason, { body: { season: nextSeason } });
  assert.equal((await switchSeason()).success, false);
  assert.equal(activeSeason, season);
  const initialSnapshot = structuredClone(snapshots.get(members[1]._id));
  const { createdAt, updatedAt, ...score } = initialSnapshot;
  assert.ok(createdAt instanceof Date);
  assert.deepEqual(createdAt, updatedAt);
  assert.deepEqual(score, {
    userId: members[1]._id, season, finalRating: 850.5, ratingRule: 'external',
    website: 1099, cwnuoj: 602, trainingTeam: 'First', rank: 1,
  });

  // Simulate a new upstream rating between the interrupted switch and its retry.
  members[1].ratingInfo.website = 9999;
  assert.equal((await switchSeason()).success, true);
  assert.equal(activeSeason, nextSeason);
  assert.equal(archive.mock.callCount(), 2);
  assert.equal(snapshots.size, 2);
  assert.deepEqual(snapshots.get(prior.userId), prior);
  assert.deepEqual(snapshots.get(members[1]._id), initialSnapshot);
  assert.equal((await switchSeason()).success, true);
  assert.equal(archive.mock.callCount(), 2);
  for (const write of memberWrites) assert.equal(write.mock.callCount(), 0);
});
