import { Request, Response } from 'express';
import Training from '../models/training.model';
import User from '../models/user.model';
import { readImportWorkbook, sendImportTemplate, ImportWorkbookError } from '../utils/import-workbook';
import { fail, success } from '../utils/response';
import { presentTraining } from '../utils/training-presenter';
import { getTrainingTargetCount } from '../utils/training-target';

const sheetName = '训练成绩';
const columns = [
  { header: '姓名', instruction: '必填。填写队员的真实姓名，同名队员须填写学号。', width: 32 },
  { header: '过题数', instruction: '必填。填写 0 至本场总题数之间的整数。', width: 31 },
  { header: '学号', instruction: '同名时必填，建议每人填写。按文本输入并保留开头的 0。', width: 35, textOnly: true },
];

export const downloadTrainingTemplate = (_req: Request, res: Response) =>
  sendImportTemplate(res, sheetName, columns, '训练成绩导入模板.xlsx');

// Keep older API clients working while the management page uploads workbooks.
function readLegacyContent(content: unknown) {
  if (typeof content !== 'string' || !content.trim()) {
    throw new ImportWorkbookError('请上传已填写的训练成绩模板');
  }
  return content.split(/\r?\n/).flatMap((line, index) =>
    line.trim() ? [{ rowNumber: index + 1, cells: line.trim().split(/\s+/) }] : []);
}

function trainingImport(previewOnly: boolean) {
  return async (req: Request, res: Response) => {
    try {
      const rows = req.file
        ? await readImportWorkbook(req.file.buffer, sheetName, columns)
        : readLegacyContent(req.body?.content);
      const training = await Training.findById(req.params.id);
      if (!training) return fail(res, '训练不存在', 404, 404);
      if (training.platform !== 'LOCAL') return fail(res, '仅本地训练支持手动导入成绩', 400, 400);
      const members = await User.find({ role: { $ne: 'Teacher' }, status: 'Active' })
        .select('realName studentId trainingTeam').lean();
      const byId = new Map(members.map(member => [member.studentId, member]));
      const byName = new Map<string, typeof members>();
      for (const member of members) {
        const homonyms = byName.get(member.realName);
        if (homonyms) homonyms.push(member);
        else byName.set(member.realName, [member]);
      }

      const scores = new Map<string, number>();
      for (const { rowNumber, cells: [name, count, studentId] } of rows) {
        const invalid = (reason: string) => new ImportWorkbookError(`第 ${rowNumber} 行：${reason}`);
        if (!name) throw invalid('请填写姓名');
        if (!/^\d+$/.test(count) || Number(count) > training.problemCount) {
          throw invalid(`过题数须为 0 至 ${training.problemCount} 的整数`);
        }
        const matches = byName.get(name) || [];
        if (!studentId && matches.length > 1) throw invalid('有多名同名队员，请补填学号');
        const member = studentId ? byId.get(studentId) : matches[0];
        if (!member || member.realName !== name) throw invalid('无法匹配在役队员，请核对姓名和学号');
        if (scores.has(member.studentId)) throw invalid('同一队员在表格中出现多次');
        scores.set(member.studentId, Number(count));
      }

      if (previewOnly) {
        return success(res, { matched: scores.size, omitted: members.length - scores.size });
      }

      training.ranklist = members.map(user => {
        const solved = scores.get(user.studentId) ?? 0;
        const targetCount = getTrainingTargetCount(training, user);
        return {
          userId: user._id, realName: user.realName, trainingTeam: user.trainingTeam,
          targetCount, vjudgeHandle: user.studentId, solved, penalty: 0,
          isAK: solved >= training.problemCount, isPassed: solved >= targetCount, problemStatus: {},
        };
      });
      training.markModified('ranklist');
      await training.save();
      return success(res, await presentTraining(training));
    } catch (error) {
      if (error instanceof ImportWorkbookError) return fail(res, error.message, 400, 400);
      if (error instanceof Error && error.name === 'VersionError') {
        return fail(res, '训练已更新，请刷新后重新导入', 409, 409);
      }
      return fail(res, '读取或保存训练成绩失败，请稍后重试', 500, 500);
    }
  };
}

export const previewTrainingImport = trainingImport(true);
export const importTrainingData = trainingImport(false);
