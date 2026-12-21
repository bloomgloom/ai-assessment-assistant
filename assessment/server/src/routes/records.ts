import { backupItemKey, isDomainRecord, isRecordId, recordKey } from '../services/recordIds';
import { Router, Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import ExcelJS from 'exceljs';
import { queryAll, queryOne, execute, transaction } from '../services/db';
import { TEMP_DIR, ensureDir, resolveStoredPath } from '../services/storage';
import { fitWorksheetColumns, parseScoringExcel, parseStudentExcel, exportToExcel, writeScoringToExcel, writeCommentsToExcel } from '../services/excel';
import { decodeUploadFilename } from '../services/filename';
import { treeBackupFilename } from '../services/backupFilename';
import { randomUUID } from 'crypto';

const UPLOAD_DIR = path.join(TEMP_DIR, 'records-import');
ensureDir(UPLOAD_DIR);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => cb(null, `excel_${Date.now()}_${decodeUploadFilename(file.originalname)}`),
});
const upload = multer({ storage });

const router = Router();

function cellText(value: ExcelJS.CellValue): string {
  if (value == null) return '';
  if (typeof value === 'object' && 'text' in value) return String(value.text ?? '').trim();
  return String(value).trim();
}

function headerMap(row: ExcelJS.Row): Record<string, number> {
  const map: Record<string, number> = {};
  row.eachCell((cell, col) => { map[cellText(cell.value)] = col; });
  return map;
}

async function recordCriteriaByDomain(classId: number) {
  type Item = { domain_name: string; type: string; title: string; extensions: string };
  const items = await queryAll<Item>(`SELECT d.domain_name,d.type,d.title,d.extensions FROM domain_comments d
    JOIN classes c USING(year,semester,grade,subject)
    WHERE c.id=? AND d.type='항목' ORDER BY d.sort_order,d.id`, [classId]);
  const grouped = new Map<string, Item[]>();
  for (const item of items) {
    const list = grouped.get(item.domain_name) || [];
    list.push(item);
    grouped.set(item.domain_name, list);
  }
  return grouped;
}

function parseGeneratedContentValue(contentType: string, content: string): Array<{ item: string; value: string }> {
  try {
    const parsed = JSON.parse(content || '{}');
    return Object.entries(parsed)
      .map(([item, value]) => ({
        item,
        value: value && typeof value === 'object' ? JSON.stringify(value) : String(value ?? ''),
      }));
  } catch {
    return [{ item: contentType === 'comments' ? 'text' : 'raw', value: content || '' }];
  }
}

type ScoreChangeMeta = { source?: 'llm' | 'manual' | 'restore' | 'system'; reason?: string };

function parseContentObject(content: string | undefined): Record<string, unknown> {
  try {
    const parsed = JSON.parse(content || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function scoringFields(content: Record<string, unknown>): string[] {
  return Object.keys(content).filter(item => item !== 'total' && !item.startsWith('__'));
}

async function insertScoreChanges(params: {
  studentId: number;
  domain: string;
  previousContent?: string;
  nextContent: string;
  changes?: Record<string, ScoreChangeMeta>;
  defaultSource?: ScoreChangeMeta['source'];
  createdAt?: string;
}) {
  const previous = parseContentObject(params.previousContent);
  const next = parseContentObject(params.nextContent);
  const previousReasons = previous.__reasons && typeof previous.__reasons === 'object'
    ? previous.__reasons as Record<string, unknown>
    : {};
  const nextReasons = next.__reasons && typeof next.__reasons === 'object'
    ? next.__reasons as Record<string, unknown>
    : {};
  const fields = new Set([...scoringFields(previous), ...scoringFields(next), ...Object.keys(params.changes || {})]);
  let inserted = 0;
  for (const itemName of fields) {
    const previousScore = String(previous[itemName] ?? '');
    const newScore = String(next[itemName] ?? '');
    const previousReason = String(previousReasons[itemName] ?? '').trim();
    const nextReason = String(nextReasons[itemName] ?? '').trim();
    const meta = params.changes?.[itemName];
    if (previousScore === newScore && previousReason === nextReason && !meta) continue;
    const source = meta?.source || params.defaultSource || (nextReason ? 'llm' : 'manual');
    const reason = String(meta?.reason ?? nextReason).trim();
    await execute(
      `INSERT INTO score_history(
         event_id, student_id, domain, item_name, previous_score, new_score, source, reason, created_at
       ) VALUES(?,?,?,?,?,?,?,?,COALESCE(?,datetime('now')))`,
      [randomUUID(), params.studentId, params.domain, itemName, previousScore, newScore, source, reason, params.createdAt || null]
    );
    inserted++;
  }
  return inserted;
}

async function restoreScoreHistorySheet(
  wb: ExcelJS.Workbook,
  studentMap: Map<string, number>
): Promise<number> {
  const sheet = wb.getWorksheet('점수이력');
  if (!sheet) return 0;
  const h = headerMap(sheet.getRow(1));
  let restored = 0;
  for (let rowNum = 2; rowNum <= sheet.rowCount; rowNum++) {
    const row = sheet.getRow(rowNum);
    const studentId = studentMap.get(cellText(row.getCell(h.student_num).value));
    const domain = cellText(row.getCell(h.domain).value);
    const itemName = cellText(row.getCell(h.item_name).value);
    if (!studentId || !domain || !itemName) continue;
    const eventId = cellText(row.getCell(h.event_id).value) || randomUUID();
    const sourceRaw = cellText(row.getCell(h.source).value);
    const source = ['llm', 'manual', 'restore', 'system'].includes(sourceRaw) ? sourceRaw : 'restore';
    const result = await execute(
      `INSERT INTO score_history(
         event_id, student_id, domain, item_name, previous_score, new_score, source, reason, created_at
       ) VALUES(?,?,?,?,?,?,?,?,COALESCE(?,datetime('now')))
       ON CONFLICT(event_id) DO NOTHING`,
      [
        eventId,
        studentId,
        domain,
        itemName,
        cellText(row.getCell(h.previous_score).value),
        cellText(row.getCell(h.new_score).value),
        source,
        cellText(row.getCell(h.reason).value),
        cellText(row.getCell(h.created_at).value) || null,
      ]
    );
    restored += result.rowsAffected;
  }
  return restored;
}

router.get('/students/:studentId/content', async (req: Request, res: Response) => {
  const content = await queryAll(
    'SELECT * FROM generated_content WHERE student_id=?',
    [req.params.studentId]
  );
  res.json(content);
});

router.get('/classes/:classId/content', async (req: Request, res: Response) => {
  const { domain } = req.query;
  let sql = `
    SELECT gc.* 
    FROM generated_content gc
    JOIN class_students cs ON gc.student_id = cs.id
    WHERE cs.class_id = ?
  `;
  const args: any[] = [req.params.classId];
  if (domain) {
    sql += ' AND gc.domain = ?';
    args.push(domain);
  }
  const content = await queryAll(sql, args);
  res.json(content);
});

router.get('/classes/:classId/score-history', async (req: Request, res: Response) => {
  const rows = await queryAll(
    `SELECT sh.*
     FROM score_history sh
     JOIN class_students cs ON cs.id=sh.student_id
     WHERE cs.class_id=?
     ORDER BY sh.created_at DESC, sh.id DESC`,
    [req.params.classId]
  );
  res.json(rows);
});

router.get('/classes/:classId/students/:studentId/content-history', async (req: Request, res: Response) => {
  const { kind, scope, field } = req.query;
  const kinds = ['comments', 'spellcheck', 'activity', 'observation', 'reflection', 'activity-comprehensive'];
  if (typeof kind !== 'string' || !kinds.includes(kind) || typeof scope !== 'string'
    || typeof field !== 'string' || !field || field.startsWith('__')) {
    return res.status(400).json({ error: '이력을 조회할 항목을 확인해 주세요.' });
  }
  const rows = await queryAll(
    `WITH changes AS (
       SELECT h.id, h.created_at,
         (SELECT CAST(value AS TEXT) FROM json_each(h.previous_content) WHERE key=?) AS previous_text,
         (SELECT CAST(value AS TEXT) FROM json_each(h.next_content) WHERE key=?) AS next_text
       FROM content_history h JOIN class_students cs ON cs.id=h.student_id
       WHERE cs.class_id=? AND h.student_id=? AND h.kind=? AND h.scope=?
     )
     SELECT * FROM changes WHERE previous_text IS NOT next_text ORDER BY id DESC`,
    [field, field, req.params.classId, req.params.studentId, kind, scope]
  );
  res.json(rows);
});

router.get('/classes/:classId/written-exams', async (req: Request, res: Response) => {
  const classId = Number(req.params.classId);
  const cls = await queryOne<{ year: number; semester: number; grade: number; subject: string }>(
    'SELECT year, semester, grade, subject FROM classes WHERE id=?',
    [classId]
  );
  if (!cls) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });

  const exams = await queryAll<{
    domain_name: string; max_score: number; ratio: number; sort_order: number;
    file_id: number | null; filename: string | null; uploaded_at: string | null; questions: string | null;
  }>(
    `SELECT sd.name AS domain_name,
            sd.max_score AS max_score,
            sd.ratio AS ratio,
            sd.sort_order AS sort_order,
            wf.id AS file_id,
            wf.filename AS filename,
            wf.questions AS questions,
            wf.uploaded_at AS uploaded_at
     FROM subject_domains sd
     LEFT JOIN written_exam_files wf
       ON wf.class_id=? AND wf.domain_name=sd.name AND wf.source_kind='answer-sheet'
     WHERE sd.year=? AND sd.semester=? AND sd.grade=? AND sd.subject=? AND sd.eval_type='지필'
     UNION ALL
     SELECT wf.domain_name, wf.max_score, 0, 2147483647, wf.id, wf.filename, wf.questions, wf.uploaded_at
     FROM written_exam_files wf
     WHERE wf.class_id=? AND wf.source_kind='answer-sheet'
       AND NOT EXISTS (
         SELECT 1 FROM subject_domains sd
         WHERE sd.year=? AND sd.semester=? AND sd.grade=? AND sd.subject=? AND sd.eval_type='지필' AND sd.name=wf.domain_name
       )
     ORDER BY sort_order, domain_name`,
    [classId, cls.year, cls.semester, cls.grade, cls.subject, classId, cls.year, cls.semester, cls.grade, cls.subject]
  );

  const scores = await queryAll<{ student_id: number; domain_name: string; score: string; answers: string; source_file_id: number }>(
    `SELECT ws.student_id, ws.domain_name, ws.score, ws.answers, ws.source_file_id
     FROM written_exam_scores ws JOIN written_exam_files wf ON wf.id=ws.source_file_id AND wf.source_kind='answer-sheet'
     WHERE ws.class_id=?`,
    [classId]
  );
  res.json({
    exams: exams.map(exam => ({ ...exam, questions: JSON.parse(exam.questions || '[]') })),
    scores: scores.map(score => ({ ...score, answers: JSON.parse(score.answers || '[]') })),
  });
});

router.get('/classes/:classId/grade-cohort', async (req: Request, res: Response) => {
  const classId = Number(req.params.classId);
  if (!Number.isInteger(classId) || classId < 1) return res.status(400).json({ error: '강의실을 선택하세요.' });
  try {
    const cohort = `
      FROM classes chosen
      JOIN classes c ON c.year=chosen.year AND c.semester=chosen.semester
        AND c.grade=chosen.grade AND c.subject=chosen.subject
      JOIN class_students cs ON cs.class_id=c.id
      WHERE chosen.id=?`;
    const [students, performance, written, overrides] = await Promise.all([
      queryAll(`SELECT cs.id AS studentId, cs.class_id AS classId ${cohort}`, [classId]),
      queryAll(`
        SELECT student_id AS studentId, domain,
          CASE WHEN json_valid(content) THEN json_extract(content, '$.total') END AS score
        FROM generated_content
        WHERE content_type='scoring' AND student_id IN (SELECT cs.id ${cohort})
      `, [classId]),
      queryAll(`
        SELECT ws.student_id AS studentId, ws.domain_name AS domain, ws.score
        FROM written_exam_scores ws
        JOIN written_exam_files wf ON wf.id=ws.source_file_id AND wf.class_id=ws.class_id AND wf.source_kind='answer-sheet'
        WHERE ws.student_id IN (SELECT cs.id ${cohort})
      `, [classId]),
      queryAll(`
        SELECT o.student_id AS studentId, o.grade, o.tie_key AS tieKey
        FROM rank_grade_overrides o JOIN class_students cs ON cs.id=o.student_id
        WHERE cs.class_id=?
      `, [classId]),
    ]);
    res.json({ students, performance, written, overrides });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : '석차 산출용 과목 점수를 불러올 수 없습니다.' });
  }
});

router.put('/classes/:classId/students/:studentId/rank-grade', async (req: Request, res: Response) => {
  const classId = Number(req.params.classId);
  const studentId = Number(req.params.studentId);
  const { grade, tieKey } = req.body || {};
  if (!Number.isInteger(classId) || !Number.isInteger(studentId) || classId < 1 || studentId < 1
    || typeof tieKey !== 'string' || !/^\d+:-?\d+(?::\d+){5}$/.test(tieKey)
    || (grade !== null && (!Number.isInteger(grade) || grade < 1 || grade > 5))) {
    return res.status(400).json({ error: '석차 등급은 1부터 5까지의 숫자로 입력하세요.' });
  }
  try {
    if (!await queryOne('SELECT id FROM class_students WHERE id=? AND class_id=?', [studentId, classId])) {
      return res.status(404).json({ error: '강의실에서 학생을 찾을 수 없습니다.' });
    }
    if (grade === null) {
      await execute('DELETE FROM rank_grade_overrides WHERE student_id=? AND tie_key=?', [studentId, tieKey]);
    } else {
      await execute(`INSERT INTO rank_grade_overrides(student_id, tie_key, grade) VALUES(?,?,?)
        ON CONFLICT(student_id) DO UPDATE SET tie_key=excluded.tie_key, grade=excluded.grade`, [studentId, tieKey, grade]);
    }
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : '석차 등급을 저장할 수 없습니다.' });
  }
});

router.put('/students/:studentId/content', async (req: Request, res: Response) => {
  const { content_type, domain, content, score_changes } = req.body as {
    content_type: string;
    domain: string;
    content: string;
    score_changes?: Record<string, ScoreChangeMeta>;
  };
  const studentId = Number(req.params.studentId);
  await transaction(async () => {
    const previous = await queryOne<{ content: string }>(
      `SELECT content FROM generated_content
       WHERE student_id=? AND content_type=? AND domain=?`,
      [studentId, content_type, domain]
    );
    if (content_type === 'scoring') {
      await insertScoreChanges({
        studentId,
        domain,
        previousContent: previous?.content,
        nextContent: content,
        changes: score_changes,
      });
    }
    await execute(`
      INSERT INTO generated_content(student_id, content_type, domain, content, updated_at)
      VALUES(?,?,?,?,datetime('now'))
      ON CONFLICT(student_id, content_type, domain)
      DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at
    `, [studentId, content_type, domain, content]);
  });
  res.json({ ok: true });
});

router.get('/export/:classId', async (req: Request, res: Response) => {
  const classId = req.params.classId;
  const type = (req.query.type as string) || 'comments';

  const cls = await queryOne<{
    year: number; semester: number; grade: number; subject: string; room: string;
    scoring_filename: string; scoring_filepath: string;
    comments_filename: string; comments_filepath: string; filename: string;
  }>('SELECT * FROM classes WHERE id=?', [classId]);
  if (!cls) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });

  const students = await queryAll<{
    id: number; student_num: number; name: string; excel_row: number; personal_num: string;
  }>('SELECT * FROM class_students WHERE class_id=? ORDER BY student_num', [classId]);
  if (!students.length) return res.status(400).json({ error: '학생 데이터가 없습니다.' });

  try {
    let buffer: Buffer;
    let downloadName: string;

    if (type === 'scoring') {
      // ── 채점 파일에 영역별 합계 점수 기록 ─────────────────────────────
      const scoringFilepath = resolveStoredPath(cls.scoring_filepath);
      if (!cls.scoring_filepath || !fs.existsSync(scoringFilepath)) {
        return res.status(400).json({ error: '채점 원본 파일이 없습니다. 파일을 먼저 업로드해주세요.' });
      }

      const domains = await queryAll<{ name: string; excel_col: string }>(
        'SELECT name, excel_col FROM assessment_domains WHERE class_id=? ORDER BY sort_order',
        [classId]
      );
      const parsedScoring = await parseScoringExcel(scoringFilepath);
      const scoringRowByStudentNum = new Map(
        parsedScoring.students.map(student => [cls.grade * 10000 + student.studentNum, student.excelRow])
      );

      const entries: { excelRow: number; excelCol: string; score: number | null }[] = [];
      for (const s of students) {
        const excelRow = scoringRowByStudentNum.get(s.student_num) ?? s.excel_row;
        for (const d of domains) {
          if (!d.excel_col) continue;
          const row = await queryOne<{ content: string }>(
            `SELECT content FROM generated_content WHERE student_id=? AND content_type='scoring' AND domain=?`,
            [s.id, d.name]
          );
          let score: number | null = null;
          if (row?.content) {
            try {
              const parsed = JSON.parse(row.content);
              score = parsed.total != null ? Number(parsed.total) : null;
            } catch { /* ignore */ }
          }
          entries.push({ excelRow, excelCol: d.excel_col, score });
        }
      }

      buffer = await writeScoringToExcel(scoringFilepath, entries);
      downloadName = cls.scoring_filename || cls.filename;

    } else {
      // ── 세특 파일에 종합 세특 기록 ────────────────────────────────────
      const commentsFilepath = resolveStoredPath(cls.comments_filepath);
      if (!cls.comments_filepath || !fs.existsSync(commentsFilepath)) {
        return res.status(400).json({ error: '세특 원본 파일이 없습니다. 파일을 먼저 업로드해주세요.' });
      }

      const entries: { personalNum: string; commentsText: string }[] = [];
      for (const s of students) {
        if (!s.personal_num) continue;
        const row = await queryOne<{ content: string }>(
          `SELECT content FROM generated_content WHERE student_id=? AND content_type='comments' AND domain='__SUBJECT_COMPREHENSIVE__'`,
          [s.id]
        );
        let text = '';
        if (row?.content) {
          try {
            const parsed = JSON.parse(row.content);
            text = parsed.text || '';
          } catch { text = row.content; }
        }
        if (text) entries.push({ personalNum: s.personal_num, commentsText: text });
      }

      buffer = await writeCommentsToExcel(commentsFilepath, entries);
      downloadName = cls.comments_filename;
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`);
    res.send(buffer);
  } catch (e: unknown) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

router.get('/export-full/:classId', async (req: Request, res: Response) => {
  const classId = Number(req.params.classId);
  const cls = await queryOne<{ year: number; semester: number; grade: number; subject: string; room: string }>(
    'SELECT year, semester, grade, subject, room FROM classes WHERE id=?',
    [classId]
  );
  if (!cls) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });

  const students = await queryAll<{ id: number; student_num: number; name: string }>(
    'SELECT id, student_num, name FROM class_students WHERE class_id=? ORDER BY student_num',
    [classId]
  );
  const rows = await queryAll<{ student_id: number; student_num: number; name: string; content_type: string; domain: string; content: string; updated_at: string }>(
    `SELECT gc.student_id, cs.student_num, cs.name, gc.content_type, gc.domain, gc.content, gc.updated_at
     FROM generated_content gc
     JOIN class_students cs ON cs.id = gc.student_id
     WHERE cs.class_id=?
     ORDER BY cs.student_num, gc.content_type, gc.domain`,
    [classId]
  );
  const historyRows = await queryAll<{
    event_id: string; student_num: number; name: string; domain: string; item_name: string;
    previous_score: string; new_score: string; source: string; reason: string; created_at: string;
  }>(
    `SELECT sh.event_id, cs.student_num, cs.name, sh.domain, sh.item_name,
            sh.previous_score, sh.new_score, sh.source, sh.reason, sh.created_at
     FROM score_history sh
     JOIN class_students cs ON cs.id=sh.student_id
     WHERE cs.class_id=?
     ORDER BY sh.created_at, sh.id`,
    [classId]
  );

  const wb = new ExcelJS.Workbook();
  const meta = wb.addWorksheet('기본정보');
  meta.addRows([
    ['class_id', classId],
    ['학년도', cls.year],
    ['학기', cls.semester],
    ['학년', cls.grade],
    ['과목', cls.subject],
    ['강의실', cls.room],
  ]);

  const studentsSheet = wb.addWorksheet('학생');
  studentsSheet.addRow(['student_num', 'name']);
  students.forEach(student => studentsSheet.addRow([student.student_num, student.name]));

  const contentSheet = wb.addWorksheet('내용');
  const criteria = await recordCriteriaByDomain(classId);
  contentSheet.addRow(['student_num', 'name', 'content_type', 'domain', 'item', 'value', 'updated_at', 'record_id']);
  for (const row of rows) {
    for (const parsed of parseGeneratedContentValue(row.content_type, row.content)) {
      const record = isDomainRecord(row.content_type, row.domain);
      const id = record && isRecordId(parsed.item) ? parsed.item : '';
      if (record && !id && !parsed.item.startsWith('__')) continue;
      const item = id ? criteria.get(row.domain)?.find(i => recordKey(i) === id) : undefined;
      const label = item?.title || (id === 'rec_default' ? '기록' : parsed.item);
      contentSheet.addRow([row.student_num, row.name, row.content_type, row.domain, label,
        parsed.value, row.updated_at, id]);
    }
  }

  const historySheet = wb.addWorksheet('점수이력');
  historySheet.addRow(['event_id', 'student_num', 'name', 'domain', 'item_name', 'previous_score', 'new_score', 'source', 'reason', 'created_at']);
  historyRows.forEach(row => historySheet.addRow([
    row.event_id, row.student_num, row.name, row.domain, row.item_name,
    row.previous_score, row.new_score, row.source, row.reason, row.created_at,
  ]));

  for (const sheet of wb.worksheets) {
    sheet.getRow(1).font = { bold: true };
    fitWorksheetColumns(sheet);
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
  }

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  const filename = treeBackupFilename({
    year: cls.year,
    semester: cls.semester,
    grade: cls.grade,
    subject: cls.subject,
    scope: cls.room,
    menu: '채점기록관리',
  });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.send(buffer);
});

function readBackupContent(wb: ExcelJS.Workbook) {
  const sheet = wb.getWorksheet('내용');
  if (!sheet) throw new Error('"내용" 시트를 찾을 수 없습니다.');
  const h = headerMap(sheet.getRow(1));
  const grouped = new Map<string, {
    studentNum: string; contentType: string; domain: string; items: Record<string, unknown>;
  }>();
  sheet.eachRow((row, rowNum) => {
    if (rowNum === 1) return;
    const studentNum = cellText(row.getCell(h.student_num).value);
    const contentType = cellText(row.getCell(h.content_type).value);
    const domain = cellText(row.getCell(h.domain).value);
    if (!studentNum || !contentType || !domain) return;
    const id = h.record_id ? cellText(row.getCell(h.record_id).value) : '';
    const label = cellText(row.getCell(h.item).value);
    const item = backupItemKey(contentType, domain, label, id);
    if (!item) return;
    const key = JSON.stringify([studentNum, contentType, domain]);
    const entry = grouped.get(key) || { studentNum, contentType, domain, items: Object.create(null) };
    if (isDomainRecord(contentType, domain) && Object.hasOwn(entry.items, item)) {
      throw new Error('같은 학생의 기록 항목 ID가 중복되었습니다.');
    }
    const value = cellText(row.getCell(h.value).value);
    if (item.startsWith('__')) {
      try { entry.items[item] = JSON.parse(value); } catch { entry.items[item] = value; }
    } else {
      entry.items[item] = value;
    }
    grouped.set(key, entry);
  });
  return grouped;
}

router.post('/import-full', upload.single('file'), async (req: Request, res: Response) => {
  if (!req.file) return res.status(400).json({ error: '파일이 없습니다.' });
  try {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(req.file.path);
    const grouped = readBackupContent(wb);

    const metaSheet = wb.getWorksheet('기본정보');
    const meta: Record<string, string> = {};
    if (metaSheet) {
      metaSheet.eachRow((row) => {
        const key = cellText(row.getCell(1).value);
        if (key) meta[key] = cellText(row.getCell(2).value);
      });
    }

    const year = Number(meta['학년도']);
    const semester = Number(meta['학기']);
    const grade = Number(meta['학년']);
    const subject = String(meta['과목'] || '').trim();
    const room = String(meta['강의실'] || '').trim();
    if (!year || !semester || !grade || !subject || !room) {
      return res.status(400).json({ error: '기본정보 시트에서 학년도, 학기, 학년, 과목, 강의실을 찾을 수 없습니다.' });
    }

    const studentsSheet = wb.getWorksheet('학생');
    if (!studentsSheet) return res.status(400).json({ error: '"학생" 시트를 찾을 수 없습니다.' });
    const studentHeader = headerMap(studentsSheet.getRow(1));
    const studentRows: { student_num: number; name: string }[] = [];
    studentsSheet.eachRow((row, rowNum) => {
      if (rowNum === 1) return;
      const studentNum = Number(cellText(row.getCell(studentHeader.student_num).value));
      const name = cellText(row.getCell(studentHeader.name).value);
      if (!studentNum || !name) return;
      studentRows.push({ student_num: studentNum, name });
    });

    let cls = await queryOne<{ id: number }>(
      'SELECT id FROM classes WHERE year=? AND semester=? AND grade=? AND subject=? AND room=? ORDER BY id DESC LIMIT 1',
      [year, semester, grade, subject, room]
    );
    if (!cls) {
      const r = await execute(
        'INSERT INTO classes(year, semester, grade, subject, room) VALUES(?,?,?,?,?)',
        [year, semester, grade, subject, room]
      );
      cls = { id: Number(r.lastInsertRowid) };
    }

    for (const student of studentRows) {
      const existing = await queryOne(
        'SELECT 1 FROM class_students WHERE class_id=? AND student_num=? LIMIT 1',
        [cls.id, student.student_num]
      );
      if (!existing) {
        await execute(
          'INSERT INTO class_students(class_id, student_num, name, excel_row) VALUES(?,?,?,?)',
          [cls.id, student.student_num, student.name, student.student_num]
        );
      }
    }

    req.params.classId = String(cls.id);
    const students = await queryAll<{ id: number; student_num: number }>(
      'SELECT id, student_num FROM class_students WHERE class_id=?',
      [cls.id]
    );
    const studentMap = new Map(students.map(student => [String(student.student_num), student.id]));
    let saved = 0;
    await transaction(async () => {
      for (const entry of grouped.values()) {
        const studentId = studentMap.get(entry.studentNum);
        if (!studentId) continue;
        const content = JSON.stringify(entry.items);
        await execute(`
          INSERT INTO generated_content(student_id, content_type, domain, content, updated_at)
          VALUES(?,?,?,?,datetime('now'))
          ON CONFLICT(student_id, content_type, domain)
          DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at
        `, [studentId, entry.contentType, entry.domain, content]);
        saved++;
      }
      await restoreScoreHistorySheet(wb, studentMap);
    });

    res.json({ ok: true, classId: cls.id, saved });
  } catch (e: unknown) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    try { if (req.file?.path) fs.unlinkSync(req.file.path); } catch { /* ignore */ }
  }
});

router.post('/import-full/:classId', upload.single('file'), async (req: Request, res: Response) => {
  if (!req.file) return res.status(400).json({ error: '파일이 없습니다.' });
  const classId = Number(req.params.classId);
  try {
    const students = await queryAll<{ id: number; student_num: number }>(
      'SELECT id, student_num FROM class_students WHERE class_id=?',
      [classId]
    );
    const studentMap = new Map(students.map(student => [String(student.student_num), student.id]));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(req.file.path);
    const grouped = readBackupContent(wb);
    let saved = 0;
    await transaction(async () => {
      for (const entry of grouped.values()) {
        const studentId = studentMap.get(entry.studentNum);
        if (!studentId) continue;
        const content = JSON.stringify(entry.items);
        await execute(`
          INSERT INTO generated_content(student_id, content_type, domain, content, updated_at)
          VALUES(?,?,?,?,datetime('now'))
          ON CONFLICT(student_id, content_type, domain)
          DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at
        `, [studentId, entry.contentType, entry.domain, content]);
        saved++;
      }
      await restoreScoreHistorySheet(wb, studentMap);
    });

    res.json({ ok: true, saved });
  } catch (e: unknown) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    try { if (req.file?.path) fs.unlinkSync(req.file.path); } catch { /* ignore */ }
  }
});

router.post('/delete-content', async (req: Request, res: Response) => {
  const { classId, studentIds, domain, contentTypes } = req.body as {
    classId: number;
    studentIds?: number[];
    domain?: string;
    contentTypes: string[];
  };

  try {
    let sql = `
      DELETE FROM generated_content
      WHERE student_id IN (SELECT id FROM class_students WHERE class_id = ?)
    `;
    const params: any[] = [classId];

    if (studentIds && studentIds.length > 0) {
      sql += ` AND student_id IN (${studentIds.map(() => '?').join(',')})`;
      params.push(...studentIds);
    }

    if (domain && domain !== 'all') {
      sql += ` AND domain = ?`;
      params.push(domain);
    }

    if (contentTypes && contentTypes.length > 0) {
      sql += ` AND content_type IN (${contentTypes.map(() => '?').join(',')})`;
      params.push(...contentTypes);
    }

    await execute(sql, params);
    res.json({ ok: true });
  } catch (e: unknown) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

export default router;
