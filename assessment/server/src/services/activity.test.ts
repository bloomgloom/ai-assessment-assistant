import { trackChange, type ActivityChange, type ActivitySaveResult } from './activityChanges';
import assert from 'assert';
import { once } from 'events';
import { mock } from 'node:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import AdmZip from 'adm-zip';
import ExcelJS from 'exceljs';
import express from 'express';
import { entriesFromFolder, entriesFromImportSource, entriesFromZip } from './importEntries';
import { lessonSourcePath } from './lessonSourcePath';
import { WorkbookGateway } from './lessonPlanExcel';
import { matchStudentsByPath } from './studentMatcher';
import { ArtifactImportService } from './artifactImportService';
import { parseActivityReflectionCsv } from './activityReflectionCsv';
import { activityDateFromPath, importDateFolders, isReflectionImportPath } from './activityImportPaths';
import { lessonValue, activityFilenameDecision, activityKindPrompts, planMaterials, planPaths, activityProgressForLesson, appendActivityFilename, nextActivityLessonNo } from './activityRules';

async function createAnonymousJournalFixture(filepath: string) {
  const workbook = new ExcelJS.Workbook();
  const plans = workbook.addWorksheet('진도');
  plans.addRow(['차시', '진도', '내용', '프롬프트', '개념', '실습', '응용', '탐구', '기타']);
  plans.addRow([1, '도입', '익명 예제 시작', '사실만 기록한다.', '/fixtures/reference-01.txt']);
  plans.addRow([2, '실습', '익명 예제 수행', '완료 단계를 쓴다.', '', '/fixtures/reference-02.ipynb']);
  plans.addRow([2, '보충 실습', '진도가 늦은 경우의 중복 차시', '변경 사항을 쓴다.', '', '', '/fixtures/reference-02.ipynb']);
  plans.addRow([3, '안내']);
  for (let n = 4; n <= 100; n++) plans.addRow([{ formula: 'ROW()-1', result: n }]);

  const room = workbook.addWorksheet('1');
  room.getCell('A6').value = 1; room.getCell('B6').value = 1; room.getCell('C6').value = 1;
  room.getCell('A7').value = 2; room.getCell('B7').value = 1; room.getCell('C7').value = 2;
  room.getCell('E1').value = new Date(Date.UTC(2099, 7, 11));
  room.getCell('E3').value = 1;
  room.getCell('E4').value = { formula: 'XLOOKUP(E3,진도!A:A,진도!B:B)', result: '도입' };
  room.getCell('E5').value = '첫 수업 일지';
  room.getCell('E6').value = '/';
  room.getCell('E7').value = '질문하고 다시 시도함';
  room.getCell('F1').value = new Date(Date.UTC(2099, 7, 12));
  room.getCell('F3').value = 1;
  room.getCell('F4').value = { formula: 'XLOOKUP(F3,진도!A:A,진도!B:B)', result: '도입' };
  room.getCell('F5').value = '중복 차시 일지';
  room.getCell('G1').value = new Date(Date.UTC(2099, 0, 1));
  room.getCell('G3').value = { formula: 'F3+1', result: 2 };
  room.getCell('G4').value = { formula: 'XLOOKUP(G3,진도!A:A,진도!B:B)', result: '실습' };
  await workbook.xlsx.writeFile(filepath);
}

async function testNotebookBatch(root: string, port: number) {
  const { execute } = await import('./db');
  const llm = await import('./llm');
  const evidence = await import('./artifactEvidence');
  const folder = path.join(root, 'worksheets');
  fs.mkdirSync(path.join(folder, 'unit'), { recursive: true });
  const original = path.join(fs.realpathSync(folder), 'unit', 'worksheet.ipynb');
  fs.writeFileSync(path.join(folder, 'worksheet.ipynb'), 'wrong file');
  fs.writeFileSync(path.join(folder, 'sample.html'), '<p>reference-html</p>');
  const notebook = (source: string) => JSON.stringify({
    nbformat: 4, nbformat_minor: 4,
    metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } },
    cells: [{ cell_type: 'code', metadata: {}, execution_count: null, outputs: [], source }],
  });
  fs.writeFileSync(original, notebook('raise RuntimeError("worksheet-only")'));
  assert.equal(lessonSourcePath(original), original);
  assert.equal(lessonSourcePath('unit/worksheet.ipynb'), '');
  assert.equal(lessonSourcePath(folder), '');
  assert.equal(lessonSourcePath(path.join(folder, 'missing', 'worksheet.ipynb')), '');
  await execute(`INSERT INTO lesson_plans(id,year,semester,grade,subject,lesson_no,concept_files,practice_files,prompt)
    VALUES('plan',2099,1,2,'테스트',1,?,?,'이번 수업 지시')`, [[original, path.join(folder, 'sample.html')].join('\n'), original]);
  await execute("INSERT INTO lesson_plans(id,year,semester,grade,subject,lesson_no) VALUES('empty',2099,1,2,'테스트',0)");
  const second = path.join(folder, 'second.html');
  fs.writeFileSync(second, '<p>second-reference</p>');
  await execute(`UPDATE lesson_plans SET progress='첫 진도' WHERE id='plan'`);
  await execute(`INSERT INTO lesson_plans(id,year,semester,grade,subject,lesson_no,progress,application_files,prompt)
    VALUES('second',2099,1,2,'테스트',2,'둘째 진도',?,'추가 수업 지시')`, [[original, second].join('\n')]);
  await execute("UPDATE lesson_plans SET practice_files=?, application_files='1' WHERE id='plan'", [original + '\n1\n2']);
  await execute("UPDATE lesson_plans SET application_files=? WHERE id='second'", [[original, second, '1'].join('\n')]);
  await execute("INSERT INTO lesson_plans(id,year,semester,grade,subject,lesson_no,practice_files,progress) VALUES('code',2099,1,2,'테스트',3,'1','코딩')");
  const url = `http://127.0.0.1:${port}/1/dates`;
  for (const body of [{ date: '2099-08-12', lessonNo: '1,2' }, { date: '2099-08-13' }]) {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(response.ok, await response.text());
  }
  const dates = await (await fetch(url)).json() as Array<{lesson_no: string | number; progress: string}>;
  assert.equal(dates[1].lesson_no, '1, 2');
  assert.equal(dates[1].progress, '첫 진도\n둘째 진도');
  assert.equal(dates[2].lesson_no, 3);
  await execute("INSERT INTO class_students(id,class_id,student_num,name) VALUES(2,1,20102,'라마바')");
  const targets = [1, 2].map(studentId => ({ studentId, activityDateId: 2 }));
  for (const { studentId } of targets) {
    const filename = `answer${studentId}.ipynb`;
    const filepath = path.join(root, filename);
    fs.writeFileSync(filepath, notebook(`print(700 + ${studentId})`));
    await execute('INSERT INTO activity_files(student_id,activity_date_id,filename,filepath) VALUES(?,2,?,?)', [studentId, filename, filepath]);
  }

  const fakeBatch: typeof llm.createAnthropicMessageBatch = async () => ({ id: crypto.randomUUID(), processing_status: 'in_progress' });
  const direct = mock.method(llm, 'callLLM', async (_prompt: import('./llm').LLMPrompt) => JSON.stringify({ summary: '테스트' }));
  const batchParams = mock.method(llm, 'buildAnthropicMessageParams');
  const submit = mock.method(llm, 'createAnthropicMessageBatch', fakeBatch);
  const runNotebook: typeof evidence.buildNotebookExecutionEvidence = process.env.RUN_NOTEBOOK_INTEGRATION_TEST === '1'
    ? evidence.buildNotebookExecutionEvidence
    : async file => ({
        text: file.filename === 'answer1.ipynb' ? '701' : '702', attachments: [], executionSucceeded: true,
      });
  const execution = mock.method(evidence, 'buildNotebookExecutionEvidence', runNotebook);
  const reads = mock.method(fs, 'readFileSync');
  try {
    const response = await fetch(`http://127.0.0.1:${port}/1/batch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'date', targets: [...targets, { studentId: 1, activityDateId: 1 }] }),
    });
    const events = await response.text();
    assert.match(events, /"type":"submitted"/);
    assert.match(events, /"requestCount":2/);
    assert.equal(reads.mock.calls.filter(call => call.arguments[0] === original).length, 1);
    assert.deepEqual(execution.mock.calls.map(call => call.arguments[0].filename), ['answer1.ipynb', 'answer2.ipynb']);
    for (const call of execution.mock.calls) assert.ok(call.arguments[1].every(file => file.filepath !== original));
    assert.equal(submit.mock.callCount(), 1);
    const requests = submit.mock.calls[0].arguments[1];
    assert.equal(requests.length, 2);
    requests.forEach((request, index) => {
      const prompt = JSON.stringify(request.params);
      assert.equal(prompt.split('worksheet-only').length, 2);
      assert.match(prompt, /reference-html/);
      assert.ok(!prompt.includes(folder));
      const input = batchParams.mock.calls[index].arguments[0];
      assert.ok(typeof input !== 'string');
      const text = [input.system, ...input.user].join('\n');
      assert.ok(!input.system.includes('[학생 산출물 전체]'));
      assert.equal(input.user[0], '[학생 산출물 전체]');
      assert.ok(text.startsWith('[자료 구성 및 작성 지침]'));
      assert.doesNotMatch(text.split('[공통 기준]')[0], /진행도|재제출|5\/5/);
      const sections = [
        '차시별 수업 자료와 학생 산출물이 제공된다.',
        '파일 이름(file_001.csv 등)은 앱이 바꿔 붙인 것으로 수업 자료와 학생 산출물의 번호가 서로 다를 수 있으므로, 어떤 파일인지는 내용으로 파악한다.',
        '파일을 제공하지 않은 수업 자료는 진도, 내용, 수업 일지로 대응하는 학생 산출물을 찾고, 학생 산출물만으로 쓴다.',
        '한 수업 자료에 대응하는 학생 산출물이 여러 개이면 함께 보고 하나로 쓴다.',
        '같은 수업 자료가 여러 차시에 나오면 하나로 보고 한 번만 쓴다.',
        '기록할 활동은 수업 자료가 정한다.', '문제를 해결한 코드와 답은 수업 자료와 같아도 학생의 수행이며, 비어 있는 부분은 수행하지 않은 것이다.',
        '차시별 프롬프트가 이와 다르면 차시별 프롬프트를 따른다.',
        '진도와 수업 일지는 그날의 활동을 파악하는 자료로 쓴다.',
        '[공통 기준]', '[개념 기준]', '[실습 기준]', '[응용 기준]',
        '[수업 날짜]', '[진도]', '[수업 일지]', '[1차시]', '프롬프트: 이번 수업 지시',
        '[수업 자료 1-1]\n종류: 개념, 실습\n파일: 아래 내용', 'worksheet-only',
        '[수업 자료 1-2]\n종류: 개념\n파일: 아래 내용', 'reference-html',
        '[수업 자료 1-3]\n종류: 실습, 응용\n파일: 제공하지 않음',
        '[수업 자료 1-4]\n종류: 실습\n파일: 제공하지 않음',
        '[2차시]', '추가 수업 지시', '[수업 자료 2-1]\n종류: 응용\n파일: [수업 자료 1-1]와 같은 파일',
        '[수업 자료 2-2]\n종류: 응용\n파일: 아래 내용', 'second-reference',
        '[수업 자료 2-3]\n종류: 응용\n파일: 제공하지 않음',
        '[학생 산출물 전체]', '[학생 산출물 1]', `print(700 + ${index + 1})`, '[학생 산출물 1 실행 결과]',
      ];
      let cursor = 0;
      for (const section of sections) {
        const at = text.indexOf(section, cursor);
        assert.ok(at >= cursor, `Missing or misplaced: ${section}`);
        cursor = at + section.length;
      }
      assert.equal(text.split('[개념 기준]').length, 2);
      assert.doesNotMatch(prompt, /탐구 기준|기타 기준|unit\//);
      assert.ok(prompt.includes(`print(700 + ${index + 1})`));
      assert.ok(prompt.includes(String(701 + index)));
      assert.ok(!prompt.includes(`print(700 + ${2 - index})`));
    });
    const immediate = await fetch(`http://127.0.0.1:${port}/1/generate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'date', targets }),
    });
    assert.match(await immediate.text(), /"type":"progress"/);
    assert.equal(direct.mock.callCount(), 2);
    const missing = path.join(root, 'missing-source.ipynb');
    await execute("UPDATE lesson_plans SET other_files=? WHERE id='plan'", [missing]);
    const plansUrl = `http://127.0.0.1:${port}/plans/테스트?year=2099&semester=1&grade=2`;
    const checked = await (await fetch(plansUrl)).json() as { missingSourceFiles: string[] };
    const unchecked = await (await fetch(plansUrl + '&checkSources=false')).json() as { missingSourceFiles: string[] };
    assert.ok(checked.missingSourceFiles.includes(missing));
    assert.deepEqual(unchecked.missingSourceFiles, []);
    for (const route of ['generate', 'batch']) {
      const blocked = await fetch(`http://127.0.0.1:${port}/1/${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'date', targets }),
      });
      assert.match(await blocked.text(), /missing-source\.ipynb/);
    }
    assert.equal(direct.mock.callCount(), 2);
    assert.equal(submit.mock.callCount(), 1);
    // The missing source for lesson 1 must not block the following lesson 3 requests.
    const code = path.join(root, 'code.js');
    fs.writeFileSync(code, 'console.log(1234)');
    await execute("INSERT INTO activity_files(student_id,activity_date_id,filename,filepath) VALUES(1,3,'code.js',?)", [code]);
    for (const route of ['generate', 'batch']) {
      const response = await fetch(`http://127.0.0.1:${port}/1/${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'date', targets: [1, 3].map(activityDateId => ({ studentId: 1, activityDateId })) }),
      });
      assert.match(await response.text(), route === 'generate' ? /"type":"progress"/ : /"requestCount":1/);
    }
    assert.equal(direct.mock.callCount(), 3);
    const numbered = direct.mock.calls[2].arguments[0];
    assert.ok(typeof numbered !== 'string');
    const numberOnly = [numbered.system, ...numbered.user].join('\n');
    assert.match(numberOnly, /\[수업 자료 3-1\]\n종류: 실습\n파일: 제공하지 않음/);
    assert.match(numberOnly, /console.log\(1234\)/);
    assert.doesNotMatch(numberOnly, /파일: 아래 내용|\[개념 기준\]|\[응용 기준\]/);
    assert.deepEqual(direct.mock.calls.map(call => call.arguments[0]), batchParams.mock.calls.map(call => call.arguments[0]));
  } finally {
    direct.mock.restore();
    batchParams.mock.restore();
    reads.mock.restore();
    execution.mock.restore();
    submit.mock.restore();
  }
}

async function testActivityChanges(port: number) {
  const { queryAll, queryOne } = await import('./db');
  const save = (changes: ActivityChange[]) => fetch(`http://127.0.0.1:${port}/1/changes`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes }),
  });
  const draft: ActivityChange = { kind: 'date', dateId: -1, date: '2099-09-15', lessonNo: '1,2', journal: '일지' };
  const summary: ActivityChange = { kind: 'summary', dateId: -1, studentId: 1, summary: '초안', generated: false };
  let changes = trackChange(new Map(), draft, true);
  changes = trackChange(changes, summary, true);
  changes = trackChange(changes, { ...summary, summary: '' }, false);
  assert.deepEqual([...changes.values()], [draft]);
  changes = trackChange(changes, summary, true);
  changes = trackChange(changes, { ...summary, summary: '최종' }, true);
  assert.equal(changes.size, 2);
  const response = await save([
    ...changes.values(),
    { kind: 'observation', dateId: -1, studentId: 1, isAbsent: true, note: '관찰' },
    { kind: 'semester', studentId: 1, summary: '종합' },
    { ...summary, dateId: 2, generated: true },
  ]);
  const body = await response.json() as ActivitySaveResult;
  assert.ok(response.ok, JSON.stringify(body));
  const [{ id, clientId, lesson_no }] = body.dates;
  assert.ok(id > 0);
  assert.equal(clientId, -1);
  assert.equal(lesson_no, '1, 2');
  assert.deepEqual(await queryAll('SELECT summary,manually_edited FROM activity_summaries WHERE activity_date_id=?', [id]),
    [{ summary: '최종', manually_edited: 1 }]);
  assert.deepEqual(await queryAll('SELECT is_absent,note FROM activity_observations WHERE activity_date_id=?', [id]),
    [{ is_absent: 1, note: '관찰' }]);
  assert.deepEqual(await queryOne('SELECT summarized_at FROM activity_files WHERE activity_date_id=2 AND student_id=1'),
    { summarized_at: body.summarizedAt });
  const failed = await save([
    { ...draft, dateId: id, date: '2099-09-16' },
    { kind: 'semester', studentId: 1, summary: '취소' },
    { ...summary, dateId: id, studentId: 99999 },
  ]);
  assert.equal(failed.status, 400);
  assert.deepEqual(await queryOne('SELECT activity_date FROM activity_dates WHERE id=?', [id]), { activity_date: draft.date });
  assert.deepEqual(await queryOne('SELECT summary FROM activity_semester_summaries WHERE student_id=1'), { summary: '종합' });
  assert.ok((await save([{ ...summary, dateId: id, summary: '' }])).ok);
  assert.deepEqual(await queryOne('SELECT summary FROM activity_summaries WHERE activity_date_id=?', [id]), { summary: '' });
}

async function testJournalReads(root: string, port: number) {
  const { execute } = await import('./db');
  await execute(`INSERT INTO subject_plan_settings(year,semester,grade,subject,record_mode,source_filepath)
    VALUES(2099,1,2,'테스트','excel',?)`, [path.join(root, 'journal.xlsx')]);
  const opened = mock.method(WorkbookGateway, 'open');
  const url = `http://127.0.0.1:${port}/1`;
  try {
    const load = async () => {
      const response = await fetch(url + '/dates?includePlans=true');
      const data = await response.json() as { dates: { activity_date: string }[]; observations: unknown[]; plans: unknown[] };
      assert.ok(response.ok, JSON.stringify(data));
      return data;
    };
    const first = await load();
    assert.equal(first.plans.length, 4);
    assert.ok(first.observations.length);
    for (const row of first.dates) assert.ok((await fetch(url + '/table?date=' + row.activity_date)).ok);
    assert.equal(opened.mock.callCount(), 1);
    const form = new FormData();
    form.append('studentId', '2');
    form.append('date', '2099-08-11');
    form.append('files', new Blob(['test']), 'unmatched.txt');
    const single = await fetch(url + '/files', { method: 'POST', body: form });
    const body = await single.json() as { fileCells: { studentId: number; dateId: number; files: unknown[] }[] };
    assert.ok(single.ok, JSON.stringify(body));
    assert.equal(body.fileCells.length, 1);
    assert.equal(body.fileCells[0].studentId, 2);
    assert.equal(body.fileCells[0].dateId, 1);
    assert.equal(body.fileCells[0].files.length, 1);
    assert.equal(opened.mock.callCount(), 1);

    const folderPath = path.join(root, 'journal-upload', '20102_라마바');
    fs.mkdirSync(folderPath, { recursive: true });
    fs.writeFileSync(path.join(folderPath, 'new.txt'), 'new');
    const upload = (existingPolicy = '') => fetch(url + '/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderPath, selectedDate: '2099-08-11', journalPrepared: true, existingPolicy }),
    });
    assert.deepEqual((await load()).observations, []);
    assert.equal((await upload()).status, 409);
    const appended = await upload('append');
    const result = await appended.json() as { fileCells: { files: unknown[]; pending: number }[] };
    assert.ok(appended.ok, JSON.stringify(result));
    assert.equal(result.fileCells.length, 1);
    assert.equal(result.fileCells[0].files.length, 2);
    assert.equal(result.fileCells[0].pending, 5);
    assert.equal(opened.mock.callCount(), 2);
  } finally {
    opened.mock.restore();
  }
}

async function testFolderImportWithMatchingFilenames(root: string) {
  const previousStorage = process.env.APP_STORAGE_DIR;
  process.env.APP_STORAGE_DIR = path.join(root, 'storage');
  const { closeDb, execute, initDb, queryAll } = await import('./db');
  const { resolveStoredPath } = await import('./storage');
  const { default: activityRouter } = await import('../routes/activity');
  const { default: lessonPlansRouter } = await import('../routes/lessonPlans');
  const app = express();
  app.use(express.json(), activityRouter, lessonPlansRouter);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    await initDb();
    await execute("INSERT INTO classes(id,year,semester,grade,subject,room) VALUES(1,2099,1,2,'테스트','1')");
    await execute("INSERT INTO class_students(id,class_id,student_num,name) VALUES(1,1,20101,'가나다')");
    await execute("INSERT INTO activity_dates(id,class_id,activity_date) VALUES(1,1,'2099-08-11')");

    const folderPath = path.join(root, 'import', '20101_가나다');
    const filename = '20101_가나다__2099-08-11_1000__제출.txt';
    const source = path.join(folderPath, filename);
    fs.mkdirSync(folderPath, { recursive: true });
    fs.writeFileSync(source, 'initial');
    const upload = async (existingPolicy?: string) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/1/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath, selectedDate: '2099-08-11', existingPolicy }),
      });
      const data = await response.json() as { fileCells: { files: unknown[] }[]; added: number; updated: number; unchanged: number; errorCount: number; error: string };
      return { status: response.status, data };
    };
    const files = () => queryAll<{ filename: string; original_filename: string; filepath: string }>(
      'SELECT filename,original_filename,filepath FROM activity_files ORDER BY id',
    );
    const contents = (rows: Awaited<ReturnType<typeof files>>) => rows.map(row => fs.readFileSync(resolveStoredPath(row.filepath), 'utf8'));

    const first = await upload();
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.added, 1);
    assert.equal((await upload()).status, 409);

    fs.writeFileSync(source, 'replacement');
    const replaced = await upload('replace');
    assert.equal(replaced.status, 200, JSON.stringify(replaced.data));
    assert.equal(replaced.data.updated, 1);
    assert.equal(replaced.data.fileCells[0].files.length, 1);
    assert.deepEqual(contents(await files()), ['replacement']);
    assert.equal((await files())[0].filename, filename);

    const subfolder = path.join(folderPath, 'copy');
    fs.mkdirSync(subfolder);
    fs.writeFileSync(path.join(subfolder, filename), 'another copy');
    fs.writeFileSync(source, 'new version');
    const appended = await upload('append');
    assert.equal(appended.status, 200, JSON.stringify(appended.data));
    assert.equal(appended.data.errorCount, 0);
    assert.equal(appended.data.added, 2);
    const beforeFailure = await files();
    assert.deepEqual(beforeFailure.map(row => row.filename), [filename, filename.replace('.txt', ' (2).txt'), filename.replace('.txt', ' (3).txt')]);
    assert.ok(beforeFailure.every(row => row.original_filename === '제출.txt'));
    assert.deepEqual(contents(beforeFailure).sort(), ['another copy', 'new version', 'replacement']);

    const skipped = await upload('skip');
    assert.equal(skipped.data.unchanged, 2);
    assert.deepEqual(skipped.data.fileCells, []);
    fs.writeFileSync(path.join(folderPath, 'bad.txt'), 'rejected');
    await execute(`CREATE TRIGGER reject_test_file BEFORE INSERT ON activity_files
      WHEN NEW.filename='bad.txt' BEGIN SELECT RAISE(ABORT, 'synthetic save failure'); END`);
    const rejected = await upload('replace');
    assert.equal(rejected.status, 400);
    assert.match(rejected.data.error, /synthetic save failure/);
    assert.deepEqual(await files(), beforeFailure);
    assert.deepEqual(contents(beforeFailure).sort(), ['another copy', 'new version', 'replacement']);
    assert.equal(fs.readdirSync(path.dirname(resolveStoredPath(beforeFailure[0].filepath))).length, 3);

    const reflectionFolder = path.join(folderPath, '되돌아보기');
    fs.mkdirSync(reflectionFolder);
    fs.writeFileSync(path.join(reflectionFolder, '성찰.csv'), '잘못된,머리글\n값,값');
    const reflectionResponse = await fetch(`http://127.0.0.1:${address.port}/1/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderPath }),
    });
    assert.equal(reflectionResponse.status, 200);
    const reflectionImport = await reflectionResponse.json() as { results: { status: string; reason: string }[] };
    assert.equal(reflectionImport.results.length, 1);
    assert.equal(reflectionImport.results[0].status, 'read_error');
    assert.match(reflectionImport.results[0].reason, /성찰\.csv.*머리글이 올바르지 않습니다/);
    await testNotebookBatch(root, address.port);
    await testActivityChanges(address.port);
    await testJournalReads(root, address.port);
  } finally {
    server.close();
    closeDb();
    if (previousStorage === undefined) delete process.env.APP_STORAGE_DIR;
    else process.env.APP_STORAGE_DIR = previousStorage;
  }
}

async function main() {
  assert.equal(lessonValue('1,  2 , 1'), '1, 2');
  assert.equal(lessonValue('1,,2'), null);
  assert.equal(nextActivityLessonNo('2, 1'), 3);
  assert.equal(nextActivityLessonNo(undefined), 1);
  assert.equal(nextActivityLessonNo(1), 2);
  assert.equal(nextActivityLessonNo(2), 3);
  const delayedLessonSequence = [1, nextActivityLessonNo(1), 2, nextActivityLessonNo(2)];
  assert.deepEqual(delayedLessonSequence, [1, 2, 2, 3]);
  assert.equal(activityProgressForLesson([{ lessonNo: 2, progress: '보충 실습' }], 2), '보충 실습');
  assert.equal(activityProgressForLesson([{ lessonNo: 2, progress: '보충 실습' }], 3), '');
  assert.equal(activityFilenameDecision(['산출물.txt'], '산출물.txt'), 'unchanged');
  assert.equal(activityFilenameDecision(['산출물.txt'], '추가제출.txt'), 'add');
  assert.deepEqual(appendActivityFilename(['산출물.txt'], '추가제출.txt'), ['산출물.txt', '추가제출.txt']);
  assert.deepEqual(appendActivityFilename(['산출물.txt'], '산출물.txt'), ['산출물.txt']);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-feature-test-'));
  try {
    const xlsxPath = path.join(root, 'journal.xlsx');
    await createAnonymousJournalFixture(xlsxPath);

    const reader = await WorkbookGateway.open(xlsxPath);
    const planRows = reader.readPlans();
    assert.equal(planRows[0].concept_files, '/fixtures/reference-01.txt');
    assert.deepEqual(planRows.map(row => row.lessonNo), [1, 2, 2, 3]);
    assert.equal(planRows[2].application_files, '/fixtures/reference-02.ipynb');
    assert.deepEqual(planPaths(planRows[3]), []);
    const dates = reader.readClassroom('1강의실');
    assert.equal(dates[0].date, '2099-08-11');
    assert.equal(dates[0].progress, '도입');
    assert.equal(dates[0].observations[0].absent, true);
    assert.equal(dates[0].observations[1].note, '질문하고 다시 시도함');
    assert.equal(dates[1].lessonNo, 1);
    assert.equal(dates.length, 2);

    const exportedJournalPath = path.join(root, 'exported-journal.xlsx');
    const exportedGateway = WorkbookGateway.createJournal(planRows, [{
      room: '1강의실',
      students: [{ id: 1, classNum: 2, seatNum: 1, name: '익명학생' }],
      dates: [
        { date: '2099-08-11', lessonNo: 1, progress: '도입', journal: '수업 일지', observations: new Map([[1, { isAbsent: false, note: '관찰 내용' }]]) },
        { date: '2099-08-12', lessonNo: '1, 2', progress: '도입\n실습', journal: '진도 지연', observations: new Map([[1, { isAbsent: true, note: '' }]]) },
      ],
    }]);
    fs.writeFileSync(exportedJournalPath, Buffer.from(await exportedGateway.writeBuffer()));
    const exportedWorkbook = new ExcelJS.Workbook();
    await exportedWorkbook.xlsx.readFile(exportedJournalPath);
    const exportedRoom = exportedWorkbook.getWorksheet('1')!;
    assert.equal(exportedRoom.getCell('A1').value, '날짜');
    assert.equal(exportedRoom.getCell('A6').value, 1);
    assert.equal(exportedRoom.getCell('B6').value, 2);
    assert.equal(exportedRoom.getCell('C6').value, 1);
    assert.equal(exportedRoom.getCell('D6').value, '익명학생');
    assert.equal((exportedRoom.getCell('E2').value as ExcelJS.CellFormulaValue).formula.startsWith('COUNTA('), true);
    assert.equal((exportedRoom.getCell('E4').value as ExcelJS.CellFormulaValue).formula.includes('_xlfn.TEXTSPLIT('), true);
    assert.equal(exportedRoom.views[0].state, 'frozen');
    assert.equal((exportedRoom.views[0] as any).xSplit, 4);
    assert.equal((exportedRoom.views[0] as any).ySplit, 5);
    assert.equal(exportedRoom.getColumn(5).width, 30.7109375);
    assert.equal(exportedRoom.getRow(4).height, 50);
    assert.equal(exportedRoom.getCell('D6').font.name, '맑은 고딕');
    assert.equal(exportedRoom.getCell('E6').value, '관찰 내용');
    assert.equal(exportedRoom.getCell('F6').value, '/');
    const templateDate = exportedRoom.getCell('G1').value;
    assert.equal(templateDate instanceof Date, true);
    assert.equal((templateDate as Date).getUTCFullYear(), new Date().getFullYear());
    assert.equal((templateDate as Date).getUTCMonth(), 0);
    assert.equal((templateDate as Date).getUTCDate(), 1);
    assert.equal(exportedRoom.getCell('G1').numFmt, 'm"월" d"일"');
    assert.match((exportedRoom.getCell('G3').value as ExcelJS.CellFormulaValue).formula, /TEXTSPLIT\(F3/);
    assert.equal((exportedRoom.getCell('G3').value as ExcelJS.CellFormulaValue).result, 3);
    assert.equal((exportedRoom.getCell('G4').value as ExcelJS.CellFormulaValue).result, '안내');
    const exportedDates = (await WorkbookGateway.open(exportedJournalPath)).readClassroom('1');
    assert.equal(exportedDates.length, 2);
    assert.equal(exportedDates[1].lessonNo, '1, 2');
    const sequential = WorkbookGateway.createPlan(planRows.slice(0, 2));
    const sequentialBook = new ExcelJS.Workbook();
    await sequentialBook.xlsx.load(await sequential.writeBuffer());
    assert.equal(sequentialBook.getWorksheet('진도')!.getCell('A3').formula, 'ROW()-1');

    const planOnlyPath = path.join(root, 'progress.xlsx');
    fs.writeFileSync(planOnlyPath, Buffer.from(await WorkbookGateway.createPlan(planRows).writeBuffer()));
    const planOnlyWorkbook = new ExcelJS.Workbook();
    await planOnlyWorkbook.xlsx.readFile(planOnlyPath);
    assert.deepEqual(planOnlyWorkbook.worksheets.map(sheet => sheet.name), ['진도']);
    const exportedPlan = planOnlyWorkbook.getWorksheet('진도')!;
    assert.deepEqual((exportedPlan.getRow(1).values as unknown[]).slice(1),
      ['차시', '진도', '내용', '프롬프트', '개념', '실습', '응용', '탐구', '기타']);
    exportedPlan.getCell('E4').value = '/fixtures/a/index.html\n/fixtures/b/index.html';
    exportedPlan.getCell('F4').value = '/fixtures/a/index.html';
    exportedPlan.getCell('F5').value = 1;
    exportedPlan.getCell('G5').value = '1, 2\n3';
    await planOnlyWorkbook.xlsx.writeFile(planOnlyPath);
    const markedRows = (await WorkbookGateway.open(planOnlyPath)).readPlans();
    assert.deepEqual(planPaths(markedRows[2]), ['/fixtures/a/index.html', '/fixtures/b/index.html', '/fixtures/reference-02.ipynb']);
    const kindSettings = { concept_prompt: 'C', practice_prompt: 'P', application_prompt: 'A' };
    assert.deepEqual(activityKindPrompts([markedRows[2], markedRows[2]], kindSettings),
      ['[개념 기준]\nC', '[실습 기준]\nP', '[응용 기준]\nA']);
    assert.deepEqual(planPaths(markedRows[3]), []);
    assert.deepEqual(planMaterials(markedRows[3]), [
      { key: '1', kinds: ['실습', '응용'], hasFile: false },
      { key: '2', kinds: ['응용'], hasFile: false },
      { key: '3', kinds: ['응용'], hasFile: false },
    ]);
    assert.deepEqual(activityKindPrompts([planRows[3]], kindSettings), []);
    assert.equal(exportedPlan.views[0].state, 'frozen');
    assert.equal((exportedPlan.views[0] as any).ySplit, 1);
    assert.equal((exportedPlan.getCell('A1').fill as ExcelJS.FillPattern).fgColor?.argb, 'FFD9D9D9');
    assert.deepEqual(exportedPlan.getCell('A1').fill, exportedRoom.getCell('A1').fill);

    const folder = path.join(root, 'source');
    fs.mkdirSync(path.join(folder, '8월 11일'), { recursive: true });
    fs.writeFileSync(path.join(folder, '8월 11일', '20101_테스트__2099-08-11_1000__work.txt'), 'ok');
    const zipPath = path.join(root, 'source.zip');
    const zip = new AdmZip();
    zip.addLocalFolder(folder);
    zip.writeZip(zipPath);
    assert.deepEqual((await entriesFromFolder(folder)).map(item => item.relativePath), [path.join('source', '8월 11일', '20101_테스트__2099-08-11_1000__work.txt')]);
    assert.deepEqual((await entriesFromZip(zipPath)).map(item => item.relativePath), ['8월 11일/20101_테스트__2099-08-11_1000__work.txt']);
    assert.deepEqual((await entriesFromImportSource({ folderPath: folder })).map(item => item.relativePath), [path.join('source', '8월 11일', '20101_테스트__2099-08-11_1000__work.txt')]);
    assert.deepEqual((await entriesFromImportSource({ zipPath })).map(item => item.relativePath), ['8월 11일/20101_테스트__2099-08-11_1000__work.txt']);

    const dateFolder = path.join(root, '2026-11-03 11월 3일');
    fs.mkdirSync(dateFolder);
    fs.writeFileSync(path.join(dateFolder, '20101_가나다__code.py'), 'print("ok")');
    const dateFolderEntries = await entriesFromFolder(dateFolder);
    assert.equal(dateFolderEntries[0].relativePath, path.join('2026-11-03 11월 3일', '20101_가나다__code.py'));
    assert.equal(activityDateFromPath(dateFolderEntries[0].relativePath), '2026-11-03');

    const studentFolder = path.join(root, '20101_가나다');
    fs.mkdirSync(studentFolder);
    fs.writeFileSync(path.join(studentFolder, 'code.py'), 'print("ok")');
    const studentFolderEntries = await entriesFromFolder(studentFolder);
    assert.equal(studentFolderEntries[0].relativePath, path.join('20101_가나다', 'code.py'));
    const anonymousStudents = [
      { id: 1, student_num: 20101, name: '가나다' },
      { id: 2, student_num: 20102, name: '라마바' },
    ];
    assert.deepEqual(matchStudentsByPath('8월 11일/20101_가나다__work.txt', anonymousStudents).map(student => student.id), [1]);
    assert.deepEqual(matchStudentsByPath(studentFolderEntries[0].relativePath, anonymousStudents).map(student => student.id), [1]);
    assert.deepEqual(matchStudentsByPath('8월 11일/20101_다른이름__work.txt', anonymousStudents), []);
    assert.deepEqual(matchStudentsByPath('8월 11일/99999_가나다__work.txt', anonymousStudents), []);
    assert.equal(matchStudentsByPath('20101_가나다.txt', [{ id: 1, student_num: 20101, name: '가나다' }, { id: 3, student_num: 20101, name: '가나다' }]).length, 2);
    assert.equal(matchStudentsByPath(`20101_${'가나다'.normalize('NFD')}.txt`, anonymousStudents).length, 1);

    const service = new ArtifactImportService(anonymousStudents, {
      resolve: async () => ({ kind: 'read' as const, target: undefined }),
      store: async context => ({ path: context.path, status: 'uploaded' as const, studentId: context.student.id, filename: context.filename }),
    });
    const serviceResult = await service.run([
      { relativePath: '20101_가나다.txt', read: async () => Buffer.from('ok') },
      { relativePath: '20102_라마바.txt', read: async () => { throw new Error('익명 읽기 오류'); } },
      { relativePath: '99999_미매칭.txt', read: async () => Buffer.from('skip') },
    ]);
    assert.equal(serviceResult.total, 3);
    assert.deepEqual(serviceResult.results.map(result => result.status), ['uploaded', 'read_error', 'unmatched']);
    assert.equal(serviceResult.matchedStudentIds.size, 2);

    const reflectionCsv = ['날짜,학습주제,Plus,Minus,Interesting'];
    for (let day = 1; day <= 7; day += 1) reflectionCsv.push(`2099. 9. ${day},익명 주제 ${day},"쉼표, 포함 ${day}",${day === 2 ? '"줄1\n줄2"' : ''},`);
    const reflectionRecords = parseActivityReflectionCsv(Buffer.from(reflectionCsv.join('\n')));
    assert.equal(reflectionRecords.length, 7);
    assert.equal(reflectionRecords[0].date, '2099-09-01');
    assert.equal(reflectionRecords[0].plus, '쉼표, 포함 1');
    assert.equal(reflectionRecords[1].minus, '줄1\n줄2');
    assert.throws(() => parseActivityReflectionCsv(Buffer.from('잘못된,머리글\n값,값')), /머리글/);
    const reflectionRecordsWithInvalidDates = parseActivityReflectionCsv(Buffer.from([
      '날짜,학습주제,Plus,Minus,Interesting',
      '2099. 9. 1,정상 주제,잘함,,,',
      '잘못된 날짜,제외할 주제,제외,,,',
      '2099. 2. 30,존재하지 않는 날짜,제외,,,',
      '2099. 9. 2,두 번째 정상 주제,,아쉬움,흥미로움',
    ].join('\n')));
    assert.deepEqual(reflectionRecordsWithInvalidDates.map(record => record.date), ['2099-09-01', '2099-09-02']);
    assert.deepEqual(reflectionRecordsWithInvalidDates.map(record => record.topic), ['정상 주제', '두 번째 정상 주제']);
    assert.equal(activityDateFromPath('강의실/2099-09-01 첫 수업/20101_가나다.txt'), '2099-09-01');
    assert.equal(activityDateFromPath('강의실/9월 1일/20101_가나다.txt'), '');
    assert.equal(isReflectionImportPath('강의실/되돌아보기/20101_가나다.csv'), true);
    assert.deepEqual(importDateFolders([
      { relativePath: '2099-09-01/가.txt', read: async () => Buffer.from('') },
      { relativePath: '2099-09-01 설명/나.txt', read: async () => Buffer.from('') },
      { relativePath: '2099-09-02/다.txt', read: async () => Buffer.from('') },
    ]), ['2099-09-01', '2099-09-02']);
    await testFolderImportWithMatchingFilenames(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });
