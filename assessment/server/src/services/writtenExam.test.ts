import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import ExcelJS from 'exceljs';
import { editItemSheet, parseAnswerSheet, readItemSheet } from './writtenExam';

async function testAnswerSheet(directory: string) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('sheet1');
  sheet.getCell('I3').value = '정기시험 교과목별 정오표';
  sheet.getCell('B5').value = '2099학년도 2학기 테스트 2학년 1 강의실 1차 정기시험 과목·코드/교과목:가상과목(3)';
  sheet.getCell('D7').value = '번호';
  sheet.getCell('D9').value = '배점';
  sheet.getCell('E7').value = 1;
  sheet.getCell('F7').value = 2;
  sheet.mergeCells('F7:G7');
  sheet.getCell('H7').value = '과목\n총점';
  sheet.getCell('H9').value = 100;
  sheet.getRow(10).values = [null, null, '1/2', '가상학생', '.', 3, null, 0];
  sheet.getRow(11).values = [null, null, '1/3', '다른학생', '·', null, null, 75.5];
  const filepath = path.join(directory, 'answer-sheet.xlsx');
  await workbook.xlsx.writeFile(filepath);
  const result = await parseAnswerSheet(filepath);
  assert.deepEqual(result.info, { year: 2099, semester: 2, grade: 2, room: '1강의실', examName: '1차 정기시험', subject: '가상과목', maxScore: 100 });
  assert.deepEqual(result.questions, ['1', '2']);
  assert.deepEqual(result.students.map(x => [x.studentNum, x.score, x.answers]), [
    [102, '0', [{ value: '·', wrong: false }, { value: '3', wrong: true }]],
    [103, '75.5', [{ value: '·', wrong: false }, { value: '', wrong: false }]],
  ]);
  sheet.getCell('C10').value = null;
  sheet.getCell('C11').value = null;
  await workbook.xlsx.writeFile(filepath);
  await assert.rejects(parseAnswerSheet(filepath), /C열.*D열/);
  sheet.getCell('I3').value = '정기시험 교과목별 일람표';
  await workbook.xlsx.writeFile(filepath);
  await assert.rejects(parseAnswerSheet(filepath), /정오표 엑셀/);
}

async function testItemSheet() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('sheet1', { pageSetup: { paperSize: 9, orientation: 'portrait', printArea: 'B1:W46' } });
  sheet.getCell('I9').value = '출제자';
  sheet.getCell('J9').value = '유지';
  sheet.getCell('B12').value = '문항번호';
  sheet.getCell('B14').value = 1;
  sheet.getCell('D14').value = '원본';
  sheet.getCell('T14').value = 4;
  sheet.mergeCells('D14:N14');
  sheet.getRow(28).addPageBreak();
  sheet.getCell('B31').value = 2;
  sheet.getCell('T31').value = 5;
  sheet.getCell('I46').value = '인쇄용 하단';
  const original = Buffer.from(await workbook.xlsx.writeBuffer());
  const rows = await readItemSheet(original);
  assert.deepEqual(rows.map(row => [row.row, row.page]), [[14, 1], [31, 2]]);
  assert.equal(await editItemSheet(original, rows), original);
  rows[0].cells[2] = '변경 & <확인>';
  rows[0].cells[4] = '○';
  rows[0].cells[6] = '4.5';
  const edited = await editItemSheet(original, rows);
  const saved = new ExcelJS.Workbook();
  await saved.xlsx.load(edited as unknown as ExcelJS.Buffer);
  const result = saved.worksheets[0];
  assert.equal(result.getCell('D14').value, '변경 & <확인>');
  assert.equal(result.getCell('Q14').value, '○');
  assert.equal(result.getCell('T14').value, 4.5);
  assert.equal(result.getCell('J9').value, '유지');
  const originalZip = new AdmZip(original);
  const savedZip = new AdmZip(edited);
  for (const entry of originalZip.getEntries()) {
    if (entry.isDirectory || entry.entryName === 'xl/worksheets/sheet1.xml') continue;
    assert.deepEqual(savedZip.getEntry(entry.entryName)?.getData(), entry.getData(), entry.entryName);
  }
  const printTags = (zip: AdmZip) => zip.readAsText('xl/worksheets/sheet1.xml').match(/<(?:rowBreaks|pageSetup|mergeCells)\b[\s\S]*?(?:<\/(?:rowBreaks|pageSetup|mergeCells)>|\/>)/g);
  assert.deepEqual(printTags(savedZip), printTags(originalZip));
  rows[0].cells[2] = '확인\n'.repeat(24);
  await assert.rejects(editItemSheet(original, rows), /인쇄 행 높이/);
  const [first, second] = await readItemSheet(original);
  const inserted = { row: -1, cells: ['2', '', '', '', '', '', '', ''] };
  const renumbered = { ...second, cells: ['3', ...second.cells.slice(1)] };
  const expanded = await editItemSheet(original, [first, inserted, renumbered]);
  const expandedRows = await readItemSheet(expanded);
  assert.deepEqual(expandedRows.map(row => [row.row, row.page, row.cells[0], row.cells[6]]), [
    [14, 1, '1', '4'], [31, 2, '2', ''], [47, 3, '3', '5'],
  ]);
  await saved.xlsx.load(expanded as unknown as ExcelJS.Buffer);
  const expandedSheet = saved.worksheets[0];
  assert.equal(expandedSheet.getCell('J9').value, '유지');
  assert.equal(expandedSheet.getCell('I46').value, '인쇄용 하단');
  assert.equal(expandedSheet.getCell('U47').master.address, 'T47');
  assert.equal(expandedSheet.pageSetup.printArea, 'B1:W47');
  await assert.rejects(editItemSheet(expanded, [expandedRows[1]]), /범위/);
  const reduced = await editItemSheet(expanded, [expandedRows[1]], [14, 47]);
  assert.deepEqual((await readItemSheet(reduced)).map(row => [row.row, row.cells[0]]), [[31, '2']]);
  const empty = await editItemSheet(reduced, [], [31]);
  assert.deepEqual(await readItemSheet(empty), []);
  assert.equal((await readItemSheet(await editItemSheet(empty, [inserted])))[0].cells[6], '');
}

async function main() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'written-exam-test-'));
  try {
    await testAnswerSheet(directory);
    await testItemSheet();
    console.log('written exam workbook tests passed');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
