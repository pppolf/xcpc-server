const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseMemberGrade } = require('../src/utils/member-grade');
const User = require('../src/models/user.model').default;
const { createUser, updateUser, batchCreateUsers, findAllUsers, findActiveUsersForExport } = require('../src/services/user.service');
const { updateUser: updateRoute, batchImportUsers: batchRoute } = require('../src/controllers/user.controller');
const { ObjectId } = require('mongoose').Types;

test('four-digit integer grades and legacy inputs normalize without extracting ambiguous years', () => {
  for (const [input, year] of [[1000,1000], [9999,9999], [' 2026级 ',2026], ['2025',2025]]) {
    assert.equal(parseMemberGrade(input), year);
    assert.equal(User.schema.path('grade').cast(input), year);
  }
  for (const input of [0, 999, 10000, 2026.5, Infinity, null, true, {}, [], '', '0999', '2026届',
    '2026级2027班', '2.026e3', '0x7EA', '2026年9月', '入学2026', '2026/2027']) {
    assert.equal(parseMemberGrade(input), null);
    assert.ok(new User({ grade: input }).validateSync(['grade']).errors.grade);
  }
});

test('retired member with a stored suffixed grade saves unrelated changes without rewriting that grade', async t => {
  const doc = User.hydrate({
    _id: new ObjectId(), status: 'Retired', grade: '2023级', username: 'fixture', studentId: '0001',
    realName: '测试队员', gender: '女', college: '测试学院', professional: '测试专业',
    password: 'fixture', phone: 'fixture', idCard: 'fixture', email: 'fixture@example.com', tsize: 'L',
  });
  assert.equal(doc.grade, 2023);
  assert.deepEqual(doc.modifiedPaths(), []);
  assert.equal(doc.validateSync(['grade']), undefined);
  const write = t.mock.method(User.collection, 'updateOne', async () => ({ matchedCount: 1, modifiedCount: 1 }));
  doc.avatar = 'updated.png';
  await doc.save();
  const delta = write.mock.calls[0].arguments[1];
  assert.equal(delta.$set.avatar, 'updated.png');
  assert.equal(Object.hasOwn(delta.$set, 'grade'), false);
});

test('single create, change and legacy upsert send integer values to MongoDB', async t => {
  const create = t.mock.method(User, 'create', async data => data);
  const update = t.mock.method(User, 'findByIdAndUpdate', (_id, data) => ({ select: async () => data }));
  const bulk = t.mock.method(User, 'bulkWrite', async ops => ops);
  const existing = t.mock.method(User, 'find', () => ({ select: () => ({ lean: async () => [{ studentId: '09' }] }) }));
  assert.equal((await createUser({ grade: '2025级' })).grade, 2025);
  assert.equal((await updateUser('1', { grade: ' 2026 ' })).grade, 2026);
  const ops = await batchCreateUsers([{ studentId: '08', grade: '2026级' }, { studentId: '09', realName: '测试队员' }]);
  assert.equal(ops[0].updateOne.update.$set.grade, 2026);
  assert.equal(ops[1].updateOne.upsert, false);
  assert.equal(Object.hasOwn(ops[1].updateOne.update.$set, 'grade'), false);
  await assert.rejects(batchCreateUsers([{ studentId: '10' }]), /新增队员必须/);
  await assert.rejects(batchCreateUsers([{ grade: 2025 }, { grade: '2025或2026' }]), /四位年份/);
  await assert.rejects(createUser({ grade: true }), /四位年份/);
  for (const handler of [updateRoute, batchRoute]) {
    let status, message;
    const res = { status(n) { status = n; return this; }, json(body) { message = body.message; } };
    const invalid = { grade: '2025—2026' };
    await handler({ params: { id: '1' }, body: handler === batchRoute ? [invalid] : invalid }, res);
    assert.equal(status, 400); assert.match(message, /四位年份/);
  }
  assert.equal(create.mock.callCount(), 1); assert.equal(update.mock.callCount(), 1);
  assert.equal(bulk.mock.callCount(), 1); assert.equal(existing.mock.callCount(), 2);
});

test('list filters accept partial and suffixed terms and return years consistently across stored BSON types', async t => {
  const profiles = ['2025级', 2026, ' 2026级 '].map((grade, i) => ({
    _id: new ObjectId(), studentId: '00'+i, grade, trainingTeam: 'Second', role: 'Member', status: 'Active',
  }));
  const find = t.mock.method(User, 'find', filter => {
    let result = profiles;
    if (filter.$expr) {
      const expr = filter.$expr.$regexMatch;
      assert.deepEqual(expr.input.$convert, { input: '$grade', to: 'string', onError: '', onNull: '' });
      result = result.filter(row => new RegExp(expr.regex).test(String(row.grade)));
    }
    if (filter._id) result = result.filter(row => filter._id.$in.includes(row._id));
    return { select() { return this; }, lean: async () => result };
  });
  for (const input of ['26', '2026级', 2026]) {
    const data = await findAllUsers({ grade: input });
    assert.deepEqual(data.list.map(row => row.grade), [2026,2026]);
  }
  assert.equal((await findAllUsers({ grade: '202' })).total, 3);
  const roundtrip = await findActiveUsersForExport();
  assert.deepEqual(roundtrip.map(row => row.grade), [2025,2026,2026]);
  const called = find.mock.callCount();
  await assert.rejects(findAllUsers({ grade: '2025或2026' }), /年级筛选/);
  assert.equal(find.mock.callCount(), called);
});
