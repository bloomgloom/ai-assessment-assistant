import { validateRecordIds } from '../services/recordIds';
import { createClient, type InStatement } from '@libsql/client';
import AdmZip from 'adm-zip';
import ExcelJS from 'exceljs';
import { Router, type Request } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import multer from 'multer';
import { assignmentQueryAll, assignmentQueryOne } from '../services/assignmentDb';
import { normalizeActivityKind } from '../services/activityRules';
import { queryAll, queryOne } from '../services/db';
import { attachmentEntry, backupSheet, evaluationBackupPaths, evaluationWorkbookEntry, isBackupAttachment, loadBackupWorkbook, openBackupZip, readBackupSheet, sendBackup, type BackupCell } from '../services/backupWorkbook';
import { githubFetchUrl } from '../services/remoteGithub';
import { DATA_DIR, EVALUATION_DOMAINS_DIR, resolveStoredPath, toStoredPath } from '../services/storage';
import { readPlanRows, readSettings } from './lessonPlans';

const router = Router();
const upload = multer({ limits: { fileSize: 512 * 1024 * 1024 } });
const subjectWhere = 'year=? AND semester=? AND grade=? AND subject=?';
const areaWhere = subjectWhere + ' AND domain_name=?';
const subjectRecord = '__SUBJECT_COMPREHENSIVE__';
const standards = ['domain_name', 'code', 'content', 'level', 'description', 'credit'];
const ratios = ['eval_type', 'name', 'reflected', 'ratio', 'max_score', 'credit', 'sort_order', '자동 생성 지시사항'];
const ratioChatSheet = '반영비율 AI 채팅';
const ratioChatColumns = ['AI 채팅'];
const plans = ['차시', '진도', '내용', '메모', '종류', '산출물', '프롬프트'];
const planLink = ['관리 방식', '파일 링크', '연결 파일명'];
const activityRecord = ['common_prompt', 'practice_prompt', 'inquiry_prompt', 'concept_prompt', 'other_prompt', 'record_chat'];
const activitySummary = ['comprehensive_prompt', 'comprehensive_chat'];
const comments = ['type', 'title', 'prompt', 'extensions', 'sort_order'];
const scores = ['item_type', 'name', 'score', 'rubric', 'sort_order'];
const ai = ['AI 키', 'AI 내용'];
const config = ['title', 'guide_md', 'guide_url', 'allowed_extensions', 'max_file_size_mb', 'max_files'];
const resources = ['구분', '표시 이름', 'ZIP 파일명', 'URL', 'MIME 유형'];
const meta = ['형식', '종류', '학년도', '학기', '학년', '과목', '영역'];
const sourceFolderHeader = '산출물 원본 폴더';
const assignmentTab = '실시 관리';

type Scope = { year: number; semester: number; grade: number; subject: string; domain: string };
type Resource = { filename: string; filepath: string; source_url: string; mime_type: string };

function scopeFrom(values: Record<string, unknown>): Scope {
  const value = {
    year: Number(values.year), semester: Number(values.semester), grade: Number(values.grade),
    subject: String(values.subject ?? '').trim(), domain: String(values.domain ?? '').trim(),
  };
  if (![value.year, value.semester, value.grade].every(num => Number.isSafeInteger(num) && num > 0) || !value.subject) {
    throw new Error('학년도·학기·학년·과목 정보가 올바르지 않습니다.');
  }
  return value;
}

const subjectArgs = ({ year, semester, grade, subject }: Scope) => [year, semester, grade, subject];
const areaArgs = (scope: Scope) => [...subjectArgs(scope), scope.domain];
const sql = (statement: string, args: BackupCell[]): InStatement => ({ sql: statement, args });
const values = (entry: Record<string, unknown>, columns: string[]): BackupCell[] => columns.map(column => {
  const value = entry[column];
  return typeof value === 'number' ? value : String(value ?? '');
});
const numeric = (cell: BackupCell, name: string) => {
  const value = cell === '' ? NaN : Number(cell);
  if (!Number.isFinite(value)) throw new Error(`"${name}"에 숫자가 필요합니다.`);
  return value;
};

async function rowsOf(table: string, columns: string[], where: string, args: BackupCell[], order = 'id') {
  const rows = await queryAll<Record<string, unknown>>(`SELECT ${columns.join(',')} FROM ${table} WHERE ${where} ORDER BY ${order}`, args);
  return rows.map(row => values(row, columns));
}

async function assertArea(scope: Scope, allowNew: boolean) {
  if (!scope.domain || scope.domain === subjectRecord) throw new Error('평가 영역을 확인하세요.');
  const found = await queryOne<{ eval_type: string }>(
    `SELECT eval_type FROM subject_domains WHERE ${subjectWhere} AND name=?
     UNION ALL SELECT '기록' FROM custom_domains WHERE ${subjectWhere} AND name=? LIMIT 1`,
    [...areaArgs(scope), ...areaArgs(scope)]
  );
  if (found?.eval_type === '지필' || (!found && !allowNew)) throw new Error('수행평가 또는 기록 영역을 선택하세요.');
  return Boolean(found);
}

async function exportSubject(book: ExcelJS.Workbook, scope: Scope) {
  const args = subjectArgs(scope);
  const settings = await readSettings(scope);
  backupSheet(book, '기본정보', [...meta, sourceFolderHeader], [[1, '과목', ...args, '', settings.source_folder || '']]);
  const linked = settings.record_mode === 'excel';
  const planRows = linked ? [] : await readPlanRows(scope, settings);
  const link = settings.source_filepath || settings.excel_path || '';
  if (linked && !link) throw new Error('차시별 진도계획의 파일 연결 정보가 없습니다.');
  const [standardRows, ratioRows, ratioPrompts, commentRows] = await Promise.all([
    rowsOf('achievement_standards', standards, subjectWhere, args, 'code,level,id'),
    rowsOf('subject_domains', ratios.slice(0, -1), `${subjectWhere} AND sort_order>=0`, args, 'sort_order,id'),
    queryAll<{ prompt_key: string; prompt: string }>(
      `SELECT prompt_key,prompt FROM domain_ai_prompts WHERE ${areaWhere} AND prompt_key IN ('subject_domains','chat:ratio')`,
      [...args, subjectRecord]
    ),
    rowsOf('domain_comments', comments, `${areaWhere} AND type IN ('세특','종합')`, [...args, subjectRecord], 'sort_order,id'),
  ]);
  backupSheet(book, '성취 기준', standards, standardRows);
  const ratioPrompt = ratioPrompts.find(item => item.prompt_key === 'subject_domains')?.prompt ?? '';
  const ratioChat = ratioPrompts.find(item => item.prompt_key === 'chat:ratio')?.prompt;
  const ratioSheet = ratioRows.map((row, index) => [...row, index === 0 ? ratioPrompt : '']);
  if (!ratioSheet.length && ratioPrompt) ratioSheet.push(['', '', '', '', '', '', '', ratioPrompt]);
  backupSheet(book, '반영비율-만점관리', ratios, ratioSheet);
  if (ratioChat) backupSheet(book, ratioChatSheet, ratioChatColumns, [[ratioChat]]);
  backupSheet(book, '차시별 진도계획', [...plans, ...planLink], linked
    ? [[...plans.map(() => ''), settings.source_filepath ? '보관 파일 링크' : '외부 파일 링크', link,
      settings.source_filename || path.basename(link)]]
    : planRows.map(row => [row.lessonNo, row.progress, row.content, row.memo, row.kind, row.sourceFiles, row.prompt, '', '', '']));
  backupSheet(book, '활동기록 기준', activityRecord, [values(settings, activityRecord)]);
  backupSheet(book, '활동종합 기준', activitySummary, [values(settings, activitySummary)]);
  backupSheet(book, '세특 기준', comments, commentRows);
}

async function exportArea(book: ExcelJS.Workbook, scope: Scope, archive: AdmZip, directory: string) {
  await assertArea(scope, false);
  const args = areaArgs(scope);
  const [references, scoring, records, prompts, assignment] = await Promise.all([
    rowsOf('domain_comments', comments, `${areaWhere} AND type='성취기준'`, args, 'sort_order,id'),
    rowsOf('domain_eval', scores, areaWhere, args, 'sort_order,id'),
    rowsOf('domain_comments', comments, `${areaWhere} AND type!='성취기준'`, args, 'sort_order,id'),
    rowsOf('domain_ai_prompts', ['prompt_key', 'prompt'], areaWhere, args, 'prompt_key'),
    assignmentQueryOne<Record<string, unknown>>(`SELECT id,${config.join(',')} FROM assignment_configs WHERE ${areaWhere}`, args),
  ]);
  const addPromptRows = (rows: BackupCell[][], firstColumns: string[], belongs: (key: string) => boolean) => {
    const result = rows.map(row => [...row, '', '']);
    for (const [key, prompt] of prompts) {
      if (belongs(String(key))) result.push([...firstColumns.map(() => ''), key, prompt]);
    }
    return result;
  };
  const standardsPrompt = (key: string) => key === 'standards' || key === 'chat:standards';
  const scoringPrompt = (key: string) => key === 'chat:scoring' || key === 'eval_items' || key.startsWith('eval_item:');
  backupSheet(book, '성취 기준 연결', [...comments, ...ai], addPromptRows(references, comments, standardsPrompt));
  backupSheet(book, '채점 기준', [...scores, ...ai], addPromptRows(scoring, scores, scoringPrompt));
  backupSheet(book, '기록 기준', [...comments, ...ai], addPromptRows(records, comments, key => !standardsPrompt(key) && !scoringPrompt(key)));
  const attachments = assignment ? await assignmentQueryAll<Resource>(
    'SELECT filename,filepath,source_url,mime_type FROM assignment_resources WHERE config_id=? ORDER BY uploaded_at,id', [Number(assignment.id)]
  ) : [];
  const lines: BackupCell[][] = [];
  if (assignment) lines.push([...values(assignment, config), ...resources.map(() => '')]);
  for (const [index, resource] of attachments.entries()) {
    let entry = '';
    if (!resource.source_url) {
      entry = attachmentEntry(directory, assignmentTab, index + 1, resource.filename);
      const filepath = resolveStoredPath(resource.filepath);
      try {
        const stat = await fs.stat(filepath);
        if (!stat.isFile() || stat.size > 200 * 1024 * 1024) throw new Error('invalid file');
        archive.addFile(entry, await fs.readFile(filepath));
      } catch {
        throw new Error(`백업할 첨부파일을 읽을 수 없습니다: ${resource.filename}`);
      }
    }
    lines.push([...config.map(() => ''), resource.source_url ? '링크' : '파일', resource.filename, entry, resource.source_url, resource.mime_type]);
  }
  backupSheet(book, assignmentTab, [...config, ...resources], lines);
}

router.get('/export', async (req, res) => {
  try {
    const scope = scopeFrom(req.query);
    const book = new ExcelJS.Workbook();
    const archive = new AdmZip();
    const paths = evaluationBackupPaths({ ...scope, scope: scope.domain });
    if (scope.domain) {
      backupSheet(book, '기본정보', meta, [[1, '평가 영역', ...subjectArgs(scope), scope.domain]]);
      await exportArea(book, scope, archive, paths.directory);
    } else {
      await exportSubject(book, scope);
    }
    const workbook = Buffer.from(await book.xlsx.writeBuffer());
    const zip = archive.getEntries().length > 0;
    if (zip) archive.addFile(paths.workbookEntry, workbook);
    const buffer = zip ? archive.toBuffer() : workbook;
    openBackupZip(buffer);
    sendBackup(res, zip ? paths.zipName : paths.workbookName, buffer, zip);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

function insertRows(statements: InStatement[], table: string, scopeColumns: string, args: BackupCell[], columns: string[], rows: BackupCell[][]) {
  const placeholders = Array(args.length + columns.length).fill('?').join(',');
  for (const row of rows) statements.push(sql(`INSERT INTO ${table}(${scopeColumns},${columns.join(',')}) VALUES(${placeholders})`, [...args, ...row]));
}
const subjectColumns = 'year,semester,grade,subject';
const areaColumns = subjectColumns + ',domain_name';

async function stageFile(staged: string[], directory: string, extension: string, content: Buffer) {
  const dir = path.join(EVALUATION_DOMAINS_DIR, directory);
  await fs.mkdir(dir, { recursive: true });
  const filepath = path.join(dir, randomUUID() + extension);
  await fs.writeFile(filepath, content, { flag: 'wx' });
  staged.push(filepath);
  return toStoredPath(filepath);
}

async function restoreSubject(book: ExcelJS.Workbook, scope: Scope) {
  const [[, sourceFolderCell]] = readBackupSheet(book, '기본정보', ['형식', sourceFolderHeader]);
  const sourceFolder = String(sourceFolderCell);
  if (sourceFolder && (!path.isAbsolute(sourceFolder) || sourceFolder.includes('\0'))) {
    throw new Error('산출물 원본 폴더의 연결 경로가 올바르지 않습니다.');
  }
  const standardRows = readBackupSheet(book, '성취 기준', standards);
  const ratioRows = readBackupSheet(book, '반영비율-만점관리', ratios);
  const planRows = readBackupSheet(book, '차시별 진도계획', [...plans, ...planLink]);
  const linkRows = planRows.filter(row => row[plans.length] !== '');
  if (linkRows.length && (planRows.length !== 1 || linkRows[0].slice(0, plans.length).some(value => value !== ''))) {
    throw new Error('차시별 진도계획은 링크 한 건 또는 앱에 저장된 진도 내용이어야 합니다.');
  }
  const [linkMode, link, linkName] = linkRows[0]?.slice(plans.length).map(String) ?? ['', '', ''];
  if (linkMode) {
    const managedRoot = path.join(EVALUATION_DOMAINS_DIR, 'lesson-plans') + path.sep;
    if (!link || link.includes('\0') ||
        (linkMode === '외부 파일 링크' ? !path.isAbsolute(link)
          : linkMode !== '보관 파일 링크' || !resolveStoredPath(link).startsWith(managedRoot))) {
      throw new Error('차시별 진도계획의 연결 경로가 올바르지 않습니다.');
    }
  } else if (planRows.some(row => row.slice(plans.length).some(value => value !== ''))) {
    throw new Error('차시별 진도계획의 관리 방식을 확인하세요.');
  }
  const recordRows = readBackupSheet(book, '활동기록 기준', activityRecord);
  const summaryRows = readBackupSheet(book, '활동종합 기준', activitySummary);
  const commentRows = readBackupSheet(book, '세특 기준', comments);
  if (recordRows.length !== 1 || summaryRows.length !== 1) throw new Error('활동 기준 시트에는 각 설정이 한 행씩 있어야 합니다.');
  const args = subjectArgs(scope);
  const ratioSettings = ratioRows.map(row => String(row[7])).filter(Boolean);
  if (ratioSettings.length > 1) throw new Error('반영비율 시트의 자동 생성 지시사항이 중복되었습니다.');
  const ratioChatRows = book.getWorksheet(ratioChatSheet) ? readBackupSheet(book, ratioChatSheet, ratioChatColumns) : [];
  if (ratioChatRows.length > 1) throw new Error('반영비율 AI 채팅 시트에는 한 행만 있어야 합니다.');
  const ratioChat = ratioChatRows[0]?.[0];
  const oldNames = await queryAll<{ eval_type: string; name: string; source_filename: string }>(
    `SELECT eval_type,name,source_filename FROM subject_domains WHERE ${subjectWhere}`, args
  );
  const existingStandardSources = await queryAll<{ code: string; domain_name: string; source_filename: string }>(
    `SELECT DISTINCT code,domain_name,source_filename FROM achievement_standards WHERE ${subjectWhere} AND source_filename!=''`, args
  );
  const restoredRatios = ratioRows.filter(row => row[0] !== '').map(([kind, name, reflected, ratio, maxScore, credit, order]) => {
    if (!['지필', '수행', '기록'].includes(String(kind)) || !name || !['X', 'O'].includes(String(reflected))) throw new Error('반영비율 시트의 평가 유형·영역명·반영 여부를 확인하세요.');
    const source = oldNames.find(row => row.eval_type === kind && row.name === name)?.source_filename ?? '';
    return [kind, name, reflected, numeric(ratio, '반영비율'), numeric(maxScore, '만점'), numeric(credit, '학점'), numeric(order, '순서'), source];
  });
  const restoredStandards = standardRows.map((row, index) => [
    ...row.slice(0, 5), numeric(row[5], '학점'), index,
    existingStandardSources.find(source => source.code === row[1] && source.domain_name === row[0])?.source_filename ?? '',
  ]);
  const restoredPlans = (linkMode ? [] : planRows).map(([lesson, progress, content, memo, kind, source, prompt], index) => [
    randomUUID(), numeric(lesson, '차시'), progress, content, memo, normalizeActivityKind(String(kind)), source, prompt, index,
  ]);
  for (const row of commentRows) {
    if (!['세특', '종합'].includes(String(row[0]))) throw new Error('세특 기준 시트의 유형을 확인하세요.');
    numeric(row[4], '정렬 순서');
  }
  const settingsColumns = [...activityRecord, ...activitySummary, 'record_mode', 'source_folder', 'source_filename', 'source_filepath', 'excel_path'];
  const settingsValues = [...recordRows[0], ...summaryRows[0], linkMode ? 'excel' : 'app', sourceFolder, linkName,
    linkMode === '보관 파일 링크' ? link : '', linkMode === '외부 파일 링크' ? link : ''];

  const statements = [
    sql(`DELETE FROM achievement_standards WHERE ${subjectWhere}`, args),
    sql(`DELETE FROM subject_domains WHERE ${subjectWhere}`, args),
    sql(`DELETE FROM domain_comments WHERE ${areaWhere} AND type IN ('세특','종합')`, [...args, subjectRecord]),
    sql(`DELETE FROM domain_ai_prompts WHERE ${areaWhere} AND prompt_key IN ('subject_domains','chat:ratio')`, [...args, subjectRecord]),
    sql(`INSERT INTO subject_plan_settings(${subjectColumns},${settingsColumns.join(',')})
      VALUES(${Array(args.length + settingsValues.length).fill('?').join(',')})
      ON CONFLICT(${subjectColumns}) DO UPDATE SET ${settingsColumns.map(column => `${column}=excluded.${column}`).join(',')},updated_at=datetime('now')`, [...args, ...settingsValues]),
  ];
  insertRows(statements, 'achievement_standards', subjectColumns, args, [...standards, 'sort_order', 'source_filename'], restoredStandards);
  insertRows(statements, 'subject_domains', subjectColumns, args, [...ratios.slice(0, -1), 'source_filename'],
    restoredRatios.length ? restoredRatios : [['', '', 'X', 0, 0, 0, -1, '']]);
  insertRows(statements, 'domain_comments', areaColumns, [...args, subjectRecord], comments, commentRows);
  if (ratioSettings[0]) insertRows(statements, 'domain_ai_prompts', areaColumns, [...args, subjectRecord], ['prompt_key', 'prompt'], [['subject_domains', ratioSettings[0]]]);
  if (ratioChat) insertRows(statements, 'domain_ai_prompts', areaColumns, [...args, subjectRecord], ['prompt_key', 'prompt'], [['chat:ratio', ratioChat]]);
  if (!linkMode) {
    statements.push(sql(`DELETE FROM lesson_plans WHERE ${subjectWhere}`, args));
    insertRows(statements, 'lesson_plans', subjectColumns, args,
      ['id', 'lesson_no', 'progress', 'content', 'memo', 'kind', 'source_files', 'prompt', 'sort_order'], restoredPlans);
  }
  return statements;
}

async function restoreArea(book: ExcelJS.Workbook, scope: Scope, entries: Map<string, () => Buffer>, directory: string, staged: string[]) {
  const existing = await assertArea(scope, true);
  const references = readBackupSheet(book, '성취 기준 연결', [...comments, ...ai]);
  const scoring = readBackupSheet(book, '채점 기준', [...scores, ...ai]);
  const records = readBackupSheet(book, '기록 기준', [...comments, ...ai]);
  const assignment = readBackupSheet(book, assignmentTab, [...config, ...resources]);
  const configLines = assignment.filter(row => row[config.length] === '');
  if (configLines.length > 1) throw new Error('실시 관리 설정이 중복되었습니다.');
  const resourceRows: BackupCell[][] = [];
  const attachmentNames = new Set<string>();
  for (const row of assignment) {
    const [kind, filename, zipName, url, mime] = row.slice(config.length).map(String);
    if (!kind) continue;
    if (!filename) throw new Error('실시 관리 자료의 표시 이름이 없습니다.');
    if (kind === '링크' && !zipName && url) {
      githubFetchUrl(url);
      resourceRows.push([filename, '', mime, 0, url]);
    } else if (kind === '파일' && isBackupAttachment(zipName.normalize('NFC'), directory, assignmentTab) && !url) {
      const key = zipName.normalize('NFC');
      const read = entries.get(key);
      if (!read || attachmentNames.has(key)) throw new Error(`첨부파일이 없거나 중복되었습니다: ${zipName}`);
      attachmentNames.add(key);
      const buffer = read();
      const ext = path.extname(filename).toLowerCase();
      const filepath = await stageFile(staged, 'assignment-resources', /^\.[a-z0-9]{1,12}$/.test(ext) ? ext : '', buffer);
      resourceRows.push([filename, filepath, mime, buffer.length, '']);
    } else {
      throw new Error(`실시 관리 자료의 파일·링크 구분을 확인하세요: ${filename}`);
    }
  }
  const args = areaArgs(scope);
  validateRecordIds(records.map(row => ({ type: String(row[0]), extensions: String(row[3]) })));
  const normalizedConfig = configLines[0]?.slice(0, config.length) ??
    [`${scope.subject} ${scope.domain}`, '', '', '', 50, 1];
  if (normalizedConfig[2]) githubFetchUrl(String(normalizedConfig[2]));
  normalizedConfig[4] = numeric(normalizedConfig[4], '최대 파일 크기');
  normalizedConfig[5] = numeric(normalizedConfig[5], '최대 파일 수');
  const statements = [
    sql(`DELETE FROM domain_comments WHERE ${areaWhere}`, args),
    sql(`DELETE FROM domain_eval WHERE ${areaWhere}`, args),
    sql(`DELETE FROM domain_ai_prompts WHERE ${areaWhere}`, args),
    sql(`INSERT INTO assignment.assignment_configs(${areaColumns},${config.join(',')},share_code,viewer_code)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(${areaColumns}) DO UPDATE SET
      ${config.map(column => `${column}=excluded.${column}`).join(',')},guide_checked_at='',updated_at=datetime('now')`,
    [...args, ...normalizedConfig, randomUUID(), randomUUID()]),
    sql(`DELETE FROM assignment.assignment_resources WHERE config_id=(SELECT id FROM assignment.assignment_configs WHERE ${areaWhere})`, args),
  ];
  if (!existing) insertRows(statements, 'custom_domains', subjectColumns, subjectArgs(scope), ['name'], [[scope.domain]]);
  for (const row of resourceRows) statements.push(sql(
    `INSERT INTO assignment.assignment_resources(config_id,filename,filepath,mime_type,size,source_url)
      SELECT id,?,?,?,?,? FROM assignment.assignment_configs WHERE ${areaWhere}`, [...row, ...args]
  ));
  const seenPrompts = new Set<string>();
  for (const [table, columns, rows] of [
    ['domain_comments', comments, references], ['domain_eval', scores, scoring], ['domain_comments', comments, records],
  ] as const) {
    for (const row of rows) {
      const [key, prompt] = row.slice(columns.length);
      if (key) {
        if (seenPrompts.has(String(key))) throw new Error('AI 항목이 중복되었습니다.');
        seenPrompts.add(String(key));
        insertRows(statements, 'domain_ai_prompts', areaColumns, args, ['prompt_key', 'prompt'], [[key, prompt]]);
      }
      if (row[0] !== '') {
        numeric(row[4], '정렬 순서');
        insertRows(statements, table, areaColumns, args, columns, [row.slice(0, columns.length)]);
      }
    }
  }
  return statements;
}

function scopeMatches(req: Request, scope: Scope) {
  if (req.body.subject) return JSON.stringify(scopeFrom(req.body)) === JSON.stringify(scope);
  return !scope.domain;
}

router.post('/restore', upload.single('file'), async (req, res) => {
  const staged: string[] = [];
  try {
    if (!req.file) throw new Error('백업 파일을 선택하세요.');
    const entries = openBackupZip(req.file.buffer);
    const workbookEntry = evaluationWorkbookEntry(entries, '백업.xlsx');
    const book = await loadBackupWorkbook(workbookEntry ? workbookEntry.read() : req.file.buffer);
    const rows = readBackupSheet(book, '기본정보', meta);
    if (rows.length !== 1 || Number(rows[0][0]) !== 1) throw new Error('이 앱에서 만든 백업 파일을 선택하세요.');
    const [, kind, year, semester, grade, subject, domain] = rows[0];
    const scope = scopeFrom({ year, semester, grade, subject, domain });
    if ((scope.domain ? '평가 영역' : '과목') !== kind || !scopeMatches(req, scope)) {
      throw new Error('백업에 기록된 과목 또는 영역과 현재 선택이 일치하지 않습니다.');
    }
    const statements = scope.domain
      ? await restoreArea(book, scope, entries, workbookEntry?.directory ?? '', staged)
      : await restoreSubject(book, scope);
    const db = createClient({ url: `file:${path.join(DATA_DIR, 'assessment.db')}` });
    try {
      if (scope.domain) await db.execute(sql('ATTACH DATABASE ? AS assignment', [path.join(DATA_DIR, 'assignment.db')]));
      await db.batch(statements, 'write');
    } finally {
      db.close();
    }
    staged.length = 0;
    res.json({ ok: true, ...scope });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    await Promise.allSettled(staged.map(filepath => fs.unlink(filepath)));
  }
});

export default router;
