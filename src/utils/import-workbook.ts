import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import multer from 'multer';
import { RequestHandler, Response } from 'express';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fail } from './response';

export interface ImportColumn {
  header: string;
  instruction: string;
  width: number;
  textOnly?: boolean;
  numberFormat?: string;
  previousInstruction?: string;
}

export class ImportWorkbookError extends Error {}

const maxFileBytes = 5 * 1024 * 1024;
const maxExpandedBytes = 16 * 1024 * 1024;
const maxRows = 1000;
const receiveFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxFileBytes, files: 1, fields: 0 },
}).single('file');

export const uploadImportWorkbook: RequestHandler = (req, res, next) => {
  receiveFile(req, res, error => {
    if (error?.code === 'LIMIT_FILE_SIZE') return fail(res, '文件不能超过 5 MB', 400, 400);
    if (error || !req.file || !/\.xlsx$/i.test(req.file.originalname)) {
      return fail(res, '请上传一份填写好的 .xlsx 模板文件', 400, 400);
    }
    next();
  });
};

export async function createImportWorkbook(sheetName: string, columns: readonly ImportColumn[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 2 }] });
  sheet.columns = columns.map(column => ({ width: column.width, style: { numFmt: column.numberFormat ?? '@' } }));
  const header = sheet.addRow(columns.map(column => column.header));
  header.height = 26;
  header.eachCell(cell => {
    cell.font = { name: '微软雅黑', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334C64' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  const notes = sheet.addRow(columns.map(column => column.instruction));
  notes.height = 72;
  notes.eachCell(cell => {
    cell.font = { name: '微软雅黑', size: 10, color: { argb: 'FF35495B' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF0F5' } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export async function sendImportTemplate(res: Response, sheetName: string, columns: readonly ImportColumn[], filename: string) {
  const file = await createImportWorkbook(sheetName, columns);
  res.attachment(filename).send(file);
}

async function loadWorkbook(buffer: Buffer) {
  try {
    // ExcelJS loads the entire expanded workbook into memory. Check the actual
    // decompressed byte count before passing an uploaded archive to the reader.
    const zip = await JSZip.loadAsync(buffer);
    const files = Object.values(zip.files).filter(entry => !entry.dir);
    if (files.length > 200 || !zip.file('xl/workbook.xml')) throw new ImportWorkbookError('文件与导入模板不符');
    let expandedBytes = 0;
    for (const entry of files) {
      await pipeline(entry.nodeStream(), new Writable({
        write(chunk, _encoding, callback) {
          expandedBytes += chunk.length;
          callback(expandedBytes > maxExpandedBytes ? new ImportWorkbookError('工作簿过大，请只保留导入数据') : null);
        },
      }));
    }
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Uint8Array.from(buffer).buffer);
    return workbook;
  } catch (error) {
    if (error instanceof ImportWorkbookError) throw error;
    throw new ImportWorkbookError('工作簿无法读取，请使用下载的 .xlsx 模板重新填写');
  }
}

function readCell(cell: ExcelJS.Cell, column?: ImportColumn): string {
  const rawValue = cell.value;
  // ExcelJS can return a rich-text object as the displayed text of a hyperlink.
  const value = rawValue && typeof rawValue === 'object' && 'hyperlink' in rawValue
    ? rawValue.text
    : rawValue;
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') {
    if (column?.textOnly) {
      throw new ImportWorkbookError(`单元格 ${cell.address} 的${column.header}请按文本重新输入，以保留完整号码`);
    }
    if (Number.isFinite(value) && Math.abs(value) < 1e15) return String(value);
  }
  if (typeof value === 'object' && 'richText' in value && Array.isArray(value.richText)) {
    return value.richText.map(part => part.text).join('').trim();
  }
  throw new ImportWorkbookError(`单元格 ${cell.address} 请填写文本或普通数字，长号码请按文本重新输入`);
}

export async function readImportWorkbook(buffer: Buffer, sheetName: string, columns: readonly ImportColumn[]) {
  const workbook = await loadWorkbook(buffer);
  const sheet = workbook.getWorksheet(sheetName);
  if (!sheet) throw new ImportWorkbookError(`请使用包含“${sheetName}”工作表的模板`);
  const data: { rowNumber: number; cells: string[] }[] = [];
  for (const [index, column] of columns.entries()) {
    const instruction = readCell(sheet.getCell(2, index + 1));
    if (readCell(sheet.getCell(1, index + 1)) !== column.header ||
        (instruction !== column.instruction && instruction !== column.previousInstruction)) {
      throw new ImportWorkbookError(`第 ${index + 1} 列表头应为“${column.header}”，请保留模板前两行`);
    }
  }
  sheet.eachRow((row, rowNumber) => {
    row.eachCell((cell, col) => {
      if (col > columns.length && readCell(cell)) throw new ImportWorkbookError(`单元格 ${cell.address} 超出模板列，请检查文件`);
    });
    if (rowNumber <= 2) return;
    const cells = columns.map((column, index) => readCell(row.getCell(index + 1), column));
    if (cells.every(value => !value)) return;
    if (data.length >= maxRows) throw new ImportWorkbookError('单份模板最多支持 1000 条数据');
    data.push({ rowNumber, cells });
  });
  if (!data.length) throw new ImportWorkbookError('表格中没有数据，请从第 3 行开始填写');
  return data;
}
