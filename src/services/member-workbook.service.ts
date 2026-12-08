import bcrypt from 'bcryptjs';
import { gradeMessage, parseMemberGrade } from '../utils/member-grade';
import User from '../models/user.model';
import { isSystemAccount } from './auth.service';
import { ImportWorkbookError, readImportWorkbook } from '../utils/import-workbook';

export const memberSheetName = '队员资料';
const shirtSizes = ['S', 'M', 'L', 'XL', 'XXL', 'XXXL', 'XXXXL'];
export const memberColumns = [
  { key: 'realName', header: '姓名', instruction: '必填。填写队员真实姓名。', width: 22 },
  { key: 'gender', header: '性别', instruction: '新增必填。填写男或女。更新时留空保留原值。', width: 23 },
  { key: 'college', header: '学院', instruction: '新增必填。填写学院全称。更新时可留空。', width: 26 },
  { key: 'professional', header: '专业', instruction: '新增必填。填写专业名称。更新时可留空。', width: 26 },
  { key: 'grade', header: '年级', instruction: '新增必填。填写四位整数，如 2026。更新时留空保留原值。',
    previousInstruction: '新增必填。例如 2026级。更新时可留空。', width: 23, numberFormat: '0' },
  { key: 'studentId', header: '学号', instruction: '必填。按文本填写完整学号，保留前导零。相同学号更新已有队员。', width: 28, textOnly: true },
  { key: 'phone', header: '手机号', instruction: '新增必填。按文本填写联系号码。更新时可留空。', width: 25 },
  { key: 'idCard', header: '身份证号', instruction: '新增必填。按文本填写完整号码，末位 X 可大写。更新时可留空。', width: 30, textOnly: true },
  { key: 'email', header: '邮箱', instruction: '新增必填。填写完整邮箱地址。更新时可留空。', width: 29 },
  { key: 'entryYear', header: '入学年份', instruction: '选填。可填四位年份或年月，如 2026 或 2026年9月，须与年级一致。',
    previousInstruction: '选填。填写 4 位年份，与年级一致，用于核对年级。', width: 24 },
  { key: 'tsize', header: 'T恤尺寸', instruction: '选填。填写 S、M、L、XL、XXL、XXXL 或 XXXXL。新增留空默认 L，更新留空保留原值。', width: 34 },
] as const;

type MemberInput = Record<typeof memberColumns[number]['key'], string>;
type MemberRow = { rowNumber: number; fields: MemberInput };
type PreviewStatus = 'new' | 'update' | 'error';

function validateRow({ fields }: MemberRow, isNew: boolean, grade: number | null) {
  const errors: string[] = [];
  for (const { key, header } of memberColumns) {
    const value = fields[key];
    const required = key === 'studentId' || key === 'realName' || (isNew && key !== 'entryYear' && key !== 'tsize');
    if (required && !value) errors.push(`请填写${header}`);
    if (value.length > 254 || /[\x00-\x1f\x7f]/.test(value)) errors.push(`${header}包含换行或超出长度限制`);
  }
  if (fields.studentId && /\s/.test(fields.studentId)) errors.push('学号中不能包含空格');
  if (fields.gender && !['男', '女'].includes(fields.gender)) errors.push('性别应填写男或女');
  if (fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) errors.push('邮箱格式有误');
  if (fields.tsize && !shirtSizes.includes(fields.tsize)) errors.push('T恤尺寸不在可选范围内');
  if (fields.grade && grade === null) errors.push(gradeMessage);
  if (fields.entryYear) {
    const year = /^([1-9][0-9]{3})(?:年(?:0?[1-9]|1[0-2])月)?$/.exec(fields.entryYear)?.[1];
    if (!year) errors.push('入学年份请填写 4 位年份或年月（如 2026年9月）');
    else if (grade !== Number(year)) errors.push('请同时填写与入学年份一致的年级');
  }
  return errors;
}

export async function prepareMemberWorkbook(buffer: Buffer) {
  const rawRows = await readImportWorkbook(buffer, memberSheetName, memberColumns);
  const rows = rawRows.map(({ rowNumber, cells }) => {
    const fields = Object.fromEntries(memberColumns.map((column, i) => [column.key, cells[i]])) as MemberInput;
    fields.tsize = fields.tsize.toUpperCase();
    return { rowNumber, fields };
  });
  const counts = new Map<string, number>();
  for (const { fields } of rows) counts.set(fields.studentId, (counts.get(fields.studentId) ?? 0) + 1);
  const ids = [...counts.keys()].filter(Boolean);
  const existingUsers = await User.find({ $or: [{ studentId: { $in: ids } }, { username: { $in: ids } }] })
    .select('_id studentId username role').lean();
  const byStudentId = new Map(existingUsers.map(user => [user.studentId, user]));
  const usernames = new Set(existingUsers.map(user => user.username));
  return rows.map(row => {
    const { studentId, realName, tsize } = row.fields;
    const grade = parseMemberGrade(row.fields.grade);
    const existing = byStudentId.get(studentId);
    const errors = validateRow(row, !existing, grade);
    if (studentId && counts.get(studentId)! > 1) errors.push('该学号在表中重复');
    if (existing?.role === 'Teacher' || isSystemAccount(existing?.username ?? studentId)) {
      errors.push('系统账号或教师账号不能通过此模板更新');
    } else if (!existing && usernames.has(studentId)) {
      errors.push('该学号与其他队员的登录账号冲突');
    }
    const status: PreviewStatus = errors.length ? 'error' : existing ? 'update' : 'new';
    return {
      fields: { ...row.fields, grade },
      existing,
      preview: { rowNumber: row.rowNumber, studentId, realName, grade, tsize, status, message: errors.join('；') },
    };
  });
}

export async function saveMemberWorkbook(rows: Awaited<ReturnType<typeof prepareMemberWorkbook>>) {
  const error = rows.find(row => row.preview.status === 'error');
  if (error) throw new ImportWorkbookError(`第 ${error.preview.rowNumber} 行：${error.preview.message}`);
  const defaultPassword = rows.some(row => !row.existing) ? await bcrypt.hash('123456', 10) : undefined;
  const operations = rows.map(({ fields, existing }) => {
    const { entryYear, studentId, grade, ...rest } = fields;
    const profile = grade === null ? rest : { ...rest, grade };
    if (existing) {
      const changed = Object.fromEntries(Object.entries(profile).filter(([, value]) => value !== ''));
      return { updateOne: {
        filter: { _id: existing._id, studentId, username: existing.username, role: { $ne: 'Teacher' } },
        update: { $set: changed },
      } };
    }
    return { insertOne: {
      document: { ...profile, studentId, username: studentId, password: defaultPassword, tsize: profile.tsize || 'L' },
    } };
  });
  const result = await User.bulkWrite(operations);
  if (result.matchedCount + result.insertedCount !== rows.length) {
    throw new ImportWorkbookError('导入期间队员资料已变化，请重新预览，核对后再次导入');
  }
  return { insertedCount: result.insertedCount, updatedCount: result.matchedCount };
}
