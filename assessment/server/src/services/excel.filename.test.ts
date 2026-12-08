import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { fitWorksheetColumns, parseCommentsFilename } from './excel';
import { compactAreaName, treeBackupFilename } from './backupFilename';

assert.equal(parseCommentsFilename('2026_1학기_2학년_2_정보_과목세특_1.xlsx')?.room, '1강의실');
assert.equal(parseCommentsFilename('2026_1학기_2학년_1_정보_과목세특_20251022132700.xlsx')?.room, '1강의실');

const workbook = new ExcelJS.Workbook();
const sheet = workbook.addWorksheet('내용');
sheet.addRow(['student_num', 'value']);
sheet.addRow([20201, '긴 내용이 들어가는 백업 열의 너비']);
fitWorksheetColumns(sheet);
assert.equal(sheet.getColumn(1).width, 15);
assert.equal(sheet.getColumn(2).width, 23);
assert.ok(Number.isFinite(sheet.getColumn(1).width));
assert.ok(Number.isFinite(sheet.getColumn(2).width));

assert.equal(compactAreaName('실생활 문제를 해결하는 인공지능 프로젝트 제작하기'), '실생활 문제를 ... 프로젝트 제작하기');
assert.equal(treeBackupFilename({
  year: 2026,
  semester: 2,
  grade: 2,
  subject: '인공지능_기초',
  scope: '2강의실',
  menu: '채점기록관리',
}), '채점기록관리_2026_2_2_인공지능_기초_2강의실.xlsx');
assert.equal(treeBackupFilename({
  year: 2026,
  semester: 2,
  grade: 2,
  subject: '인공지능 기초',
  scope: '실생활 문제를 해결하는 인공지능 프로젝트 제작하기',
  menu: '평가영역관리',
  extension: 'zip',
}), '평가영역관리_2026_2_2_인공지능 기초_실생활 문제를 ... 프로젝트 제작하기.zip');
assert.equal(treeBackupFilename({
  year: 2026,
  semester: 2,
  grade: 2,
  subject: '인공지능을 활용한 실생활 문제 해결과 프로젝트 설계 및 발표',
  menu: '평가영역관리',
}), '평가영역관리_2026_2_2_인공지능을 활용한 실생활 문제 해결과 프로젝트 설계 및 발표.xlsx');
