const { test } = require('node:test');
const assert = require('node:assert/strict');
const User = require('../src/models/user.model').default;
const sources = require('../src/services/public-rating-sources.service');
const { currentExternalRating, syncExternalRatings } = require('../src/services/external-rating.service');

const lastSync = new Date('2026-12-01T00:00:00Z');
const member = {
  _id: 'member1', studentId: '0101',
  associationIdentity: { studentId: '0101', userId: '21' },
  ojInfo: { cwnuoj: '9' }, associationOjSyncedUserId: '21',
  rating: 9000, ratingInfo: {
    websiteId: '21', ojUid: '9', website: 1201, cwnuoj: 1400, checkedAt: lastSync, syncedAt: lastSync,
  },
};

test('current Rating uses two equal weights and does not borrow legacy scores or previous bindings', () => {
  assert.equal(currentExternalRating(member).rating, 1300.5);
  const unlinked = { ...member, associationIdentity: undefined, associationOjSyncedUserId: undefined };
  assert.deepEqual(currentExternalRating(unlinked), {
    rating: 700, ratingInfo: { website: null, cwnuoj: 1400, syncedAt: null },
  });
  assert.equal(currentExternalRating({ ...member, studentId: 'a new owner' }).rating, 0);
  assert.equal(currentExternalRating({ ...member, associationOjSyncedUserId: 'other' }).rating, 600.5);
  assert.equal(currentExternalRating({ ...member, ojInfo: { cwnuoj: '42' } }).rating, 600.5);
  assert.equal(currentExternalRating({ ...member, ratingInfo: { contest: 9999 } }).rating, 0);
});

function mockSync(t, members, websiteResults, ojResults, matched = 1) {
  const query = t.mock.method(User, 'find', () => ({ select: () => ({ lean: async () => members }) }));
  const website = t.mock.method(sources, 'fetchWebsiteRatings', async () => new Map(websiteResults));
  const oj = t.mock.method(sources, 'fetchOjRatings', async () => new Map(ojResults));
  const save = t.mock.method(User, 'updateOne', async () => ({ matchedCount: matched }));
  return { query, website, oj, save };
}

test('sync stores independent source ratings, exact halves, true zero and successful missing accounts', async t => {
  const members = [member, { _id: 'member2', studentId: '20', ojInfo: { cwnuoj: '7' } },
    { _id: 'member3', studentId: '30' }, { ...member, _id: 'member4', ojInfo: { cwnuoj: '' } }];
  const { query, website, oj, save } = mockSync(t, members, [['21', 1301]], [['9', 0], ['7', null]]);
  assert.deepEqual(await syncExternalRatings(), { total: 4, count: 4, failed: 0, skipped: 0 });
  assert.deepEqual(query.mock.calls[0].arguments[0], { role: { $ne: 'Teacher' } });
  assert.deepEqual(website.mock.calls[0].arguments[0], ['21']);
  assert.deepEqual(oj.mock.calls[0].arguments[0], ['9', '7']);
  const updates = save.mock.calls.map(call => call.arguments[1].$set);
  assert.deepEqual(updates.map(u => [u.rating, u.ratingInfo.website, u.ratingInfo.cwnuoj]),
    [[650.5, 1301, 0], [0, null, null], [0, null, null], [650.5, 1301, null]]);
  assert.ok(updates.every(u => u.ratingInfo.syncedAt instanceof Date));
});

test('outage retains a matching cached source and allows the other source to update; a new account starts empty', async t => {
  const { save } = mockSync(t, [member, { ...member, _id: 'member2', ojInfo: { cwnuoj: '10' } }], [['21', 1100]], []);
  assert.deepEqual(await syncExternalRatings(), { total: 2, count: 0, failed: 2, skipped: 0 });
  const [same, changed] = save.mock.calls.map(call => call.arguments[1].$set);
  assert.equal(same.rating, 1250);
  assert.equal(same.ratingInfo.syncedAt, lastSync);
  assert.equal(changed.rating, 550);
  assert.equal(changed.ratingInfo.cwnuoj, null);
  assert.equal(changed.ratingInfo.syncedAt, null);
  assert.ok(changed.ratingInfo.checkedAt > lastSync);
});

test('authoritative missing account clears a previous score while a concurrent rebind or refresh skips the write', async t => {
  const { query, save } = mockSync(t, [member], [['21', null]], [['9', 0]], 0);
  assert.deepEqual(await syncExternalRatings({ userId: member._id }), { total: 1, count: 0, failed: 0, skipped: 1 });
  assert.equal(query.mock.calls[0].arguments[0]._id, member._id);
  const [filter, { $set }] = save.mock.calls[0].arguments;
  assert.deepEqual(filter, { _id: member._id, role: { $ne: 'Teacher' }, studentId: member.studentId,
    'associationIdentity.userId': '21', 'associationIdentity.studentId': member.studentId,
    associationOjSyncedUserId: '21', 'ojInfo.cwnuoj': '9', 'ratingInfo.checkedAt': lastSync });
  assert.deepEqual([$set.rating, $set.ratingInfo.website, $set.ratingInfo.cwnuoj], [0, null, 0]);
});

test('dry-run reads public ratings and never writes or assigns guessed usernames', async t => {
  const { website, oj, save } = mockSync(t, [{ _id: 'new', studentId: '1', ojInfo: { cwnuoj: 'nickname' } }], [], []);
  assert.deepEqual(await syncExternalRatings({ dryRun: true }), { total: 1, count: 1, failed: 0, skipped: 0 });
  assert.deepEqual(website.mock.calls[0].arguments, [[]]);
  assert.deepEqual(oj.mock.calls[0].arguments, [[]]);
  assert.equal(save.mock.callCount(), 0);
});
