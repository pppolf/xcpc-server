import { Request, Response } from 'express';
import { memberColumns, memberSheetName, prepareMemberWorkbook, saveMemberWorkbook } from '../services/member-workbook.service';
import { ImportWorkbookError, sendImportTemplate } from '../utils/import-workbook';
import { fail, success } from '../utils/response';

export const downloadMemberTemplate = async (_req: Request, res: Response) => {
  await sendImportTemplate(res, memberSheetName, memberColumns, '队员导入模板.xlsx');
};

function handleMemberWorkbook(action: 'preview' | 'import') {
  return async (req: Request, res: Response) => {
    try {
      const rows = await prepareMemberWorkbook(req.file!.buffer);
      if (action === 'preview') return success(res, { rows: rows.map(row => row.preview) });
      return success(res, await saveMemberWorkbook(rows), '队员导入完成');
    } catch (error) {
      if (error instanceof ImportWorkbookError) return fail(res, error.message, 400, 400);
      if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
        return fail(res, '学号或账号已存在，请重新预览并核对导入结果', 409, 409);
      }
      return fail(res, '队员资料处理失败，请重新预览并核对导入结果', 500, 500);
    }
  };
}

export const previewMemberImport = handleMemberWorkbook('preview');
export const confirmMemberImport = handleMemberWorkbook('import');
