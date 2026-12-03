const assert = require('node:assert/strict');
const { test, before, beforeEach, after } = require('node:test');
const axios = require('axios');
const express = require('express');
process.env.JWT_SECRET = 'isolated-oj-bindings-test-secret';
const User = require('../src/models/user.model').default;
const GlobalSetting = require('../src/models/global-setting.model').default;
const { generateToken } = require('../src/utils/jwt');
const { syncAllMemberOjAccounts, getWebsiteTrainingAccount } = require('../src/services/association-oj-bindings.service');
const userRoutes = require('../src/routes/user.routes').default;

const websiteId = '9007199254740993';
const member = {
  _id: '111111111111111111111111', studentId: '001', username: 'member',
  associationIdentity: { studentId: '001', userId: websiteId },
};
const websiteAccounts = { cf: ' handle ', at: null, nc: '042', lg: '100', cwnuoj: '12' };
const savedAccounts = { cf: 'handle', at: '', nc: '042', lg: '100', cwnuoj: '12', vjudge: 'local' };
const apiKey = 'server-only-oj-bindings-test-key';

let server, base;
beforeEach(t => {
  t.mock.method(require('../src/services/external-rating.service'), 'refreshRatingAfterBindingChange', () => {});
});
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/users', userRoutes);
  server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await new Promise(resolve => server.close(resolve)); });

const select = value => ({ select: () => ({ lean: async () => value }) });
const mockKey = t => t.mock.method(GlobalSetting, 'findOne', ({ key }) => {
  assert.equal(key, 'CWNUPAA_CP_TRACKER_API_KEY');
  return { lean: async () => ({ value: apiKey }) };
});
const request = async authenticated => {
  const token = generateToken({ userId: member._id, username: member.username, role: 'Member', authSource: 'association' });
  const res = await fetch(base + '/users/oj-bindings/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(authenticated && { Authorization: 'Bearer ' + token }) },
    body: JSON.stringify({ userId: '222222222222222222222222', websiteUserId: '42' }),
  });
  return { status: res.status, body: await res.json() };
};

test('a member sync uses the verified binding and only updates the five website-owned accounts', async t => {
  mockKey(t);
  t.mock.method(User, 'findById', id => {
    assert.equal(id, member._id);
    return select(member);
  });
  t.mock.method(axios, 'post', async (url, body, options) => {
    assert.equal(url, 'https://www.cwnupaa.com/api/external/tracker/oj-accounts');
    assert.deepEqual(body, { userIds: [websiteId] });
    assert.equal(options.headers['X-API-Key'], apiKey);
    return { data: { code: 200, data: { byUser: { [websiteId]: websiteAccounts } } } };
  });
  t.mock.method(User, 'findOneAndUpdate', (filter, update) => {
    assert.equal(filter['associationIdentity.studentId'], member.studentId);
    assert.equal(filter['associationIdentity.userId'], websiteId);
    const requestedAt = update.$set.associationOjSyncedAt;
    assert.equal(filter.$or[1].associationOjSyncedAt.$lt, requestedAt);
    assert.deepEqual(update.$set, {
      'ojInfo.cf': 'handle', 'ojInfo.at': '', 'ojInfo.nc': '042', 'ojInfo.lg': '100',
      'ojInfo.cwnuoj': '12', associationOjSyncedAt: requestedAt, associationOjSyncedUserId: websiteId,
    });
    return select({ ojInfo: savedAccounts, associationOjSyncedAt: requestedAt });
  });
  assert.equal((await request(false)).status, 401);
  const { status, body } = await request(true);
  assert.equal(status, 200);
  assert.deepEqual(body.data.ojInfo, savedAccounts);
  assert.ok(body.data.associationOjSyncedAt);
  assert.ok(!JSON.stringify(body).includes(apiKey));
});

test('training reads a website OJ binding only for the identity that supplied the synced values', () => {
  const local = { ...member, ojInfo: savedAccounts };
  assert.equal(getWebsiteTrainingAccount(local, 'nc'), '');
  assert.equal(getWebsiteTrainingAccount({ ...local, associationOjSyncedUserId: '1' }, 'cwnuoj'), '');
  assert.equal(getWebsiteTrainingAccount({ ...local, associationOjSyncedUserId: websiteId }, 'nc'), '042');
  assert.equal(getWebsiteTrainingAccount({ ...local, associationOjSyncedUserId: websiteId, studentId: 'different' }, 'nc'), '');
});

test('stale identity and incomplete website data never overwrite stored accounts', async t => {
  mockKey(t);
  let current = { ...member, studentId: '003' };
  t.mock.method(User, 'findById', () => select(current));
  const write = t.mock.method(User, 'findOneAndUpdate', () => select(null));
  const read = t.mock.method(axios, 'post', async () => ({
    data: { code: 200, data: { byUser: { [websiteId]: { cf: 'missing-other-platforms' } } } },
  }));
  assert.equal((await request(true)).status, 409);
  assert.equal(read.mock.callCount(), 0);
  current = member;
  assert.equal((await request(true)).status, 502);
  assert.equal(write.mock.callCount(), 0);
});

test('an older manual response can return the newer saved state without overwriting it', async t => {
  mockKey(t);
  t.mock.method(User, 'findById', () => select(member));
  t.mock.method(axios, 'post', async () => ({
    data: { code: 200, data: { byUser: { [websiteId]: websiteAccounts } } },
  }));
  t.mock.method(User, 'findOneAndUpdate', () => select(null));
  t.mock.method(User, 'findOne', filter => {
    assert.equal(filter['associationIdentity.userId'], websiteId);
    return select({ ojInfo: { ...savedAccounts, nc: '99' }, associationOjSyncedAt: new Date() });
  });
  const { status, body } = await request(true);
  assert.equal(status, 200);
  assert.equal(body.data.ojInfo.nc, '99');
});

test('daily sync batches verified accounts and retains cache for a failed batch', async t => {
  mockKey(t);
  const members = Array.from({ length: 101 }, (_, index) => ({
    ...member, _id: (index + 1).toString(16).padStart(24, '0'),
    associationIdentity: { studentId: member.studentId, userId: String(index + 1) },
  }));
  t.mock.method(User, 'find', () => select([...members, { ...member, studentId: 'different' }]));
  const read = t.mock.method(axios, 'post', async (_url, { userIds }) => {
    if (userIds[0] === '101') throw new Error('Website unavailable');
    return { data: { code: 200, data: {
      byUser: Object.fromEntries(userIds.slice(1).map(id => [id, websiteAccounts])),
    } } };
  });
  const write = t.mock.method(User, 'bulkWrite', async operations => {
    assert.equal(operations.length, 99);
    assert.ok(operations.every(({ updateOne }) => updateOne.update.$set['ojInfo.nc'] === '042'
      && !('ojInfo.vjudge' in updateOne.update.$set)));
    return { matchedCount: 98 };
  });
  assert.deepEqual(await syncAllMemberOjAccounts(), { synced: 98, skipped: 1, failed: 2 });
  assert.deepEqual(read.mock.calls.map(call => call.arguments[1].userIds.length), [100, 1]);
  assert.equal(write.mock.callCount(), 1);
});
