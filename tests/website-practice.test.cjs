const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const User = require('../src/models/user.model').default;
const WebsitePracticeTotal = require('../src/models/website-practice-total.model').default;
const GlobalSetting = require('../src/models/global-setting.model').default;
const { getWebsitePractice, syncWebsitePractice } = require('../src/services/website-practice.service');

const key = 'website-practice-fixture-key';
const configured = t => t.mock.method(GlobalSetting, 'findOne', () => ({ lean: async () => ({ value: key }) }));
const success = data => ({ status: 200, data: { code: 200, data } });
const member = id => ({ studentId: 's' + id, associationIdentity: { studentId: 's' + id, userId: id } });
const mockMembers = (t, members) => t.mock.method(User, 'find', () => ({
  select: () => ({ lean: async () => members }),
}));
const range = { startAt: '2001-01-01T00:00:00+08:00', endAt: '2001-01-03T00:00:00+08:00' };

test('all-time lookup reads only verified website IDs and available official snapshots', async t => {
  const syncedAt = new Date('2026-01-01T00:15:00Z');
  const query = t.mock.method(WebsitePracticeTotal, 'find', filter => {
    assert.deepEqual(filter, { _id: { $in: ['2','9007199254740993','3'] }, available: true });
    return { lean: async () => [
      { _id: '2', total: 0, platforms: [{ name: 'CWNUOJ', count: 0 }], syncedAt },
      { _id: '9007199254740993', total: 13, platforms: [{ name: 'CodeForces', count: 13 }], syncedAt },
    ] };
  });
  t.mock.method(User, 'find', () => assert.fail('Old member totals must never be read'));
  t.mock.method(axios, 'get', () => assert.fail('List queries must use the official snapshot'));
  const result = await getWebsitePractice(['2','2','9007199254740993','3','9223372036854775808','abc']);
  assert.equal(query.mock.callCount(), 1);
  assert.equal(result.get('2').total, 0);
  assert.equal(result.get('9007199254740993').syncedAt, syncedAt);
  assert.equal(result.has('3'), false);
});

test('intervals use first-AC counts for all matching users in groups of 100 with precise endpoints', async t => {
  configured(t);
  t.mock.method(WebsitePracticeTotal, 'find', () => assert.fail('Range totals must be queried directly'));
  const ids = Array.from({ length: 101 }, (_, index) => String(index + 1));
  const request = t.mock.method(axios, 'post', async (url, body, options) => {
    assert.equal(url, 'https://www.cwnupaa.com/api/external/tracker/practice-counts');
    assert.equal(options.headers['X-API-Key'], key);
    assert.equal(body.startAt, '2000-12-31T16:00:00.000Z');
    assert.equal(body.endAt, '2001-01-02T16:00:00.000Z');
    if (body.userIds[0] === '101') return success({ byUser: { '101': {} } });
    assert.deepEqual(body.userIds, ids.slice(0,100));
    return success({ byUser: { '1': { CWNU: 2, CodeForces: 1 }, '3': { AnotherOJ: 4 } } });
  });
  const result = await getWebsitePractice([...ids,'1'],range);
  assert.deepEqual(result.get('1'), { total: 3, platforms: { CWNUOJ: 2, CodeForces: 1 } });
  assert.equal(result.has('2'),false);
  assert.equal(result.get('3').total,4);
  assert.equal(result.get('101').total,0);
  assert.equal(request.mock.callCount(),2);
});

test('invalid time filters and unavailable or malformed interval responses cannot produce plausible zeros', async t => {
  configured(t);
  let current = success({ byUser: { '1': { CWNU: -3 } } });
  const request = t.mock.method(axios, 'post', async () => current);
  await assert.rejects(getWebsitePractice(['1'],{ ...range, startAt: range.endAt }), /结束时间/);
  assert.equal(request.mock.callCount(),0);
  await assert.rejects(getWebsitePractice(['1'],range), /不完整/);
  current = { status: 503, data: null };
  await assert.rejects(getWebsitePractice(['1'],range), /暂时无法读取/);
});

test('refresh saves lifetime dashboard totals and reconciles only confirmed nonexistent accounts', async t => {
  configured(t);
  mockMembers(t, [member('1'),member('2'),member('3'),member('4'),member('5'),member('1'),
    { ...member('6'), studentId: 'outdated' }]);
  const writes = new Map();
  t.mock.method(WebsitePracticeTotal, 'updateOne', async (filter, update, options) => {
    assert.equal(options.upsert,true);
    assert.equal(filter.syncedAt.$lt,update.$set.syncedAt);
    writes.set(filter._id,update.$set);
  });
  t.mock.method(axios, 'get', async (url, options) => {
    assert.equal(options.headers['X-API-Key'],key);
    const id = url.split('/').at(-2);
    if (id === '1') return success({ totalSolved: 90, platformStats: [
      { name: 'CWNU', count: 80 },{ name: 'NowCoder', count: 10 },
    ], dailyHeatmap: [['2026-01-01',1]], last7DaysSolved: 1 });
    if (id === '2') return { status: 404, data: { code: 404, msg: '官网用户不存在' } };
    if (id === '3') return { status: 404, data: '<html>route not found</html>' };
    if (id === '4') return success({ totalSolved: 5, platformStats: [{ name: 'CWNU', count: 4 }] });
    if (id === '5') return success({ totalSolved: 0, platformStats: [{ name: 'CWNU', count: 0 }] });
    assert.fail('A mismatched local binding cannot request another account');
  });
  assert.deepEqual(await syncWebsitePractice(), { total: 5, synced: 2, unavailable: 1, failed: 2 });
  assert.equal(writes.get('1').total,90);
  assert.deepEqual(writes.get('1').platforms,[{ name: 'CWNUOJ', count: 80 },{ name: 'NowCoder', count: 10 }]);
  assert.equal(writes.get('2').available,false);
  assert.equal(writes.has('3'),false);
  assert.equal(writes.has('4'),false);
  assert.equal(writes.get('5').total,0);
  writes.clear();
  await syncWebsitePractice({ dryRun: true });
  assert.equal(writes.size,0);
});
