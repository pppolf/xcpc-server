const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const axios = require('axios');
process.env.JWT_SECRET = 'isolated-tracker-test-secret';
const GlobalSetting = require('../src/models/global-setting.model').default;
const User = require('../src/models/user.model').default;
const statsRouter = require('../src/routes/stats.routes').default;
const configRouter = require('../src/routes/config.routes').default;
const { generateToken } = require('../src/utils/jwt');

const apiKey = 'server-only-tracker-api-key';
const websiteId = '9007199254740993';
const actor = {
  _id: '111111111111111111111111', studentId: '001', username: 'member', role: 'Member', status: 'Active',
  associationIdentity: { userId: websiteId, studentId: '001' },
};
const other = {
  _id: '222222222222222222222222', studentId: '002', username: 'other', role: 'Member', status: 'Active',
  associationIdentity: { userId: '456', studentId: '002' },
};

let server, base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/stats', statsRouter);
  app.use('/config', configRouter);
  server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await new Promise(resolve => server.close(resolve)); });

const request = async (path, role = actor.role, options = {}) => {
  const token = generateToken({ userId: actor._id, username: actor.username, role, authSource: 'association' });
  const response = await fetch(`${base}/${path}`, {
    ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` },
  });
  return { status: response.status, body: await response.json() };
};

const requestStats = (path, role) => request(`stats/${path}`, role);

const mockSettings = (t, value = apiKey) => t.mock.method(GlobalSetting, 'findOne', () => ({
  lean: async () => ({ value }),
}));

const mockUsers = (t, ...users) => t.mock.method(User, 'findById', id => ({
  select: () => ({ lean: async () => users.find(user => user._id === id) ?? null }),
}));

const dashboard = {
  totalSolved: 8, last7DaysSolved: 1, last30DaysSolved: 3, thisYearSolved: 8,
  scope7Days: {
    difficultyDistribution: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    timeLabels: ['11-15'], timeDifficultyValues: [[0, 0, 1, 0, 0, 0, 0, 0, 0, 0]],
  },
  dailyHeatmap: [['2026-11-15', 1]], maxDifficultyHeatmap: [['2026-11-15', 1300]],
};

test('chart uses the verified website ID and server key while returning the management chart format', async t => {
  mockSettings(t);
  mockUsers(t, actor);
  const request = t.mock.method(axios, 'get', async () => ({ data: { code: 200, data: dashboard } }));
  const { status, body } = await requestStats('charts?period=7d&websiteUserId=123&apiKey=ignored');
  assert.equal(status, 200);
  assert.equal(body.data.linked, true);
  assert.equal(body.data.total, 8);
  assert.equal(body.data.last7Days, 1);
  assert.equal(body.data.calendarHeatmap['2026-11-15'].count, 1);
  assert.equal(body.data.calendarMaxDiff['2026-11-15'], 1300);
  assert.equal(body.data.profileUrl, `https://www.cwnupaa.com/profile/${websiteId}`);
  const [url, options] = request.mock.calls[0].arguments;
  assert.equal(url, `https://www.cwnupaa.com/api/external/tracker/${websiteId}/dashboard`);
  assert.equal(options.headers['X-API-Key'], apiKey);
  assert.equal(options.maxRedirects, 0);
  assert.ok(!JSON.stringify(body).includes(apiKey));
});

test('other-member reads require a current management role even if a token claims one', async t => {
  mockSettings(t);
  mockUsers(t, actor, other);
  const request = t.mock.method(axios, 'get', async () => ({ data: { code: 200, data: dashboard } }));
  const denied = await requestStats(`charts?period=7d&userId=${other._id}`, 'Captain');
  assert.equal(denied.status, 403);
  assert.equal(request.mock.callCount(), 0);
});

test('an empty member selector reads the signed-in member for charts and records', async t => {
  mockSettings(t);
  mockUsers(t, actor);
  const chart = t.mock.method(axios, 'get', async () => ({ data: { code: 200, data: dashboard } }));
  const records = t.mock.method(axios, 'post', async () => ({
    data: { code: 200, data: { total: 0, records: [] } },
  }));
  for (const route of ['charts?period=7d&userId=', 'records?userId=']) {
    const { status, body } = await requestStats(route);
    assert.equal(status, 200);
    assert.equal(body.data.profileUrl, `https://www.cwnupaa.com/profile/${websiteId}`);
  }
  assert.equal(chart.mock.callCount(), 1);
  assert.equal(records.mock.callCount(), 1);
});

test('malformed and repeated member IDs are rejected before reading the website', async t => {
  mockSettings(t);
  const lookup = mockUsers(t, actor);
  for (const selection of ['userId=invalid', 'userId=&userId=']) {
    const { status, body } = await requestStats(`charts?${selection}`);
    assert.equal(status, 400);
    assert.equal(body.message, '队员 ID 不正确');
  }
  assert.equal(lookup.mock.callCount(), 0);
});

test('a stale website binding never reads data from the upstream account', async t => {
  mockSettings(t);
  mockUsers(t, { ...actor, studentId: '999' });
  const request = t.mock.method(axios, 'get', async () => ({ data: { code: 200, data: dashboard } }));
  const { status, body } = await requestStats('charts?period=7d');
  assert.equal(status, 200);
  assert.equal(body.data.linked, false);
  assert.equal(body.data.profileUrl, null);
  assert.equal(request.mock.callCount(), 0);
});

test('record filters and pagination use the target member binding and website platform codes', async t => {
  mockSettings(t);
  mockUsers(t, { ...actor, role: 'Captain' }, other);
  const request = t.mock.method(axios, 'post', async () => ({
    data: { code: 200, data: { total: 11, current: 2, size: 10, records: [{
      practiceProblemId: 801, sourceId: 5, platform: 'CWNU', problemId: '1001', problemName: '样例题',
      problemDifficulty: '1300', problemTag: 'math, implementation', acTime: '2026-11-15T01:00:00+08:00',
      problemUrl: 'https://oj.cwnupaa.com/p/1001', difficulty: 1300,
    }] } },
  }));
  const query = new URLSearchParams({
    userId: other._id, page: '2', size: '10', sources: 'CWNUOJ,AtCoder', problemId: '1001',
    title: '样例题', tags: 'math', minDiff: '1200', maxDiff: '1400',
    startDate: '2026-11-01', endDate: '2026-11-16',
  });
  const { status, body } = await requestStats(`records?${query}`, 'Captain');
  assert.equal(status, 200);
  assert.equal(body.data.linked, true);
  assert.equal(body.data.total, 11);
  assert.equal(body.data.page, 2);
  assert.equal(body.data.size, 10);
  assert.equal(body.data.list[0].platform, 'CWNUOJ');
  assert.equal(body.data.list[0].title, '样例题');
  assert.equal(body.data.list[0].link, 'https://oj.cwnupaa.com/p/1001');
  assert.deepEqual(body.data.list[0].tags, ['math', 'implementation']);
  const [url, filters, options] = request.mock.calls[0].arguments;
  assert.equal(url, 'https://www.cwnupaa.com/api/external/tracker/456/submissions');
  assert.deepEqual(filters, {
    page: 2, size: 10, sources: ['CWNU', 'AtCoder'], problemId: '1001', keyword: '样例题',
    tags: 'math', minDiff: 1200, maxDiff: 1400, startTime: '2026-11-01', endTime: '2026-11-16',
  });
  assert.equal(options.headers['X-API-Key'], apiKey);
});

test('upstream failures return a gateway error without returning the API key', async t => {
  mockSettings(t);
  mockUsers(t, actor);
  t.mock.method(axios, 'get', async () => { throw new Error(`Sensitive request data: ${apiKey}`); });
  const { status, body } = await requestStats('charts?period=7d');
  assert.equal(status, 502);
  assert.equal(body.success, false);
  assert.ok(!JSON.stringify(body).includes(apiKey));
});

test('only managers can save the tracker key, and settings return a configuration flag', async t => {
  let configuredKey;
  const write = t.mock.method(GlobalSetting, 'findOneAndUpdate', async (filter, update) => {
    assert.deepEqual(filter, { key: 'CWNUPAA_CP_TRACKER_API_KEY' });
    configuredKey = update.$set.value;
  });
  t.mock.method(GlobalSetting, 'findOne', ({ key }) => ({ lean: async () => (
    key === 'CWNUPAA_CP_TRACKER_API_KEY' ? { value: configuredKey } : null
  ) }));
  const path = 'config/integration-keys';
  const options = {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ service: 'cp-tracker', apiKey }),
  };
  assert.equal((await request(path, 'Member', options)).status, 403);
  assert.equal(write.mock.callCount(), 0);
  const saved = await request(path, 'Captain', options);
  assert.equal(saved.status, 200);
  assert.equal(configuredKey, apiKey);
  const settings = await request(path, 'Captain');
  assert.equal(settings.status, 200);
  assert.equal(settings.body.data.cpTrackerConfigured, true);
  assert.ok(!JSON.stringify([saved.body, settings.body]).includes(apiKey));
});
