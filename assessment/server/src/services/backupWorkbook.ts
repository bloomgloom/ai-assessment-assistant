import AdmZip from 'adm-zip';
import ExcelJS from 'exceljs';
import { Response } from 'express';
import path from 'node:path';
import { safeFilenameSegment, treeBackupFilename, type TreeBackupFilenameOptions } from './backupFilename';

export type BackupCell = string | number;
const cellLength = 16000;
const maxArchiveBytes = 512 * 1024 * 1024;
const maxEntryBytes = 200 * 1024 * 1024;

export function backupSheet(book: ExcelJS.Workbook, name: string, columns: readonly string[], rows: BackupCell[][]) {
  const sheet = book.addWorksheet(name);
  const extra = columns.flatMap((column, index) => {
    const count = rows.reduce((max, row) => Math.max(max, Math.ceil(String(row[index] ?? '').length / cellLength)), 1);
    return Array.from({ length: count - 1 }, (_, part) => ({ index, part: part + 1, label: `${column}+${part + 2}` }));
  });
  sheet.addRow([...columns, ...extra.map(part => part.label)]).font = { bold: true };
  rows.forEach(row => sheet.addRow([
    ...row.map(value => typeof value === 'number' ? value : value.slice(0, cellLength)),
    ...extra.map(({ index, part }) => String(row[index] ?? '').slice(part * cellLength, (part + 1) * cellLength)),
  ]));
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.columns.forEach(column => { column.width = 22; column.alignment = { vertical: 'top', wrapText: true }; });
  return sheet;
}

export function readBackupSheet(book: ExcelJS.Workbook, name: string, columns: readonly string[]): BackupCell[][] {
  const sheet = book.getWorksheet(name);
  if (!sheet) throw new Error(`"${name}" 시트가 없습니다.`);
  const headers = new Map<string, number>();
  sheet.getRow(1).eachCell((cell, index) => {
    const header = cell.text;
    if (headers.has(header)) throw new Error(`"${name}" 시트에 중복된 열이 있습니다.`);
    headers.set(header, index);
  });
  for (const column of columns) if (!headers.has(column)) throw new Error(`"${name}" 시트에 "${column}" 열이 없습니다.`);
  const rows: BackupCell[][] = [];
  sheet.eachRow((row, index) => {
    if (index < 2) return;
    const values = columns.map(column => {
      const cell = row.getCell(headers.get(column)!);
      let value: BackupCell = typeof cell.value === 'number' ? cell.value : cell.text;
      for (let part = 2; headers.has(`${column}+${part}`); part++) {
        value = String(value) + row.getCell(headers.get(`${column}+${part}`)!).text;
      }
      return value;
    });
    if (values.some(value => value !== '')) rows.push(values);
  });
  return rows;
}

export function openBackupZip(buffer: Buffer) {
  const archive = new AdmZip(buffer);
  const entries = new Map<string, AdmZip.IZipEntry>();
  let total = 0;
  for (const entry of archive.getEntries()) {
    if (entry.isDirectory) continue;
    const key = entry.entryName.normalize('NFC');
    if (!key || key.includes('\\') || key.split('/').some(part => !part || part === '.' || part === '..') || entries.has(key)) {
      throw new Error('ZIP에 중복되거나 올바르지 않은 파일명이 있습니다.');
    }
    total += entry.header.size;
    if (entry.header.size > maxEntryBytes || total > maxArchiveBytes || entries.size >= 2000) {
      throw new Error('백업 파일의 압축 해제 크기가 허용 범위를 초과합니다.');
    }
    entries.set(key, entry);
  }
  return new Map([...entries].map(([name, entry]) => [name, () => entry.getData()]));
}

export function evaluationBackupPaths(scope: Omit<TreeBackupFilenameOptions, 'menu' | 'extension'>) {
  const workbookName = treeBackupFilename({ ...scope, menu: '평가영역관리' });
  const directory = path.posix.basename(workbookName, '.xlsx');
  return { workbookName, directory, zipName: directory + '.zip', workbookEntry: directory + '/' + workbookName };
}

export function evaluationWorkbookEntry(entries: Map<string, () => Buffer>, legacyName: string) {
  const workbooks = [...entries].filter(([name]) => {
    if (name === legacyName) return true;
    const filename = path.posix.basename(name);
    const directory = path.posix.dirname(name);
    return filename.startsWith('평가영역관리_') && filename.endsWith('.xlsx') &&
      (directory === '.' || directory === path.posix.basename(filename, '.xlsx'));
  });
  if (workbooks.length > 1) throw new Error('ZIP에 평가영역관리 백업 엑셀이 여러 개 있습니다.');
  if (!workbooks.length) return undefined;
  const [[name, read]] = workbooks;
  const directory = path.posix.dirname(name);
  return { read, directory: directory === '.' ? '' : directory };
}

export async function loadBackupWorkbook(buffer: Buffer) {
  openBackupZip(buffer);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  return book;
}

export function attachmentEntry(directory: string, tab: string, index: number, originalName: string) {
  const filename = Array.from(safeFilenameSegment(originalName)).slice(0, 80).join('') || '파일';
  return `${directory}/${tab}/${index}-${filename}`;
}

export function isBackupAttachment(entry: string, directory: string, tab: string) {
  return path.posix.dirname(entry) === (directory ? `${directory}/${tab}` : '첨부파일');
}

export function sendBackup(res: Response, name: string, buffer: Buffer, zip = false) {
  res.type(zip ? 'zip' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()]/g, escape)}`);
  return res.send(buffer);
}
