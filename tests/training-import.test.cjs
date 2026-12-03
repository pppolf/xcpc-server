const { test } = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const Training = require('../src/models/training.model').default;
const User = require('../src/models/user.model').default;
const GlobalSetting = require('../src/models/global-setting.model').default;
const { downloadTrainingTemplate, previewTrainingImport, importTrainingData } =
  require('../src/controllers/training-import.controller');

async function workbookWith(rows) {
  const workbook = new ExcelJS.Workbook();
  let template;
  await downloadTrainingTemplate({}, { attachment() { return this; }, send(bytes) { template = bytes; } });
  await workbook.xlsx.load(template);
  workbook.worksheets[0].addRows(rows);
  return workbook.xlsx.writeBuffer();
}

async function runImport(handler, rows) {
  const file = { buffer: await workbookWith(rows) };
  const res = { status(code) { this.code = code; return this; }, json(data) { this.body = data; } };
  await handler({ params: { id: 'training' }, file }, res);
  return res;
}

function setup(t) {
  const members = [
    { _id: 'a', studentId: '0001', realName: '同名', trainingTeam: 'First' },
    { _id: 'b', studentId: '0002', realName: '同名', trainingTeam: 'Second' },
    { _id: 'c', studentId: '0003', realName: '队员丙', trainingTeam: 'Second' },
  ];
  const training = {
    platform: 'LOCAL', targetCountFirst: 2, targetCountSecond: 1, problemCount: 3,
    ranklist: [{ solved: 2 }], markModified() {}, save: t.mock.fn(async () => {}),
  };
  t.mock.method(Training, 'findById', async () => training);
  t.mock.method(User, 'find', () => ({ select: () => ({ lean: async () => members }) }));
  t.mock.method(GlobalSetting, 'findOne', () => ({ lean: async () => null }));
  return training;
}

test('score workbook preview leaves scores intact and confirmation matches IDs, names and zeros', async t => {
  const training = setup(t);
  const rows = [['同名', 2, '0002'], ['队员丙', 0]];
  const preview = await runImport(previewTrainingImport, rows);
  assert.deepEqual(preview.body.data, { matched: 2, omitted: 1 });
  assert.deepEqual(training.ranklist, [{ solved: 2 }]);
  assert.equal(training.save.mock.callCount(), 0);
  const result = await runImport(importTrainingData, rows);
  assert.equal(result.body.success, true, result.body.message);
  assert.deepEqual(training.ranklist.map(row => [row.vjudgeHandle, row.solved, row.isPassed]), [
    ['0001', 0, false], ['0002', 2, true], ['0003', 0, false],
  ]);
  assert.equal(training.save.mock.callCount(), 1);
});

test('invalid or ambiguous rows cannot replace a previous score list', async t => {
  const training = setup(t);
  for (const [rows, expected] of [
    [[], /没有数据/],
    [[['同名', 2]], /第 3 行.*同名/],
    [[['队员丙', 1], ['同名', 4, '0002']], /第 4 行.*整数/],
    [[['同名', 1, '0003']], /第 3 行.*核对/],
    [[['队员丙', 1], ['队员丙', 2, '0003']], /第 4 行.*多次/],
  ]) {
    const result = await runImport(importTrainingData, rows);
    assert.equal(result.code, 400);
    assert.match(result.body.message, expected);
  }
  training.platform = 'VJUDGE';
  assert.equal((await runImport(importTrainingData, [['队员丙', 1]])).code, 400);
  assert.deepEqual(training.ranklist, [{ solved: 2 }]);
  assert.equal(training.save.mock.callCount(), 0);
});
