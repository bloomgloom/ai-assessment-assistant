import ExcelJS from 'exceljs';
import AdmZip from 'adm-zip';
import { load } from 'cheerio';

const text = (cell: ExcelJS.Cell) => cell.text.normalize('NFC').trim();
const dot = /^[.·ㆍ∙•・]$/u;

export async function parseAnswerSheet(filepath: string) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filepath);
  const sheet = workbook.worksheets.find(ws => /정오표/.test(text(ws.getCell('I3'))));
  if (!sheet) throw new Error('정기시험 교과목별 정오표 엑셀 파일을 선택하세요.');
  const context = text(sheet.getCell('B5')).replace(/\s+/g, ' ');
  const year = Number(context.match(/(\d{4})\s*학년도/)?.[1]);
  const semester = Number(context.match(/(\d+)\s*학기/)?.[1]);
  const grade = Number(context.match(/(\d+)\s*학년(?!도)/)?.[1]);
  const scope = context.match(/([^\s]+)\s*강의실\s+(.+?)\s+(?=[^\s:]*[·/:])/);
  const room = scope ? scope[1] + '강의실' : '';
  const examName = scope?.[2]?.trim() || '';
  const subject = context.match(/:\s*([^:]+?)\s*\(\s*\d+(?:\.\d+)?\s*\)\s*$/)?.[1]?.trim() || '';
  if (!year || !semester || !grade || !room || !examName || !subject) {
    throw new Error('정오표의 학년도·학기·학년·강의실·고사명·과목 정보를 찾을 수 없습니다.');
  }
  const questions = [];
  const heading = sheet.getRow(7);
  const maxScoreCol = (() => {
    let col = 0;
    heading.eachCell((cell, index) => {
      if (cell.type !== ExcelJS.ValueType.Merge && text(cell).replace(/\s+/g, '') === '과목총점') col = index;
    });
    return col;
  })();
  if (!maxScoreCol || text(sheet.getCell('D7')) !== '번호' || text(sheet.getCell('D9')) !== '배점') {
    throw new Error('정오표에서 문항 번호·배점·과목총점 열을 찾을 수 없습니다.');
  }
  for (let col = 5; col < maxScoreCol; col++) {
    const cell = heading.getCell(col);
    if (cell.type === ExcelJS.ValueType.Merge || !/^\d+$/.test(text(cell))) continue;
    questions.push({ number: text(cell), col });
  }
  const maxScore = Number(text(sheet.getRow(9).getCell(maxScoreCol)));
  if (!questions.length || !Number.isFinite(maxScore) || maxScore <= 0) throw new Error('정오표의 문항 또는 만점을 확인하세요.');
  const seen = new Set<number>();
  const students = [];
  for (let excelRow = 10; excelRow <= sheet.rowCount; excelRow++) {
    const row = sheet.getRow(excelRow);
    const identity = text(row.getCell(3)).match(/^(\d+)\/(\d+)$/);
    if (!identity) continue;
    const studentNum = Number(identity[1]) * 100 + Number(identity[2]);
    const name = text(row.getCell(4));
    if (!name || !Number(identity[1]) || !Number(identity[2]) || seen.has(studentNum)) {
      throw new Error(`정오표 ${excelRow}행의 반·번호 또는 이름을 확인하세요.`);
    }
    seen.add(studentNum);
    const score = text(row.getCell(maxScoreCol));
    if (score && (!/^\d+(?:\.\d+)?$/.test(score) || Number(score) > maxScore)) {
      // Absence and other non-numeric statuses are preserved as unscored students.
      if (/^\d/.test(score)) throw new Error(`정오표 ${excelRow}행의 과목총점을 확인하세요.`);
    }
    const answers = questions.map(question => {
      const answer = text(row.getCell(question.col));
      return { value: dot.test(answer) ? '·' : answer, wrong: !!answer && !dot.test(answer) };
    });
    students.push({ studentNum, name, excelRow, score: /^\d+(?:\.\d+)?$/.test(score) ? score : '', answers });
  }
  if (!students.length) throw new Error('정오표 C열(반/번호)과 D열(이름)에서 학생을 찾을 수 없습니다.');
  return { info: { year, semester, grade, room, examName, subject, maxScore }, students, questions: questions.map(q => q.number) };
}

const itemColumns = ['B', 'C', 'D', 'O', 'Q', 'S', 'T', 'V'];
const itemEndColumns = ['B', 'C', 'N', 'P', 'R', 'S', 'U', 'W'];
type ItemRow = { row: number; page: number; height: number; cells: string[] };
type ItemEdit = Pick<ItemRow, 'row' | 'cells'>;
type CellChange = { value: string; number: boolean };
export const itemLabels = ['문항번호', '내용영역', '성취기준', '난이도 상', '난이도 중', '난이도 하', '배점', '정답'];

async function itemSheet(buffer: Buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  const sheet = workbook.worksheets[0];
  const rows: ItemRow[] = [];
  if (!sheet || !sheet.findRow(12) || text(sheet.getCell('B12')).replace(/\s+/g, '') !== '문항번호') {
    throw new Error('문항정보표 양식의 첫 시트와 문항번호 열을 확인하세요.');
  }
  const zip = new AdmZip(buffer);
  const worksheet = zip.getEntry('xl/worksheets/sheet1.xml');
  if (!worksheet) throw new Error('문항정보표의 첫 시트를 읽을 수 없습니다.');
  const xml = worksheet.getData().toString('utf8');
  const $ = load(xml, { xmlMode: true });
  const breaks = $('rowBreaks > brk').map((_i, node) => Number($(node).attr('id'))).get();
  const inlineCells = new Set($('sheetData c[t="inlineStr"]').map((_i, node) => $(node).attr('r')).get());
  for (let row = 13; row <= sheet.rowCount; row++) {
    const score = sheet.getCell(`T${row}`);
    if (!/^\d+$/.test(text(sheet.getCell(`B${row}`)))
      || (!text(score) && !score.isMerged && !inlineCells.has(score.address))) continue;
    rows.push({
      row, page: 1 + breaks.filter(end => end < row).length,
      height: sheet.getRow(row).height || 20,
      cells: itemColumns.map(col => text(sheet.getCell(`${col}${row}`))),
    });
  }
  return { zip, worksheet, xml, sheet, rows, breaks };
}

export async function readItemSheet(buffer: Buffer) {
  return (await itemSheet(buffer)).rows;
}

function escapeXml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function estimatedLines(value: string, capacity: number) {
  return value.split(/\r?\n/).reduce((count, line) => {
    const size = [...line].reduce((width, character) => width + (/^[\x00-\x7f]$/.test(character) ? 0.55 : 1), 0);
    return count + Math.max(1, Math.ceil(size / capacity));
  }, 0);
}

export async function editItemSheet(buffer: Buffer, edits: unknown, deletedRows: unknown = []) {
  const { zip, worksheet, xml, sheet, rows, breaks } = await itemSheet(buffer);
  if (!Array.isArray(edits) || !Array.isArray(deletedRows)) throw new Error('편집할 문항의 범위가 올바르지 않습니다.');
  const originals = new Map(rows.map(row => [row.row, row]));
  const deleted = new Set(deletedRows);
  if (deleted.size !== deletedRows.length || deletedRows.some(row => !originals.has(row))) {
    throw new Error('삭제할 문항의 범위가 올바르지 않습니다.');
  }
  const retained = rows.filter(row => !deleted.has(row.row));
  const ids = new Set<number>();
  let nextOriginal = 0;
  const draft: ItemEdit[] = edits.map(entry => {
    if (!Number.isSafeInteger(entry?.row) || entry.row === 0 || ids.has(entry.row)
      || (entry.row > 0 && entry.row !== retained[nextOriginal++]?.row)
      || !Array.isArray(entry.cells) || entry.cells.length !== itemColumns.length) {
      throw new Error('편집할 문항의 범위가 올바르지 않습니다.');
    }
    ids.add(entry.row);
    if (entry.cells.some((value: unknown) => typeof value !== 'string' || value.length > 3000
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))) {
      throw new Error('문항 셀 값이 올바르지 않습니다.');
    }
    const original = originals.get(entry.row);
    const difficulty: string[] = entry.cells.slice(3, 6);
    if (difficulty.some((value, index) => value !== original?.cells[3 + index])
      && difficulty.filter(value => value.trim()).length > 1) {
      throw new Error('난이도는 상·중·하 중 하나를 선택하세요.');
    }
    return { row: entry.row, cells: entry.cells };
  });
  if (nextOriginal !== retained.length) throw new Error('편집할 문항의 범위가 바뀌었습니다.');

  const inserting = draft.some(row => row.row < 0);
  const template = rows.at(-1);
  const height = template?.height ?? 24;
  const printEnd = Math.max(0, ...String(sheet.pageSetup.printArea || '').split('&&')
    .map(area => Number(area.match(/:\$?[A-Z]+\$?(\d+)$/)?.[1]) || 0));
  const sheetEnd = Math.max(sheet.rowCount, printEnd, ...breaks);
  const changes = new Map<string, CellChange>();
  const appended: number[] = [];
  const occupied = new Set<number>();
  for (const [index, entry] of draft.entries()) {
    // Keep the existing print slots and put overflow after the original footer.
    const row = inserting ? rows[index] : retained[index];
    const destination = row?.row ?? sheetEnd + appended.length + 1;
    if (destination > 1048576) throw new Error('엑셀 최대 행 수를 초과했습니다.');
    if (!row) appended.push(destination);
    occupied.add(destination);
    itemColumns.forEach((col, j) => {
      const value = entry.cells[j];
      if (value === row?.cells[j]) return;
      const address = col + destination;
      const source = row ?? template;
      const cell = source ? sheet.getCell(col + source.row) : undefined;
      if (row && cell?.type === ExcelJS.ValueType.Formula) throw new Error('문항표 수식은 편집할 수 없습니다.');
      if ((col === 'B' && !/^\d+$/.test(value))
        || (col === 'T' && value !== '' && (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value))))) {
        throw new Error('문항번호와 배점은 숫자로 입력하세요.');
      }
      const starts = sheet.getColumn(col).number;
      const span = sheet.getColumn(itemEndColumns[j]).number - starts + 1;
      const fontSize = cell?.font?.size || 10;
      const width = Array.from({ length: span }, (_, i) => (sheet.getColumn(starts + i).width || 8.43) * 5.25)
        .reduce((sum, points) => sum + points, 0);
      const capacity = Math.max(1, (width - 5) / fontSize);
      const heightLimit = Math.max(1, Math.floor((row?.height ?? height) / (fontSize * 1.15)));
      const originalValue = originals.get(entry.row)?.cells[j] ?? '';
      if (estimatedLines(value, capacity) > Math.max(heightLimit, estimatedLines(originalValue, capacity))) {
        throw new Error(`${entry.cells[0]}번 ${itemLabels[j]} 내용이 인쇄 행 높이를 넘습니다. 내용을 줄여 주세요.`);
      }
      changes.set(address, {
        value,
        number: value !== '' && (col === 'B' || col === 'T' || (col === 'V' && /^[1-5]$/.test(value))
          || (typeof cell?.value === 'number' && /^\d+(?:\.\d+)?$/.test(value))),
      });
    });
  }
  for (const row of rows) {
    if (occupied.has(row.row)) continue;
    itemColumns.forEach((col, index) => {
      if (row.cells[index] !== '') changes.set(col + row.row, { value: '', number: false });
    });
  }
  if (!changes.size) return buffer;
  let updated = xml.replace(/<row\b([^>]*\br="(\d+)"[^>]*)(?<!\/)>([\s\S]*?)<\/row>/g, (_entry, attrs: string, rowNumber: string, contents: string) => {
    let body = contents.replace(/<c\b([^>]*\br="([A-Z]+\d+)"[^>]*?)(?:\/>|>[\s\S]*?<\/c>)/g, (cell: string, cellAttrs: string, address: string) => {
      const change = changes.get(address);
      if (!change) return cell;
      changes.delete(address);
      const attributes = cellAttrs.replace(/\s+t="[^"]*"/g, '');
      return renderCell(attributes, change);
    });
    for (const col of itemColumns) {
      const address = col + rowNumber;
      const change = changes.get(address);
      if (!change) continue;
      changes.delete(address);
      const insert = renderCell(` r="${address}"`, change);
      const next = [...body.matchAll(/<c\b[^>]*\br="([A-Z]+)\d+"/g)].find(match => sheet.getColumn(match[1]).number > sheet.getColumn(col).number);
      body = next ? body.slice(0, next.index) + insert + body.slice(next.index) : body + insert;
    }
    return `<row${attrs}>${body}</row>`;
  });
  if (appended.length) {
    updated = appendItemRows(updated, appended, height, template?.row, changes);
    if ((printEnd || breaks.length) && !breaks.includes(sheetEnd)) {
      const pageBreak = `<brk id="${sheetEnd}" min="0" max="16383" man="1"/>`;
      if (breaks.length) {
        updated = updated.replace(/<rowBreaks\b[^>]*>/, tag => tag.replace(/\b(count|manualBreakCount)="(\d+)"/g,
          (_attr, key: string, count: string) => `${key}="${Number(count) + 1}"`))
          .replace('</rowBreaks>', `${pageBreak}</rowBreaks>`);
      } else {
        updated = updated.replace(/<(?:colBreaks|customProperties|cellWatches|ignoredErrors|smartTags|drawing|legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b|<\/worksheet>/,
          tag => `<rowBreaks count="1" manualBreakCount="1">${pageBreak}</rowBreaks>${tag}`);
      }
    }
    const lastRow = appended[appended.length - 1];
    if (printEnd) {
      const workbook = zip.readAsText('xl/workbook.xml');
      const nextWorkbook = workbook.replace(/(<definedName\b(?=[^>]*\bname="_xlnm\.Print_Area")(?=[^>]*\blocalSheetId="0")[^>]*>)([^<]*)(<\/definedName>)/g,
        (_match, opening, area: string, closing) => opening + area.replace(/(:\$?[A-Z]+\$?)(\d+)(?=,|$)/g,
          (rangeEnd, column: string, row: string) => Number(row) === printEnd ? column + lastRow : rangeEnd) + closing);
      if (nextWorkbook !== workbook) zip.updateFile('xl/workbook.xml', Buffer.from(nextWorkbook));
    }
  }
  if (changes.size) throw new Error('일부 문항 셀을 원본에 반영하지 못했습니다.');
  zip.updateFile(worksheet.entryName, Buffer.from(updated));
  return zip.toBuffer();
}

function appendItemRows(xml: string, rows: number[], height: number, template: number | undefined, changes: Map<string, CellChange>) {
  const $ = load(xml, { xmlMode: true });
  const renderedRows = rows.map(row => {
    const cells = itemColumns.map(col => {
      const address = col + row;
      const style = template ? $(`sheetData c[r="${col}${template}"]`).attr('s') : undefined;
      const change = changes.get(address)!;
      changes.delete(address);
      return renderCell(` r="${address}"${style && /^\d+$/.test(style) ? ` s="${style}"` : ''}`, change);
    });
    return `<row r="${row}" ht="${height}" customHeight="1">${cells.join('')}</row>`;
  }).join('');
  const merges = rows.flatMap(row => itemColumns.map((col, index) => col === itemEndColumns[index] ? ''
    : `<mergeCell ref="${col}${row}:${itemEndColumns[index]}${row}"/>`)).filter(Boolean);
  let updated = xml.replace('</sheetData>', `${renderedRows}</sheetData>`);
  if ($('mergeCells').length) {
    const count = $('mergeCells > mergeCell').length + merges.length;
    updated = updated.replace(/<mergeCells\b[^>]*?(?:\/>|>)/, tag =>
      `<mergeCells count="${count}">${merges.join('')}${tag.endsWith('/>') ? '</mergeCells>' : ''}`);
  } else {
    updated = updated.replace(/<(?:phoneticPr|conditionalFormatting|dataValidations|hyperlinks|printOptions|pageMargins|pageSetup|headerFooter|rowBreaks|colBreaks|customProperties|cellWatches|ignoredErrors|smartTags|drawing|legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b|<\/worksheet>/,
      tag => `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>${tag}`);
  }
  return updated.replace(/(<dimension\b[^>]*\bref=")([A-Z]+\d+)(?::([A-Z]+)\d+)?(")/,
    (_tag, prefix, start, end, suffix) => `${prefix}${start}:${end && (end.length > 1 || end > 'W') ? end : 'W'}${rows[rows.length - 1]}${suffix}`);
}

function renderCell(attributes: string, change: CellChange) {
  const escaped = escapeXml(change.value);
  return change.number
    ? `<c${attributes}><v>${escaped}</v></c>`
    : `<c${attributes} t="inlineStr"><is><t xml:space="preserve">${escaped}</t></is></c>`;
}
