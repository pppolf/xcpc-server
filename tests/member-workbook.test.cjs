const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const express = require('express');
const ExcelJS = require('exceljs');
process.env.JWT_SECRET = 'isolated-member-import-test-secret';
const User = require('../src/models/user.model').default;
const userRoutes = require('../src/routes/user.routes').default;
const { generateToken } = require('../src/utils/jwt');
const { memberColumns } = require('../src/services/member-workbook.service');

const manager = generateToken({ userId: '111111111111111111111111', username: 'captain', role: 'Captain', authSource: 'association' });
let server;
let base;
before(async () => {
  const app = express();
  app.use('/users', userRoutes);
  server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  base = `http://127.0.0.1:${server.address().port}/users/batch`;
});
after(async () => new Promise(resolve => server.close(resolve)));

async function download() {
  const res = await fetch(base + '/template', { headers: { Authorization: 'Bearer ' + manager } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type'), /spreadsheetml/);
  assert.match(res.headers.get('Content-Disposition'), /attachment/);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await res.arrayBuffer());
  return workbook;
}

async function upload(path, workbook) {
  const form = new FormData();
  form.append('file', new Blob([await workbook.xlsx.writeBuffer()]), 'members.xlsx');
  const res = await fetch(base + path, { method: 'POST', headers: { Authorization: 'Bearer ' + manager }, body: form });
  return [res.status, await res.json()];
}

const newProfile = ['测试队员', '女', '测试学院', '测试专业', '2026级', '00042',
  '13000000000', '123456789012345678', 'demo@example.com', '2026', ''];
const mockUsers = (t, users) => t.mock.method(User, 'find', () => ({ select: () => ({ lean: async () => users }) }));

test('download, fill, preview and confirm preserve text identifiers and update only supplied profile fields', async t => {
  const workbook = await download();
  const sheet = workbook.getWorksheet('队员资料');
  assert.equal(sheet.rowCount, 2);
  memberColumns.forEach((column, i) => {
    assert.equal(sheet.getCell(1, i + 1).text, column.header);
    assert.equal(sheet.getCell(2, i + 1).text, column.instruction);
  });
  assert.equal(sheet.getColumn(5).numFmt, '0');
  assert.equal(sheet.getColumn(6).numFmt, '@');
  assert.equal(sheet.getColumn(8).numFmt, '@');
  // A blank worksheet row must not change the row numbers shown to the operator.
  sheet.getRow(4).values = newProfile;
  sheet.getCell('J4').value = '2026年9月';
  sheet.getCell('I4').value = {
    text: { richText: [{ font: { underline: true }, text: 'demo' }, { text: '@example.com' }] },
    hyperlink: 'mailto:destination@example.com',
  };
  sheet.getRow(5).values = ['原队员', '', '', '', '', '00043', '', '', 'update@example.com'];
  sheet.getCell('I5').value = { text: 'update@example.com', hyperlink: 'mailto:destination@example.com' };
  const existing = { _id: '111111111111111111111112', username: 'old-name', studentId: '00043', role: 'Captain' };
  mockUsers(t, [existing]);
  const write = t.mock.method(User, 'bulkWrite', async operations => {
    const inserted = operations[0].insertOne.document;
    assert.equal(inserted.studentId, '00042');
    assert.equal(inserted.grade, 2026);
    assert.equal(inserted.idCard, newProfile[7]);
    assert.equal(inserted.email, newProfile[8]);
    assert.equal(inserted.username, '00042');
    assert.equal(inserted.tsize, 'L');
    assert.match(inserted.password, /^\$2[aby]\$/);
    assert.deepEqual(operations[1].updateOne.update, { $set: { realName: '原队员', email: 'update@example.com' } });
    return { insertedCount: 1, matchedCount: 1 };
  });
  const [status, preview] = await upload('/preview', workbook);
  assert.equal(status, 200);
  assert.equal(write.mock.callCount(), 0);
  assert.deepEqual(preview.data.rows.map(row => row.grade), [2026, null]);
  assert.deepEqual(preview.data.rows.map(row => [row.rowNumber, row.status, row.studentId]),
    [[4, 'new', '00042'], [5, 'update', '00043']]);
  const [importStatus, result] = await upload('/import', workbook);
  assert.equal(importStatus, 200, result.message);
  assert.deepEqual(result.data, { insertedCount: 1, updatedCount: 1 });
});

test('reports duplicate or incomplete rows and does not write a batch containing errors', async t => {
  const workbook = await download();
  const sheet = workbook.worksheets[0];
  sheet.addRow(newProfile);
  sheet.addRow(newProfile);
  sheet.addRow(['资料不全']);
  sheet.addRow(newProfile.map((value, index) => index === 5 ? '00044' : index === 9 ? '2026年13月' : value));
  sheet.addRow(newProfile.map((value, index) => index === 5 ? '00045' : index === 9 ? '2025年09月' : value));
  mockUsers(t, []);
  const write = t.mock.method(User, 'bulkWrite', async () => assert.fail('Unexpected write'));
  const [, preview] = await upload('/preview', workbook);
  assert.deepEqual(preview.data.rows.map(row => row.status), ['error', 'error', 'error', 'error', 'error']);
  assert.match(preview.data.rows[0].message, /重复/);
  assert.match(preview.data.rows[2].message, /填写学号/);
  assert.match(preview.data.rows[3].message, /入学年份请填写/);
  assert.match(preview.data.rows[4].message, /与入学年份一致/);
  assert.equal((await upload('/import', workbook))[0], 400);
  assert.equal(write.mock.callCount(), 0);
});

test('rejects empty templates, lost text formatting, renamed headers and formulas before any database access', async t => {
  const workbook = await download();
  const sheet = workbook.worksheets[0];
  const find = t.mock.method(User, 'find', () => assert.fail('Unexpected database lookup'));
  assert.equal((await upload('/preview', workbook))[0], 400);
  sheet.addRow(newProfile);
  sheet.getCell('F3').value = 42;
  assert.match((await upload('/preview', workbook))[1].message, /F3.*按文本/);
  sheet.getCell('F3').value = '00042';
  sheet.getCell('E3').value = { formula: '2025+1', result: 2026 };
  assert.match((await upload('/preview', workbook))[1].message, /E3/);
  sheet.getCell('F1').value = '错误列';
  assert.match((await upload('/preview', workbook))[1].message, /表头应为/);
  assert.equal(find.mock.callCount(), 0);
});

test('requires a manager for both template download and workbook submission', async () => {
  const token = generateToken({ userId: '111111111111111111111112', username: 'member', role: 'Member', authSource: 'association' });
  for (const path of ['/template', '/preview', '/import']) {
    const method = path === '/template' ? 'GET' : 'POST';
    assert.equal((await fetch(base + path, { method })).status, 401);
    assert.equal((await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + token } })).status, 403);
  }
});

test('numeric grades and earlier template instructions work, while ambiguous year strings cannot be imported', async t => {
  const workbook = await download();
  const sheet = workbook.worksheets[0];
  sheet.getCell('E2').value = '新增必填。例如 2026级。更新时可留空。';
  sheet.getCell('J2').value = '选填。填写 4 位年份，与年级一致，用于核对年级。';
  for (const [i, value] of [2026, ' 2026级 ', '2026/2027', '入学2026', 2026.5].entries()) {
    const row = [...newProfile]; row[4] = value; row[5] = '00' + i; row[9] = '';
    sheet.addRow(row);
  }
  mockUsers(t, []);
  const [status, preview] = await upload('/preview', workbook);
  assert.equal(status, 200);
  assert.deepEqual(preview.data.rows.map(row => [row.status, row.grade]), [
    ['new', 2026], ['new', 2026], ['error', null], ['error', null], ['error', null],
  ]);
  assert.match(preview.data.rows[2].message, /年级/);
  assert.equal((await upload('/import', workbook))[0], 400);
});
