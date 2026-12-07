const { test } = require('node:test');
const assert = require('node:assert/strict');
const User = require('../src/models/user.model').default;
const practice = require('../src/services/website-practice.service');
const { findAllUsers, findActiveUsersForExport } = require('../src/services/user.service');
const { getUsers, getActiveUsersForExport } = require('../src/controllers/user.controller');
const { practiceDateRange } = require('../src/utils/member-practice-query');

const member = (id, role, linked = true) => ({
  _id: id, studentId: id, role, status: 'Active', problemNumber: 99999,
  associationIdentity: linked ? { studentId: id, userId: id } : undefined,
});
const users = [member('1', 'Captain'), member('2', 'Member'), member('3', 'Member'),
  member('4', 'Member', false), member('5', 'Member')];
const date = { startDate: '2026-12-01', endDate: '2026-12-07' };
const range = { startAt: '2026-11-30T16:00:00.000Z', endAt: '2026-12-07T16:00:00.000Z' };
function stub(t) {
  t.mock.method(User, 'find', filter => {
    const rows = users.filter(row => !filter._id || filter._id.$in.includes(row._id));
    const query = { select: () => query, sort: () => query, lean: async () => rows };
    return query;
  });
  return t.mock.method(practice, 'getWebsitePractice', async () => new Map([
    ['1', { total: 1, platforms: { CWNUOJ: 1 } }],
    ['2', { total: 23, platforms: { AtCoder: 23 } }], ['3', { total: 0, platforms: {} }],
  ]));
}

test('inclusive Beijing date range handles leap days, month ends, and single days', () => {
  assert.deepEqual(practiceDateRange(date), range);
  assert.deepEqual(practiceDateRange({ startDate: '2024-02-29', endDate: '2024-02-29' }),
    { startAt: '2024-02-28T16:00:00.000Z', endAt: '2024-02-29T16:00:00.000Z' });
  assert.equal(practiceDateRange({}), undefined);
});

test('invalid date/ordering queries return HTTP 400 before a database or upstream call', async t => {
  const db = t.mock.method(User, 'find', () => assert.fail('unexpected database query'));
  for (const [handler, query] of [
    [getUsers, { startDate: '2026-12-01' }], [getUsers, { ...date, startDate: ['2026-12-01'] }],
    [getUsers, { ...date, endDate: '2026-02-30' }], [getUsers, { practiceSort: 'invalid' }],
    [getActiveUsersForExport, { ...date, startDate: '2027-01-01' }],
  ]) {
    let status;
    const res = { status: n => { status = n; return res; }, json: body => assert.equal(body.code, 400) };
    await handler({ query }, res);
    assert.equal(status, 400);
  }
  assert.equal(db.mock.callCount(), 0);
});

test('list ranks all matching members by official counts before pagination, including zero', async t => {
  const read = stub(t);
  const result = await findAllUsers({ ...date, practiceSort: 'desc', pageSize: '2' });
  assert.equal(result.total, 5);
  assert.deepEqual(result.list.map(u => [u._id, u.problemNumber, u.websitePracticeCount]), [['2', 23, 23], ['1', 1, 1]]);
  assert.deepEqual(read.mock.calls[0].arguments, [['1','2','3','5'], range]);
  const ascending = await findAllUsers({ practiceSort: 'asc' });
  assert.deepEqual(ascending.list.map(u => [u._id, u.websitePracticeStatus, u.websitePracticeCount]),
    [['3','ready',0], ['1','ready',1], ['2','ready',23], ['4','unbound',null], ['5','unavailable',null]]);
  const defaultOrder = await findAllUsers({});
  assert.equal(defaultOrder.list[0]._id, '1');
});

test('exports read the same official range and leave an unbound account blank', async t => {
  const read = stub(t);
  const rows = await findActiveUsersForExport(date);
  assert.deepEqual(read.mock.calls[0].arguments[1], range);
  assert.deepEqual(rows[1].websitePracticePlatforms, { AtCoder: 23 });
  assert.equal(rows[3].problemNumber, null);
});
