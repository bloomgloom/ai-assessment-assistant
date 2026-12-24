import type { ActivityChange, ActivitySaveResult } from '../services/activityChanges';
import { Router, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { execute, getClient, queryAll, queryOne, transaction } from '../services/db';
import { ACTIVITY_RECORDS_DIR, TEMP_DIR, ensureDir, moveFileToTrash, resolveStoredPath, restoreTrashedFile, toStoredPath } from '../services/storage';
import { entriesFromImportSource } from '../services/importEntries';
import { ArtifactImportService, parseBulkExistingPolicy, preflightArtifactImports, type ArtifactImportResult } from '../services/artifactImportService';
import { lessonSourcePath } from '../services/lessonSourcePath';
import { readPlanRows, readSettings } from './lessonPlans';
import { WorkbookGateway, type LessonPlanRow } from '../services/lessonPlanExcel';
import { artifactIntroStripOptions, extractIpynbInputText, prepareStudentPrompt, ACTIVITY_REQUEST, type ArtifactRow } from '../services/artifactPrompt';
import { buildAnthropicMessageParams, callLLM, createAnthropicMessageBatch, getLLMSettings, type AnthropicBatchRequest, type LLMPrompt, type LLMSettings } from '../services/llm';
import { decodeUploadFilename } from '../services/filename';
import { parseActivityReflectionCsv } from '../services/activityReflectionCsv';
import { activityDateFromPath, importDateFolders, isReflectionImportPath } from '../services/activityImportPaths';
import { DEFAULT_ACTIVITY_COMMON_PROMPT, activityFilenameDecision, activityKindPrompts, planMaterials, hasMaterials, planPaths, nextActivityLessonNo, lessonValue, lessonNumbers, activityProgressForLesson, type ActivityLessons } from '../services/activityRules';
import { parseFirstJson } from '../services/json';
import { artifactContentType, sendArtifactFile } from '../services/artifactFileResponse';

const router = Router();
const ACTIVITY_DIR = path.join(ACTIVITY_RECORDS_DIR, 'artifacts');
[TEMP_DIR, ACTIVITY_DIR].forEach(ensureDir);
const upload = multer({ dest: TEMP_DIR, limits: { fileSize: 500 * 1024 * 1024 } });

interface ClassRow { id: number; year: number; semester: number; grade: number; subject: string; room: string }
interface StudentRow { id: number; student_num: number; name: string }
interface ActivityTarget { student_id: number; activity_date_id?: number }

function resultStudent(student: StudentRow) {
  return {
    studentId: student.id,
    student: `${student.student_num}${student.name}`,
    classNum: Math.floor((student.student_num % 10000) / 100),
    seatNum: student.student_num % 100,
    studentName: student.name,
  };
}

function safeSegment(value: string): string {
  return value.normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || '_';
}

function mimeType(filename: string): string {
  return artifactContentType(filename);
}

async function classById(classId: string | number): Promise<ClassRow | null> {
  return queryOne<ClassRow>('SELECT id,year,semester,grade,subject,room FROM classes WHERE id=?', [classId]);
}

async function planSettings(cls: ClassRow): Promise<any> {
  return queryOne<any>(
    'SELECT * FROM subject_plan_settings WHERE year=? AND semester=? AND grade=? AND subject=?',
    [cls.year, cls.semester, cls.grade, cls.subject]
  );
}

async function assertAppMode(cls: ClassRow): Promise<void> {
  const settings = await planSettings(cls);
  if (settings?.record_mode === 'excel') throw new Error('엑셀 모드에서는 날짜와 관찰을 앱에서 수정할 수 없습니다.');
}

async function syncAppProgress(classId: number, rows: LessonPlanRow[]) {
  const dates = await queryAll<{ id: number; lesson_no: ActivityLessons; progress: string }>('SELECT id,lesson_no,progress FROM activity_dates WHERE class_id=?', [classId]);
  for (const date of dates) {
    const progress = activityProgressForLesson(rows, date.lesson_no);
    if (progress !== date.progress) await execute('UPDATE activity_dates SET progress=?,updated_at=datetime(\'now\') WHERE id=?', [progress, date.id]);
  }
}

async function syncExcelClass(cls: ClassRow, settings: Awaited<ReturnType<typeof readSettings>>) {
  const classId = cls.id;
  const excelPath = resolveStoredPath(settings.source_filepath || settings.excel_path || '');
  if (!excelPath || !fs.existsSync(excelPath)) throw new Error('일지 엑셀 파일을 찾을 수 없습니다.');
  const reader = await WorkbookGateway.open(excelPath);
  const dates = reader.readClassroom(cls.room);
  const plans = reader.readPlans();
  const observations: Array<{ dateId: number; studentId: number; is_absent: number; observation: string }> = [];
  const students = await queryAll<StudentRow>('SELECT id,student_num,name FROM class_students WHERE class_id=?', [classId]);
  await transaction(async () => {
    for (const item of dates) {
      await execute(
        `INSERT INTO activity_dates(class_id,activity_date,lesson_no,progress,journal,source_mode,updated_at)
         VALUES(?,?,?,?,?,'excel',datetime('now'))
         ON CONFLICT(class_id,activity_date) DO UPDATE SET lesson_no=excluded.lesson_no,progress=excluded.progress,
           journal=excluded.journal,source_mode='excel',updated_at=datetime('now')
         WHERE lesson_no IS NOT excluded.lesson_no OR progress IS NOT excluded.progress
            OR journal IS NOT excluded.journal OR source_mode!='excel'`,
        [classId, item.date, item.lessonNo, item.progress, item.journal]
      );
      const dateRow = await queryOne<{ id: number }>('SELECT id FROM activity_dates WHERE class_id=? AND activity_date=?', [classId, item.date]);
      if (!dateRow) continue;
      const observedStudents = new Set<number>();
      for (const observation of item.observations) {
        const expectedStudentNum = cls.grade * 10000 + observation.classNum * 100 + observation.seatNum;
        const student = students.find(candidate => candidate.student_num === expectedStudentNum);
        if (!student) continue;
        observedStudents.add(student.id);
        const saved = await execute(
          `INSERT INTO activity_observations(student_id,activity_date_id,is_absent,note,updated_at)
           VALUES(?,?,?,?,datetime('now'))
           ON CONFLICT(student_id,activity_date_id) DO UPDATE SET is_absent=excluded.is_absent,note=excluded.note,updated_at=datetime('now')
           WHERE is_absent IS NOT excluded.is_absent OR note IS NOT excluded.note`,
          [student.id, dateRow.id, observation.absent ? 1 : 0, observation.note]
        );
        if (saved.rowsAffected) observations.push({ dateId: dateRow.id, studentId: student.id,
          is_absent: Number(observation.absent), observation: observation.note });
      }
      const existingObservations = await queryAll<{ student_id: number }>(
        'SELECT student_id FROM activity_observations WHERE activity_date_id=?', [dateRow.id]
      );
      for (const { student_id } of existingObservations) {
        if (!observedStudents.has(student_id)) {
          observations.push({ dateId: dateRow.id, studentId: student_id, is_absent: 0, observation: '' });
          await execute('DELETE FROM activity_observations WHERE activity_date_id=? AND student_id=?', [dateRow.id, student_id]);
        }
      }
    }
    const activeDates = dates.map(item => item.date);
    if (activeDates.length) {
      await execute(
        `UPDATE activity_dates SET source_mode='excel_deleted',updated_at=datetime('now')
         WHERE class_id=? AND source_mode='excel' AND activity_date NOT IN (${activeDates.map(() => '?').join(',')})`,
        [classId, ...activeDates]
      );
    } else {
      await execute(
        `UPDATE activity_dates SET source_mode='excel_deleted',updated_at=datetime('now')
         WHERE class_id=? AND source_mode='excel'`,
        [classId]
      );
    }
  });
  return { plans, observations };
}

router.get('/:classId/dates', async (req, res) => {
  try {
    const cls = await classById(req.params.classId);
    if (!cls) throw new Error('수업을 찾을 수 없습니다.');
    const settings = await readSettings(cls);
    const excel = settings.record_mode === 'excel' ? await syncExcelClass(cls, settings) : null;
    const plans = excel?.plans ?? await readPlanRows(cls, settings);
    if (!excel) await syncAppProgress(cls.id, plans);
    const rows = await queryAll<any>(
      `SELECT d.*,
         (SELECT COUNT(*) FROM activity_files f WHERE f.activity_date_id=d.id AND COALESCE(f.summarized_at,'')='') AS pending_file_count
       FROM activity_dates d WHERE d.class_id=? AND d.source_mode!='excel_deleted' ORDER BY d.activity_date,d.id`,
      [req.params.classId]
    );
    if (req.query.includePlans === 'true') {
      return res.json({ dates: rows, settings, plans, observations: excel?.observations ?? [] });
    }
    res.json(rows);
  } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
});

router.post('/:classId/dates', async (req, res) => {
  try {
    const cls = await classById(req.params.classId);
    if (!cls) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });
    await assertAppMode(cls);
    const date = String(req.body.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: '날짜 형식이 올바르지 않습니다.' });
    const previous = await queryOne<{ lesson_no: ActivityLessons }>('SELECT lesson_no FROM activity_dates WHERE class_id=? ORDER BY activity_date DESC,id DESC LIMIT 1', [cls.id]);
    const lessonNo = lessonValue(req.body.lessonNo ?? nextActivityLessonNo(previous?.lesson_no));
    if (!lessonNo) return res.status(400).json({ error: '차시를 확인하세요. 예: 1, 2' });
    const progress = activityProgressForLesson(await readPlanRows(cls), lessonNo);
    const result = await execute(
      `INSERT INTO activity_dates(class_id,activity_date,lesson_no,progress,journal,source_mode)
       VALUES(?,?,?,?,?,'app')`,
      [cls.id, date, lessonNo, progress, String(req.body.journal || '')]
    );
    res.json({ id: Number(result.lastInsertRowid) });
  } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
});

router.patch('/:classId/dates/:id', async (req, res) => {
  try {
    const cls = await classById(req.params.classId);
    if (!cls) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });
    await assertAppMode(cls);
    const date = String(req.body.date || '');
    const lessonNo = lessonValue(req.body.lessonNo);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !lessonNo) return res.status(400).json({ error: '날짜와 차시가 올바르지 않습니다.' });
    const progress = activityProgressForLesson(await readPlanRows(cls), lessonNo);
    await execute(
      `UPDATE activity_dates SET activity_date=?,lesson_no=?,progress=?,journal=?,updated_at=datetime('now') WHERE id=? AND class_id=?`,
      [date, lessonNo, progress, String(req.body.journal || ''), req.params.id, cls.id]
    );
    res.json({ ok: true });
  } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
});

router.delete('/:classId/dates/:id', async (req, res) => {
  try {
    const cls = await classById(req.params.classId);
    if (!cls) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });
    await assertAppMode(cls);
    const fileCount = await queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM activity_files WHERE activity_date_id=?', [req.params.id]);
    if (Number(fileCount?.count || 0) > 0) return res.status(409).json({ error: '파일이 연결된 날짜는 삭제할 수 없습니다.' });
    await execute('DELETE FROM activity_dates WHERE id=? AND class_id=?', [req.params.id, cls.id]);
    res.json({ ok: true });
  } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
});

router.get('/:classId/table', async (req, res) => {
  try {
    // The dates request already synchronized the workbook for the whole class.
    const date = String(req.query.date || '');
    const dateRow = await queryOne<any>("SELECT * FROM activity_dates WHERE class_id=? AND activity_date=? AND source_mode!='excel_deleted'", [req.params.classId, date]);
    if (!dateRow) return res.status(404).json({ error: '날짜 칸을 찾을 수 없습니다.' });
    const students = await queryAll<any>(
      `SELECT cs.id,cs.student_num,cs.name,
         COALESCE(s.id,0) AS summary_id,COALESCE(s.summary,'') AS summary,COALESCE(s.summary,'') AS saved_summary,COALESCE(s.manually_edited,0) AS manually_edited,
         COALESCE(o.is_absent,0) AS is_absent,COALESCE(o.note,'') AS observation,
         COALESCE(r.topic,'') AS topic,COALESCE(r.plus_text,'') AS plus_text,
         COALESCE(r.minus_text,'') AS minus_text,COALESCE(r.interesting_text,'') AS interesting_text,
         COALESCE(ss.summary,'') AS semester_summary
       FROM class_students cs
       LEFT JOIN activity_summaries s ON s.student_id=cs.id AND s.activity_date_id=?
       LEFT JOIN activity_observations o ON o.student_id=cs.id AND o.activity_date_id=?
       LEFT JOIN activity_reflections r ON r.student_id=cs.id AND r.activity_date=?
       LEFT JOIN activity_semester_summaries ss ON ss.student_id=cs.id
       WHERE cs.class_id=? ORDER BY cs.student_num,cs.id`,
      [dateRow.id, dateRow.id, date, req.params.classId]
    );
    const files = await queryAll<any>(
      `SELECT f.* FROM activity_files f JOIN class_students cs ON cs.id=f.student_id
       WHERE cs.class_id=? AND f.activity_date_id=? ORDER BY f.uploaded_at,f.id`,
      [req.params.classId, dateRow.id]
    );
    res.json({ date: dateRow, students: students.map(student => ({ ...student, files: files.filter(file => file.student_id === student.id) })) });
  } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
});

router.patch('/summaries/:id', async (req, res) => {
  await execute('UPDATE activity_summaries SET summary=?,manually_edited=1,updated_at=datetime(\'now\') WHERE id=?', [String(req.body.summary || ''), req.params.id]);
  res.json({ ok: true });
});

const SAVE_SUMMARY = `INSERT INTO activity_summaries(student_id,activity_date_id,summary,manually_edited,updated_at)
     VALUES(?,?,?,?,datetime('now')) ON CONFLICT(student_id,activity_date_id) DO UPDATE SET
       summary=excluded.summary,manually_edited=excluded.manually_edited,updated_at=datetime('now')`;
const SAVE_SEMESTER = `INSERT INTO activity_semester_summaries(student_id,summary,updated_at) VALUES(?,?,datetime('now'))
     ON CONFLICT(student_id) DO UPDATE SET summary=excluded.summary,updated_at=datetime('now')`;
const SAVE_OBSERVATION = `INSERT INTO activity_observations(student_id,activity_date_id,is_absent,note,updated_at)
     VALUES(?,?,?,?,datetime('now')) ON CONFLICT(student_id,activity_date_id) DO UPDATE SET
       is_absent=excluded.is_absent,note=excluded.note,updated_at=datetime('now')`;

router.put('/:classId/changes', async (req, res) => {
  try {
    const cls = await classById(req.params.classId);
    if (!cls) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });
    const changes: ActivityChange[] = req.body.changes;
    if (!Array.isArray(changes)) throw new Error('저장할 항목을 확인하세요.');
    const dates = changes.filter(change => change.kind === 'date');
    if (dates.length || changes.some(change => change.kind === 'observation')) await assertAppMode(cls);
    const plans = dates.length ? await readPlanRows(cls) : [];
    const result: ActivitySaveResult = { dates: [], summarizedAt: new Date().toISOString().slice(0, 19).replace('T', ' ') };
    const tx = await getClient().transaction('write');
    try {
      const ids = new Map<number, number>();
      const moved = new Set<number>();
      // Free the former dates first so two lessons can exchange dates in one save.
      for (const change of dates) {
        const { dateId, date } = change;
        if (!Number.isSafeInteger(dateId) || !dateId || ids.has(dateId) || !/^\d{4}-\d{2}-\d{2}$/.test(date)
          || typeof change.journal !== 'string') throw new Error('수업 날짜를 확인하세요.');
        ids.set(dateId, dateId);
        if (dateId < 0) continue;
        const previous = await tx.execute({
          sql: "SELECT activity_date FROM activity_dates WHERE class_id=? AND id=? AND source_mode!='excel_deleted'",
          args: [cls.id, dateId],
        });
        if (!previous.rows.length) throw new Error('수업 날짜를 찾을 수 없습니다.');
        if (previous.rows[0].activity_date !== date) {
          moved.add(dateId);
          await tx.execute({ sql: 'UPDATE activity_dates SET activity_date=? WHERE id=?', args: [`moving-${dateId}`, dateId] });
        }
      }
      for (const { dateId, date, lessonNo, journal } of dates) {
        const lesson = lessonValue(lessonNo);
        if (!lesson) throw new Error('차시를 확인하세요. 예: 1, 2');
        const progress = activityProgressForLesson(plans, lesson);
        const args = [date, lesson, progress, journal, cls.id];
        const saved = dateId < 0
          ? await tx.execute({ sql: "INSERT INTO activity_dates(activity_date,lesson_no,progress,journal,class_id,source_mode) VALUES(?,?,?,?,?,'app')", args })
          : await tx.execute({ sql: "UPDATE activity_dates SET activity_date=?,lesson_no=?,progress=?,journal=?,updated_at=datetime('now') WHERE class_id=? AND id=?", args: [...args, dateId] });
        const id = dateId < 0 ? Number(saved.lastInsertRowid) : dateId;
        ids.set(dateId, id);
        const item: ActivitySaveResult['dates'][number] = { clientId: dateId, id, lesson_no: lesson, progress };
        // Reflections are linked by calendar date, unlike summaries and observations.
        if (dateId < 0 || moved.has(dateId)) {
          const rows = await tx.execute({
            sql: `SELECT r.student_id,r.topic,r.plus_text,r.minus_text,r.interesting_text FROM activity_reflections r
                  JOIN class_students cs ON cs.id=r.student_id WHERE cs.class_id=? AND r.activity_date=?`,
            args: [cls.id, date],
          });
          item.reflections = rows.rows.map(row => ({
            student_id: Number(row.student_id), topic: String(row.topic), plus_text: String(row.plus_text),
            minus_text: String(row.minus_text), interesting_text: String(row.interesting_text),
          }));
        }
        result.dates.push(item);
      }

      const students = new Set<number>();
      for (const change of changes) {
        if (change.kind === 'date') continue;
        const { studentId } = change;
        if (!students.has(studentId)) {
          const student = await tx.execute({ sql: 'SELECT id FROM class_students WHERE id=? AND class_id=?', args: [studentId, cls.id] });
          if (!student.rows.length) throw new Error('학생을 찾을 수 없습니다.');
          students.add(studentId);
        }
        if (change.kind === 'semester' || change.kind === 'summary') {
          if (typeof change.summary !== 'string') throw new Error('요약 내용을 확인하세요.');
        }
        if (change.kind === 'semester') {
          await tx.execute({ sql: SAVE_SEMESTER, args: [studentId, change.summary] });
          continue;
        }
        const dateId = ids.get(change.dateId) ?? change.dateId;
        if (!ids.has(change.dateId)) {
          const date = await tx.execute({ sql: "SELECT id FROM activity_dates WHERE id=? AND class_id=? AND source_mode!='excel_deleted'", args: [dateId, cls.id] });
          if (!date.rows.length) throw new Error('날짜 칸을 찾을 수 없습니다.');
          ids.set(dateId, dateId);
        }
        if (change.kind === 'summary' && typeof change.generated === 'boolean') {
          await tx.execute({ sql: SAVE_SUMMARY, args: [studentId, dateId, change.summary, change.generated ? 0 : 1] });
          if (change.generated) await tx.execute({
            sql: 'UPDATE activity_files SET summarized_at=? WHERE student_id=? AND activity_date_id=?',
            args: [result.summarizedAt, studentId, dateId],
          });
        } else if (change.kind === 'observation' && typeof change.isAbsent === 'boolean' && typeof change.note === 'string') {
          await tx.execute({ sql: SAVE_OBSERVATION, args: [studentId, dateId, change.isAbsent ? 1 : 0, change.note] });
        } else throw new Error('활동 기록 변경 내용을 확인하세요.');
      }
      await tx.commit();
    } finally {
      tx.close();
    }
    res.json(result);
  } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
});

router.put('/:classId/summaries', async (req, res) => {
  const dateRow = await queryOne<{ id: number }>('SELECT id FROM activity_dates WHERE class_id=? AND activity_date=?', [req.params.classId, String(req.body.date || '')]);
  if (!dateRow) return res.status(404).json({ error: '날짜 칸을 찾을 수 없습니다.' });
  const generated = !!req.body.generated;
  await execute(
    SAVE_SUMMARY,
    [Number(req.body.studentId), dateRow.id, String(req.body.summary || ''), generated ? 0 : 1]
  );
  if (generated) await execute(
    'UPDATE activity_files SET summarized_at=datetime(\'now\') WHERE student_id=? AND activity_date_id=?',
    [Number(req.body.studentId), dateRow.id]
  );
  res.json({ ok: true });
});

router.put('/:classId/semester-summaries', async (req, res) => {
  const student = await queryOne<{ id: number }>('SELECT id FROM class_students WHERE id=? AND class_id=?', [Number(req.body.studentId), req.params.classId]);
  if (!student) return res.status(404).json({ error: '학생을 찾을 수 없습니다.' });
  await execute(
    SAVE_SEMESTER,
    [student.id, String(req.body.summary || '')]
  );
  res.json({ ok: true });
});

router.put('/:classId/observations', async (req, res) => {
  const cls = await classById(req.params.classId);
  if (!cls) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });
  try { await assertAppMode(cls); } catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
  const dateRow = await queryOne<{ id: number }>('SELECT id FROM activity_dates WHERE class_id=? AND activity_date=?', [cls.id, String(req.body.date || '')]);
  if (!dateRow) return res.status(404).json({ error: '날짜 칸을 찾을 수 없습니다.' });
  await execute(
    SAVE_OBSERVATION,
    [Number(req.body.studentId), dateRow.id, req.body.isAbsent ? 1 : 0, String(req.body.note || '')]
  );
  res.json({ ok: true });
});

router.delete('/:classId/content', async (req, res) => {
  const cls = await classById(req.params.classId);
  if (!cls) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });
  const requestedIds = Array.isArray(req.body.studentIds) ? req.body.studentIds.map(Number).filter(Number.isFinite) : [];
  const views = new Set(Array.isArray(req.body.views) ? req.body.views.map(String) : []);
  const dates = Array.isArray(req.body.dates) ? req.body.dates.map(String).filter(Boolean) : [];
  if (!requestedIds.length || !views.size) return res.status(400).json({ error: '삭제할 학생과 내용을 선택해 주세요.' });
  const students = await queryAll<{ id: number }>(
    `SELECT id FROM class_students WHERE class_id=? AND id IN (${requestedIds.map(() => '?').join(',')})`,
    [cls.id, ...requestedIds]
  );
  const studentIds = students.map(student => student.id);
  if (!studentIds.length) return res.status(400).json({ error: '선택한 강의실의 학생이 아닙니다.' });
  const dateRows = dates.length ? await queryAll<{ id: number; activity_date: string }>(
    `SELECT id,activity_date FROM activity_dates WHERE class_id=? AND source_mode!='excel_deleted' AND activity_date IN (${dates.map(() => '?').join(',')})`,
    [cls.id, ...dates]
  ) : await queryAll<{ id: number; activity_date: string }>("SELECT id,activity_date FROM activity_dates WHERE class_id=? AND source_mode!='excel_deleted'", [cls.id]);
  const dateIds = dateRows.map(date => date.id);
  const studentMarks = studentIds.map(() => '?').join(',');
  const dateMarks = dateIds.map(() => '?').join(',');
  await transaction(async () => {
    if (views.has('activity') && dateIds.length) await execute(`DELETE FROM activity_summaries WHERE student_id IN (${studentMarks}) AND activity_date_id IN (${dateMarks})`, [...studentIds, ...dateIds]);
    if (views.has('observation') && dateIds.length && (await planSettings(cls))?.record_mode !== 'excel') {
      await execute(`DELETE FROM activity_observations WHERE student_id IN (${studentMarks}) AND activity_date_id IN (${dateMarks})`, [...studentIds, ...dateIds]);
    }
    if (views.has('reflection') && dateRows.length) {
      await execute(`DELETE FROM activity_reflections WHERE student_id IN (${studentMarks}) AND activity_date IN (${dateRows.map(() => '?').join(',')})`, [...studentIds, ...dateRows.map(date => date.activity_date)]);
    }
    if (views.has('comprehensive')) await execute(`DELETE FROM activity_semester_summaries WHERE student_id IN (${studentMarks})`, studentIds);
  });
  res.json({ ok: true });
});

router.post('/:classId/files', upload.array('files'), async (req, res) => {
  const files = (req.files || []) as Express.Multer.File[];
  const moved = new Set<string>();
  try {
    const cls = await classById(req.params.classId);
    if (!cls) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });
    const studentId = Number(req.body.studentId);
    const date = String(req.body.date || '');
    const student = await queryOne<StudentRow>('SELECT id,student_num,name FROM class_students WHERE id=? AND class_id=?', [studentId, cls.id]);
    if (!student) return res.status(400).json({ error: '선택한 강의실의 학생이 아닙니다.' });
    const dateRow = await queryOne<{ id: number }>('SELECT id FROM activity_dates WHERE class_id=? AND activity_date=?', [cls.id, date]);
    if (!dateRow) return res.status(400).json({ error: '선택한 강의실의 수업 날짜가 아닙니다.' });
    const existingFiles = await queryAll<{ filename: string }>('SELECT filename FROM activity_files WHERE student_id=? AND activity_date_id=?', [student.id, dateRow.id]);
    const existingFilenames = new Set(existingFiles.map(file => file.filename));
    let added = 0, unchanged = 0;
    for (const file of files) {
      const filename = decodeUploadFilename(file.originalname).normalize('NFC');
      if (activityFilenameDecision(existingFilenames, filename) === 'unchanged') { unchanged += 1; continue; }
      const targetDir = path.join(ACTIVITY_DIR, String(cls.year), String(cls.semester), String(cls.grade), safeSegment(cls.subject), safeSegment(cls.room), date);
      ensureDir(targetDir);
      const targetPath = path.join(targetDir, `${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${safeSegment(filename)}`);
      fs.renameSync(file.path, targetPath);
      moved.add(file.path);
      await execute(
        `INSERT INTO activity_files(student_id,activity_date_id,filename,original_filename,filepath,mime_type,size)
         VALUES(?,?,?,?,?,?,?)`,
        [student.id, dateRow.id, filename, originalFilename(filename), toStoredPath(targetPath), mimeType(filename), file.size]
      );
      existingFilenames.add(filename);
      added += 1;
    }
    const fileCells = added ? await changedFileCells([[student.id, dateRow.id]]) : [];
    res.json({ ok: true, added, unchanged, fileCells });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    for (const file of files) if (!moved.has(file.path)) try { fs.unlinkSync(file.path); } catch {}
  }
});

function originalFilename(filename: string): string {
  return filename.match(/^\d+_[^_]+__\d{4}-\d{2}-\d{2}_\d{4}__(.+)$/)?.[1] || filename;
}

type ActivityImportDb = Pick<ReturnType<typeof getClient>, 'execute'>;

// Return the final file list once per affected cell, including retained files on append.
async function changedFileCells(keys: Array<[number, number]>) {
  if (!keys.length) return [];
  const files = await queryAll<{ student_id: number; activity_date_id: number; id: number; filename: string; summarized_at: string }>(
    `SELECT f.student_id,f.activity_date_id,f.id,f.filename,f.summarized_at
     FROM json_each(?) k JOIN activity_files f
       ON f.student_id=json_extract(k.value,'$[0]') AND f.activity_date_id=json_extract(k.value,'$[1]')
     ORDER BY f.uploaded_at,f.id`, [JSON.stringify(keys)]);
  const cells = new Map(keys.map(([studentId, dateId]) =>
    [`${studentId}:${dateId}`, { studentId, dateId, files: [] as Array<{ id: number; filename: string; summarized_at: string }> }]));
  for (const { student_id, activity_date_id, ...file } of files) {
    cells.get(`${student_id}:${activity_date_id}`)!.files.push(file);
  }
  const counts = await queryAll<{ activity_date_id: number; pending: number }>(
    `SELECT activity_date_id,COUNT(*) AS pending FROM activity_files
     WHERE activity_date_id IN (SELECT value FROM json_each(?)) AND COALESCE(summarized_at,'')=''
     GROUP BY activity_date_id`, [JSON.stringify([...new Set(keys.map(([, dateId]) => dateId))])]);
  const pending = new Map(counts.map(row => [row.activity_date_id, row.pending]));
  return [...cells.values()].map(cell => ({ ...cell, pending: pending.get(cell.dateId) ?? 0 }));
}

async function importReflections(buffer: Buffer, filename: string, student: StudentRow, db: ActivityImportDb, onSaved: (record: ReturnType<typeof parseActivityReflectionCsv>[number]) => void): Promise<number> {
  let records: ReturnType<typeof parseActivityReflectionCsv>;
  try {
    records = parseActivityReflectionCsv(buffer);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${filename} — ${message}`);
  }
  for (const record of records) {
    await db.execute({
      sql: `INSERT INTO activity_reflections(student_id,activity_date,topic,plus_text,minus_text,interesting_text,updated_at)
       VALUES(?,?,?,?,?,?,datetime('now')) ON CONFLICT(student_id,activity_date) DO UPDATE SET
       topic=excluded.topic,plus_text=excluded.plus_text,minus_text=excluded.minus_text,
       interesting_text=excluded.interesting_text,updated_at=datetime('now')`,
      args: [student.id, record.date, record.topic, record.plus, record.minus, record.interesting],
    });
    onSaved(record);
  }
  return records.length;
}

router.post('/:classId/import', upload.single('file'), async (req: Request, res: Response) => {
  const tempPath = req.file?.path || '';
  try {
    const cls = await classById(req.params.classId);
    if (!cls) throw new Error('수업을 찾을 수 없습니다.');
    if (String(req.body.journalPrepared) !== 'true') {
      const settings = await readSettings(cls);
      if (settings.record_mode === 'excel') await syncExcelClass(cls, settings);
    }
    const folderPath = String(req.body.folderPath || '');
    const selectedDate = String(req.body.selectedDate || '');
    const allowDateFolders = req.body.allowDateFolders === true || req.body.allowDateFolders === 'true';
    if (!req.file && !folderPath) throw new Error('ZIP 파일 또는 폴더 경로가 필요합니다.');
    const entries = await entriesFromImportSource({ zipPath: req.file?.path, folderPath });
    const dateFolders = importDateFolders(entries);
    if (selectedDate && dateFolders.length && !allowDateFolders) {
      return res.status(409).json({
        code: 'DATE_FOLDERS_FOUND',
        error: `선택한 폴더 안에 날짜로 시작하는 폴더가 있습니다: ${dateFolders.join(', ')}`,
        dateFolders,
      });
    }
    const students = await queryAll<StudentRow>('SELECT id,student_num,name FROM class_students WHERE class_id=?', [cls.id]);
    const dateRows = await queryAll<{ id: number; activity_date: string }>("SELECT id,activity_date FROM activity_dates WHERE class_id=? AND source_mode!='excel_deleted'", [cls.id]);
    const dateMap = new Map(dateRows.map(row => [row.activity_date, row.id]));
    const includeEntry = (entry: { relativePath: string }, filename: string) => {
      if (filename.startsWith('_')) return false;
      const reflection = isReflectionImportPath(entry.relativePath);
      if (selectedDate) return !reflection;
      if (reflection) return path.extname(filename).toLowerCase() === '.csv';
      return !!activityDateFromPath(entry.relativePath);
    };
    const artifactPreflight = preflightArtifactImports(
      entries,
      students,
      (entry, filename) => includeEntry(entry, filename) && !isReflectionImportPath(entry.relativePath),
    );
    const targetKey = (studentId: number, dateId: number) => `${studentId}:${dateId}`;
    const preflightTargets = artifactPreflight.flatMap(item => {
      if (item.matches.length !== 1) return [];
      const activityDate = selectedDate || activityDateFromPath(item.path);
      const dateId = dateMap.get(activityDate);
      return dateId ? [{ ...item, student: item.matches[0], activityDate, dateId }] : [];
    });
    const targets = new Map(preflightTargets.map(item => [targetKey(item.student.id, item.dateId), item]));
    const existingRows = await queryAll<{ student_id: number; activity_date_id: number }>(
      `SELECT f.student_id,f.activity_date_id
       FROM activity_files f JOIN activity_dates d ON d.id=f.activity_date_id
       WHERE d.class_id=?`,
      [cls.id],
    );
    const existing = existingRows.filter(item => targets.has(targetKey(item.student_id, item.activity_date_id)));
    const existingCellKeys = new Set(existing.map(item => targetKey(item.student_id, item.activity_date_id)));
    const existingPolicy = parseBulkExistingPolicy(req.body.existingPolicy);
    if (existing.length && !existingPolicy) {
      const results = artifactPreflight.map(item => {
        if (item.matches.length === 0) return { path: item.path, filename: item.filename, status: 'unmatched', reason: '경로에서 학번·이름을 찾지 못했습니다.' };
        if (item.matches.length > 1) return { path: item.path, filename: item.filename, status: 'conflict', reason: `여러 학생과 일치: ${item.matches.map(student => `${student.student_num}${student.name}`).join(', ')}` };
        const student = item.matches[0];
        const activityDate = selectedDate || activityDateFromPath(item.path);
        const dateId = dateMap.get(activityDate);
        if (!dateId) return { path: item.path, filename: item.filename, status: 'date_missing', ...resultStudent(student), date: activityDate, reason: '날짜 칸 없음' };
        const count = existing.filter(existingItem => existingItem.student_id === student.id && existingItem.activity_date_id === dateId).length;
        return {
          path: item.path,
          filename: item.filename,
          status: count ? 'existing' : 'ready',
          ...resultStudent(student),
          date: activityDate,
          reason: count ? `해당 활동 칸에 기존 산출물 ${count}개가 있습니다.` : '등록할 수 있습니다.',
        };
      });
      return res.status(409).json({
        conflict: 'existing_artifacts',
        message: `기존 산출물이 있는 활동 칸 ${existingCellKeys.size}개가 발견되었습니다. 처리 방법을 선택하세요.`,
        total: artifactPreflight.length,
        existingTargetCount: existingCellKeys.size,
        existingArtifactCount: existing.length,
        readyCount: results.filter(item => item.status === 'ready').length,
        unmatchedCount: results.filter(item => item.status === 'unmatched').length,
        conflictCount: results.filter(item => item.status === 'conflict').length,
        dateMissingCount: results.filter(item => item.status === 'date_missing').length,
        results,
      });
    }
    type ActivityTarget =
      | { kind: 'reflection' }
      | { kind: 'artifact'; activityDate: string; dateId: number };
    let reflections = 0;
    const changedFiles = new Map<string, [number, number]>();
    const reflectionCells: Array<{ dateId: number; studentId: number; topic: string; plus_text: string; minus_text: string; interesting_text: string }> = [];
    let importDb: ActivityImportDb = getClient();
    const replacedCellKeys = new Set<string>();
    const newPaths: string[] = [];
    const importer = new ArtifactImportService<StudentRow, ActivityTarget>(students, {
      include: includeEntry,
      studentResult: resultStudent,
      resolve: async context => {
        if (isReflectionImportPath(context.path)) return { kind: 'read', target: { kind: 'reflection' } };
        const activityDate = selectedDate || activityDateFromPath(context.path);
        const dateId = dateMap.get(activityDate);
        if (!dateId) return { kind: 'result', result: { path: context.path, status: 'date_missing', ...resultStudent(context.student), date: activityDate, reason: '날짜 칸 없음' } };
        const cellHasExisting = existingCellKeys.has(targetKey(context.student.id, dateId));
        if (existingPolicy === 'skip' && cellHasExisting) {
          return { kind: 'result', result: { path: context.path, status: 'unchanged', ...resultStudent(context.student), date: activityDate, filename: context.filename, reason: '기존 산출물을 유지하고 새 파일을 건너뛰었습니다.' } };
        }
        return { kind: 'read', target: { kind: 'artifact', activityDate, dateId } };
      },
      store: async context => {
        if (context.target.kind === 'reflection') {
          const count = await importReflections(context.buffer, context.filename, context.student, importDb, record => {
            const dateId = dateMap.get(record.date);
            if (dateId) reflectionCells.push({ dateId, studentId: context.student.id, topic: record.topic,
              plus_text: record.plus, minus_text: record.minus, interesting_text: record.interesting });
          });
          reflections += count;
          return { path: context.path, status: 'reflection', ...resultStudent(context.student), reason: `${count}개 성찰 반영` };
        }
        const targetDir = path.join(ACTIVITY_DIR, String(cls.year), String(cls.semester), String(cls.grade), safeSegment(cls.subject), safeSegment(cls.room), context.target.activityDate);
        ensureDir(targetDir);
        const targetPath = path.join(targetDir, `${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${safeSegment(context.filename)}`);
        fs.writeFileSync(targetPath, context.buffer, { flag: 'wx' });
        const original = originalFilename(context.filename);
        const extension = path.extname(context.filename);
        const stem = path.basename(context.filename, extension);
        let filename = context.filename;
        try {
          for (let copy = 2; ; copy += 1) {
            const inserted = await importDb.execute({
              sql: `INSERT INTO activity_files(student_id,activity_date_id,filename,original_filename,filepath,mime_type,size)
               VALUES(?,?,?,?,?,?,?) ON CONFLICT(student_id,activity_date_id,filename) DO NOTHING`,
              args: [context.student.id, context.target.dateId, filename, original, toStoredPath(targetPath), mimeType(context.filename), context.buffer.length],
            });
            if (inserted.rowsAffected) break;
            filename = `${stem} (${copy})${extension}`;
          }
        } catch (error) {
          try { fs.unlinkSync(targetPath); } catch {}
          throw error;
        }
        if (existingPolicy === 'replace') newPaths.push(targetPath);
        changedFiles.set(targetKey(context.student.id, context.target.dateId), [context.student.id, context.target.dateId]);
        const replaced = replacedCellKeys.has(targetKey(context.student.id, context.target.dateId));
        return { path: context.path, status: replaced ? 'updated' : 'added', ...resultStudent(context.student), date: context.target.activityDate, filename };
      },
    });
    const movedFiles: Array<{ trashPath: string; originalFilepath: string }> = [];
    let imported;
    if (existingPolicy === 'replace') {
      const replacement = await getClient().transaction('write');
      importDb = replacement;
      try {
        const replacedPaths = new Set<string>();
        for (const [key, { student, dateId }] of targets) {
          const removed = await replacement.execute({
            sql: 'DELETE FROM activity_files WHERE student_id=? AND activity_date_id=? RETURNING filepath',
            args: [student.id, dateId],
          });
          if (removed.rows.length) {
            replacedCellKeys.add(key);
            changedFiles.set(key, [student.id, dateId]);
          }
          for (const row of removed.rows) replacedPaths.add(String(row.filepath));
        }
        imported = await importer.run(entries);
        const failed = imported.results.find(item => item.status === 'read_error');
        if (failed) throw new Error(failed.reason || '새 산출물 파일을 저장하지 못했습니다.');
        for (const filepath of replacedPaths) {
          const trashPath = moveFileToTrash(filepath, 'bulk-replaced-activity-artifacts');
          if (trashPath) movedFiles.push({ trashPath, originalFilepath: filepath });
        }
        await replacement.commit();
      } catch (error) {
        for (const newPath of newPaths) {
          try { if (fs.existsSync(newPath)) fs.unlinkSync(newPath); } catch {}
        }
        for (const moved of movedFiles.reverse()) {
          try { restoreTrashedFile(moved.trashPath, moved.originalFilepath); } catch {}
        }
        throw error;
      } finally {
        replacement.close();
      }
    } else {
      imported = await importer.run(entries);
    }
    const results: ArtifactImportResult[] = imported.results;
    const added = results.filter(result => result.status === 'added').length;
    const updated = results.filter(result => result.status === 'updated').length;
    const unchanged = results.filter(result => result.status === 'unchanged').length;
    const fileCells = await changedFileCells([...changedFiles.values()]);
    res.json({ fileCells, reflectionCells, message: '활동 기록 불러오기를 완료했습니다.', total: imported.total, added, updated, unchanged, reflections,
      studentCount: imported.matchedStudentIds.size, unmatchedCount: results.filter(r => r.status === 'unmatched').length,
      dateMissingCount: results.filter(r => r.status === 'date_missing').length,
      conflictCount: results.filter(r => r.status === 'conflict').length,
      errorCount: results.filter(r => r.status === 'read_error').length, results });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    if (tempPath) try { fs.unlinkSync(tempPath); } catch {}
  }
});

class MissingActivitySourceError extends Error {}

function checkSourceArtifacts(artifacts: ArtifactRow[], lessonNo: ActivityLessons) {
  const unavailable = artifacts.filter(artifact => {
    try {
      if (!artifact.filepath || !fs.statSync(artifact.filepath).isFile()) return true;
      fs.accessSync(artifact.filepath, fs.constants.R_OK);
      return false;
    } catch {
      return true;
    }
  });
  if (unavailable.length) {
    throw new MissingActivitySourceError(
      `${lessonNo}차시 산출물 원본을 찾거나 읽을 수 없어 AI 생성을 중단했습니다. 파일: ${unavailable.map(file => file.filename).join(', ')}`
    );
  }
}

function dailyPlans(plans: Map<number, LessonPlanRow>, lessons: ActivityLessons) {
  const rows = lessonNumbers(lessons).map(n => plans.get(n))
    .filter((row): row is LessonPlanRow => hasMaterials(row));
  const paths = [...new Set(rows.flatMap(planPaths))];
  return { rows, paths };
}

async function preflightActivitySources(
  cls: ClassRow, targets: ActivityTarget[], plans: Awaited<ReturnType<typeof activityGenerationPlans>>,
  llmSettings: LLMSettings,
) {
  const targetDates = new Set(targets.map(target => Number(target.activity_date_id)));
  const dates = await queryAll<{ id: number; lesson_no: ActivityLessons }>(
    "SELECT id,lesson_no FROM activity_dates WHERE class_id=? AND source_mode!='excel_deleted' ORDER BY activity_date", [cls.id]
  );
  const sources = new Map<number, { artifacts: ArtifactRow[]; lessonNo: ActivityLessons }>();
  const paths = new Map<string, string>();
  // Cache only within this request. An edited worksheet is re-read on the next run.
  const notebooks = new Map<string, string>();
  const { skipFirstMarkdownCell } = artifactIntroStripOptions(llmSettings);
  for (const date of dates) {
    if (!targetDates.has(date.id)) continue;
    const filenames = dailyPlans(plans, date.lesson_no).paths;
    if (!filenames.length) continue;
    for (const file of filenames) {
      if (!paths.has(file)) paths.set(file, lessonSourcePath(file));
      if (!paths.get(file)) {
        throw new MissingActivitySourceError(`${date.lesson_no}차시 원본 파일의 절대경로와 읽기 권한을 확인하세요. ${file}`);
      }
    }
    const artifacts: ArtifactRow[] = filenames.map((filename, index) => ({
      id: -(index + 1), filename: path.basename(filename), mime_type: mimeType(filename),
      filepath: paths.get(filename) || '',
    }));
    checkSourceArtifacts(artifacts, date.lesson_no);
    for (const artifact of artifacts) {
      if (path.extname(artifact.filename).toLowerCase() !== '.ipynb') continue;
      const { filepath } = artifact;
      if (!notebooks.has(filepath)) {
        try {
          const text = extractIpynbInputText(fs.readFileSync(filepath), { skipFirstMarkdownCell, showEmptyCode: true });
          if (!text) throw new Error('empty notebook');
          notebooks.set(filepath, text);
        } catch {
          throw new MissingActivitySourceError(`${date.lesson_no}차시 원본 노트북에서 내용을 읽을 수 없습니다. 파일: ${artifact.filename}`);
        }
      }
      artifact.referenceNotebookText = notebooks.get(filepath);
    }
    sources.set(date.id, { artifacts, lessonNo: date.lesson_no });
  }
  return sources;
}

function sanitizeStudentText(text: string, student: { student_num: number; name: string; personal_num?: string }): string {
  let result = text;
  for (const value of [String(student.student_num), student.name, String(student.personal_num || '')].filter(Boolean)) {
    result = result.split(value).join('[삭제]');
  }
  return result.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[이메일 삭제]');
}

function summaryFromResponse(text: string): string {
  const parsed = parseFirstJson<{ summary?: unknown }>(text, 'object');
  return String(parsed.summary || '').trim();
}

async function activityGenerationPlans(cls: ClassRow, settings: any) {
  const rows = await readPlanRows(cls, settings);
  const plans = new Map<number, LessonPlanRow>();
  for (const row of rows) if (!plans.has(row.lessonNo)) plans.set(row.lessonNo, row);
  return plans;
}

async function activityGenerationScope(cls: ClassRow, mode: 'date' | 'semester') {
  const settings = await planSettings(cls) || {};
  const plans = await activityGenerationPlans(cls, settings);
  const excludedDates = new Set<number>();
  if (mode === 'date') {
    const dates = await queryAll<{ id: number; lesson_no: ActivityLessons }>(
      "SELECT id,lesson_no FROM activity_dates WHERE class_id=? AND source_mode!='excel_deleted'", [cls.id]
    );
    for (const date of dates) if (!dailyPlans(plans, date.lesson_no).rows.length) excludedDates.add(date.id);
  }
  return { settings, plans, excludedDates };
}

const DAILY_ACTIVITY_INSTRUCTIONS = `[자료 구성 및 작성 지침]

공통 기준, 종류별 기준, 차시별 프롬프트, 수업 일지와 함께
차시별 수업 자료와 학생 산출물이 제공된다.

수업 자료는 그날 수업에서 다룬 자료의 목록이며, 각각 활동 종류가 표시되어 있다.
파일 이름(file_001.csv 등)은 앱이 바꿔 붙인 것으로 수업 자료와 학생 산출물의 번호가 서로 다를 수 있으므로, 어떤 파일인지는 내용으로 파악한다.
학생 산출물마다 대응하는 수업 자료를 찾아, 표시된 종류의 기준을 적용한다.
- 파일이 제공된 수업 자료는 파일 내용으로 대응하는 학생 산출물을 찾고, 그 내용과 견주어 쓴다.
- 파일을 제공하지 않은 수업 자료는 진도, 내용, 수업 일지로 대응하는 학생 산출물을 찾고, 학생 산출물만으로 쓴다.
한 수업 자료에 대응하는 학생 산출물이 여러 개이면 함께 보고 하나로 쓴다.
같은 수업 자료가 여러 차시에 나오면 하나로 보고 한 번만 쓴다.
기록할 활동은 수업 자료가 정한다. 학생 산출물에 다른 활동이 섞여 있으면 참고하지 않고, 기록에서 언급하지도 않는다.
대응하는 수업 자료와 비교하여 학생이 실제로 작성한 부분을 판단하고, 그 부분을 학생의 수행으로 쓴다. 문제를 해결한 코드와 답은 수업 자료와 같아도 학생의 수행이며, 비어 있는 부분은 수행하지 않은 것이다.

공통 기준과 종류별 기준을 따르고, 차시별 프롬프트가 이와 다르면 차시별 프롬프트를 따른다.
진도와 수업 일지는 그날의 활동을 파악하는 자료로 쓴다.`;

async function buildDailyActivityPrompt(
  classId: number, student: StudentRow & { personal_num?: string }, dateId: number,
  { settings, plans }: Awaited<ReturnType<typeof activityGenerationScope>>,
  originals: ArtifactRow[], llmSettings: LLMSettings,
) {
  const date = await queryOne<{ activity_date: string; lesson_no: ActivityLessons; progress: string; journal: string }>(
    "SELECT activity_date,lesson_no,progress,journal FROM activity_dates WHERE id=? AND class_id=? AND source_mode!='excel_deleted'",
    [dateId, classId],
  );
  if (!date) throw new Error('수업 날짜를 찾을 수 없습니다.');
  const { rows, paths } = dailyPlans(plans, date.lesson_no);
  if (!rows.length) throw new Error('지정된 수업 자료가 없는 차시입니다.');
  const parts = [
    DAILY_ACTIVITY_INSTRUCTIONS,
    `[공통 기준]\n${settings.common_prompt || DEFAULT_ACTIVITY_COMMON_PROMPT}`,
    ...activityKindPrompts(rows, settings),
    `[수업 날짜]\n${date.activity_date}`,
    `[진도]\n${date.progress || '미기록'}`,
    `[수업 일지]\n${date.journal || '미기록'}`,
  ];
  const files = await queryAll<ArtifactRow & { original_filename: string }>(
    `SELECT id,filename,original_filename,filepath,mime_type FROM activity_files
     WHERE student_id=? AND activity_date_id=? ORDER BY uploaded_at,id`,
    [student.id, dateId],
  );
  if (!files.length) throw new Error('학생 산출물이 없습니다.');
  checkSourceArtifacts(originals, date.lesson_no);
  const artifacts: Array<ArtifactRow | string> = [];
  const references = new Map<string, string>();
  for (const plan of rows) {
    artifacts.push([
      `[${plan.lessonNo}차시]`,
      `진도: ${plan.progress || '미기록'}`,
      `내용: ${plan.content || '미기록'}`,
      plan.prompt && `프롬프트: ${plan.prompt}`,
    ].filter(Boolean).join('\n'));
    for (const [index, material] of planMaterials(plan).entries()) {
      const label = `수업 자료 ${plan.lessonNo}-${index + 1}`;
      const header = `[${label}]\n종류: ${material.kinds.join(', ')}`;
      // Numbers are local to a lesson. Only real paths identify shared files across lessons.
      if (!material.hasFile) {
        artifacts.push(`${header}\n파일: 제공하지 않음`);
        continue;
      }
      const previous = references.get(material.key);
      if (previous) {
        artifacts.push(`${header}\n파일: [${previous}]와 같은 파일`);
        continue;
      }
      const original = originals[paths.indexOf(material.key)];
      if (!original || original.filepath !== material.key) throw new MissingActivitySourceError('수업 자료가 변경되었습니다. 새로고침 후 다시 요청하세요.');
      references.set(material.key, label);
      artifacts.push({ ...original, referenceOnly: true, promptHeader: `${header}\n파일: 아래 내용\n` });
    }
  }
  const submissions = files.map(file => ({
    ...file,
    executionFilename: path.extname(file.filename).toLowerCase() === '.csv'
      ? file.original_filename || undefined
      : undefined,
  }));
  const prompt = await prepareStudentPrompt({
    systemParts: parts, materials: artifacts, submissions, settings: llmSettings,
    task: ACTIVITY_REQUEST, sanitize: text => sanitizeStudentText(text, student),
  });
  checkSourceArtifacts(originals, date.lesson_no);
  return { prompt, fileIds: files.map(file => Number(file.id)) };
}

async function buildSemesterActivityPrompt(
  classId: number, studentId: number,
  { settings, plans }: Awaited<ReturnType<typeof activityGenerationScope>>,
): Promise<string[]> {
  const records = (await queryAll<{
    activity_date: string;
    lesson_no: ActivityLessons;
    progress: string;
    journal: string;
    summary: string;
    is_absent: number;
    observation: string;
    plus_text: string;
    minus_text: string;
    interesting_text: string;
  }>(
    `SELECT d.activity_date,d.lesson_no,d.progress,d.journal,COALESCE(s.summary,'') AS summary,
       COALESCE(o.is_absent,0) AS is_absent,COALESCE(o.note,'') AS observation,
       COALESCE(r.plus_text,'') AS plus_text,COALESCE(r.minus_text,'') AS minus_text,COALESCE(r.interesting_text,'') AS interesting_text
     FROM activity_dates d
     LEFT JOIN activity_summaries s ON s.activity_date_id=d.id AND s.student_id=?
     LEFT JOIN activity_observations o ON o.activity_date_id=d.id AND o.student_id=?
     LEFT JOIN activity_reflections r ON r.activity_date=d.activity_date AND r.student_id=?
     WHERE d.class_id=? AND d.source_mode!='excel_deleted' ORDER BY d.activity_date`,
    [studentId, studentId, studentId, classId],
  )).filter(row => dailyPlans(plans, row.lesson_no).rows.length > 0);
  if (!records.some(row => row.summary || row.observation || row.is_absent || row.plus_text || row.minus_text || row.interesting_text)) {
    throw new Error('종합할 활동 기록이 없습니다.');
  }

  const entries = records.map(row => [
    `${row.activity_date} ${row.lesson_no}차시 ${row.progress}`,
    `일지(수업 전체): ${row.journal || '미기록'}`,
    `활동: ${row.summary}`,
    `관찰: ${row.is_absent ? '결석' : row.observation}`,
    `성찰: Plus ${row.plus_text} / Minus ${row.minus_text} / Interesting ${row.interesting_text}`,
  ].join('\n'));
  return [
    `[지시]\n${settings.comprehensive_prompt || '학생의 학기 전체 활동 요약, 관찰, 성찰에서 반복되는 관심, 시도, 변화와 구체적 사실을 간결하게 종합한다. 학생 이름과 평가·점수는 쓰지 않는다.'}`,
    `[학기 활동 기록]\n${entries.join('\n\n')}`,
    '위 기록을 바탕으로 학기 활동 종합을 작성한다. 일지는 그날 수업 전체에서 다룬 내용과 범위를 이해하는 데 사용한다. 학생이 실제로 한 일은 해당 날짜의 활동·관찰·성찰에서 확인되는 사실로 쓴다. 활동 요약이 없는 날에는 관찰과 성찰을 일지 맥락에서 해석하되, 일지에 적힌 수업 내용만으로 학생의 수행이나 완료를 추정하지 않는다.',
  ];
}

router.post('/:classId/generate', async (req, res) => {
  let streamStarted = false;
  try {
    const cls = await classById(req.params.classId);
    if (!cls) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });
    const mode = req.body.mode === 'semester' ? 'semester' : 'date';
    const requestedTargets = Array.isArray(req.body.targets) ? req.body.targets : [];
    const generationScope = await activityGenerationScope(cls, mode);
    const { plans, excludedDates } = generationScope;
    const requested: ActivityTarget[] = mode === 'semester'
      ? requestedTargets.map((item: any) => ({ student_id: Number(item.studentId) }))
      : requestedTargets.length
        ? requestedTargets.map((item: any) => ({ student_id: Number(item.studentId), activity_date_id: Number(item.activityDateId) }))
        : [];
    const targets = requested.filter(target => !excludedDates.has(Number(target.activity_date_id)));
    if (!targets.length) return res.status(400).json({ error: '생성할 활동 기록 셀이 없습니다.' });
    const llmSettings = await getLLMSettings();
    const sources = mode === 'date'
      ? await preflightActivitySources(cls, targets, plans, llmSettings)
      : undefined;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    streamStarted = true;
    const sendEvent = (event: Record<string, unknown>) => res.write(`data: ${JSON.stringify(event)}\n\n`);
    const controller = new AbortController();
    req.on('aborted', () => controller.abort());
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    let completed = 0;
    for (const target of targets) {
      if (controller.signal.aborted) break;
      const student = await queryOne<any>('SELECT id,student_num,name,personal_num FROM class_students WHERE id=? AND class_id=?', [target.student_id, cls.id]);
      if (!student) continue;
      const activityDateId = mode === 'date' ? Number(target.activity_date_id) : 0;
      const domain = mode === 'semester' ? '__ACTIVITY_SEMESTER__' : String(activityDateId);
      try {
        let prompt: LLMPrompt;
        if (mode === 'semester') {
          const parts = await buildSemesterActivityPrompt(cls.id, student.id, generationScope);
          prompt = sanitizeStudentText(parts.join('\n\n---\n\n'), student);
        } else {
          ({ prompt } = await buildDailyActivityPrompt(
            cls.id, student, activityDateId, generationScope, sources?.get(activityDateId)?.artifacts || [], llmSettings,
          ));
        }
        const output = await callLLM(prompt, llmSettings, controller.signal, undefined, [], llmSettings.temperatures.recordsComments, undefined, {
          type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'], additionalProperties: false,
        }, mode === 'semester' ? 'activityComprehensive' : 'activity');
        const summary = summaryFromResponse(output);
        if (!summary) throw new Error('활동 기록 생성 결과가 비어 있습니다.');
        completed += 1;
        sendEvent({ type: 'progress', studentId: student.id, name: student.name, contentType: 'activity', domain, content: summary, completed, total: targets.length });
      } catch (error) {
        if (error instanceof MissingActivitySourceError) throw error;
        if (controller.signal.aborted) break;
        completed += 1;
        sendEvent({ type: 'error', studentId: student.id, name: student.name, contentType: 'activity', domain, error: error instanceof Error ? error.message : String(error), completed, total: targets.length });
      }
    }
    sendEvent({ type: 'done', completed, total: targets.length });
    res.end();
  } catch (error) {
    if (streamStarted) {
      res.write(`data: ${JSON.stringify({ type: 'fatal', error: error instanceof Error ? error.message : String(error) })}\n\n`);
      res.end();
    } else res.status(error instanceof MissingActivitySourceError ? 400 : 500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

router.post('/:classId/batch', async (req, res) => {
  let streamStarted = false;
  try {
    const cls = await classById(req.params.classId);
    if (!cls) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });
    const mode = req.body.mode === 'semester' ? 'semester' : 'date';
    const requestedTargets = Array.isArray(req.body.targets) ? req.body.targets : [];
    const generationScope = await activityGenerationScope(cls, mode);
    const { plans, excludedDates } = generationScope;
    const requested: ActivityTarget[] = mode === 'semester'
      ? requestedTargets.map((item: any) => ({ student_id: Number(item.studentId) }))
      : requestedTargets.length
        ? requestedTargets.map((item: any) => ({ student_id: Number(item.studentId), activity_date_id: Number(item.activityDateId) }))
        : await queryAll<ActivityTarget>(
            `SELECT DISTINCT f.student_id,f.activity_date_id FROM activity_files f
             JOIN class_students cs ON cs.id=f.student_id
             JOIN activity_dates d ON d.id=f.activity_date_id
             LEFT JOIN activity_summaries s ON s.student_id=f.student_id AND s.activity_date_id=f.activity_date_id
             WHERE cs.class_id=? AND d.source_mode!='excel_deleted' AND COALESCE(f.summarized_at,'')='' AND COALESCE(s.manually_edited,0)=0`,
            [cls.id]
          );
    const targets = requested.filter(target => !excludedDates.has(Number(target.activity_date_id)));
    if (!targets.length) return res.status(400).json({ error: '생성할 활동 기록 셀이 없습니다.' });
    const llmSettings = await getLLMSettings();
    const sources = mode === 'date'
      ? await preflightActivitySources(cls, targets, plans, llmSettings)
      : undefined;
    if (llmSettings.provider !== 'anthropic') return res.status(400).json({ error: '현재 선택한 AI 공급자는 배치 요청을 지원하지 않습니다.' });
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    streamStarted = true;
    const sendEvent = (event: Record<string, unknown>) => res.write(`data: ${JSON.stringify(event)}\n\n`);
    const requests: AnthropicBatchRequest[] = [];
    const requestMeta: any[] = [];
    const immediateUpdates: Array<{
      studentId: number;
      contentType: 'activity';
      domain: string;
      error: string;
      activityDateId?: number;
      mode: 'date' | 'semester';
    }> = [];
    for (const [index, target] of targets.entries()) {
      const student = await queryOne<any>('SELECT id,student_num,name,personal_num FROM class_students WHERE id=? AND class_id=?', [target.student_id, cls.id]);
      if (!student) {
        sendEvent({ type: 'preparing', completed: index + 1, total: targets.length, name: '학생 정보 없음' });
        continue;
      }
      const activityDateId = mode === 'date' ? Number(target.activity_date_id) : undefined;
      const resultDomain = mode === 'semester' ? '__ACTIVITY_SEMESTER__' : String(activityDateId || '');
      try {
        let prompt: LLMPrompt;
        let fileIds: number[] = [];
        if (mode === 'semester') {
          const parts = await buildSemesterActivityPrompt(cls.id, student.id, generationScope);
          prompt = sanitizeStudentText(parts.join('\n\n---\n\n'), student);
        } else {
          const dateId = Number(activityDateId);
          ({ prompt, fileIds } = await buildDailyActivityPrompt(
            cls.id, student, dateId, generationScope, sources?.get(dateId)?.artifacts || [], llmSettings,
          ));
        }
        const customId = `activity_${student.id}_${mode}_${activityDateId || 0}_${index}`;
        requests.push({ custom_id: customId, params: buildAnthropicMessageParams(prompt, llmSettings, [], llmSettings.temperatures.recordsComments, undefined, {
          type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'], additionalProperties: false,
        }, mode === 'semester' ? 'activityComprehensive' : 'activity') });
        requestMeta.push({ customId, studentId: student.id, studentName: student.name, activityDateId, fileIds, mode });
      } catch (error) {
        if (error instanceof MissingActivitySourceError) throw error;
        immediateUpdates.push({
          studentId: student.id,
          contentType: 'activity',
          domain: resultDomain,
          error: error instanceof Error ? error.message : String(error),
          activityDateId,
          mode,
        });
      }
      sendEvent({ type: 'preparing', completed: index + 1, total: targets.length, name: student.name });
    }
    let providerBatchId = `local_activity_${Date.now()}`;
    let status = 'in_progress';
    if (requests.length) {
      for (const { artifacts, lessonNo } of sources?.values() ?? []) checkSourceArtifacts(artifacts, lessonNo);
      const batch = await createAnthropicMessageBatch(llmSettings, requests);
      providerBatchId = batch.id;
      status = batch.processing_status || 'in_progress';
    }
    await execute(
      `INSERT INTO ai_batch_jobs(provider_batch_id,class_id,domain,content_type,status,request_count,metadata,updated_at)
       VALUES(?,?,?,'activity',?,?,?,datetime('now'))`,
      [providerBatchId, cls.id, mode === 'semester' ? '__ACTIVITY_SEMESTER__' : '__ACTIVITY__', status, targets.length, JSON.stringify({ requests: requestMeta, immediateUpdates })]
    );
    sendEvent({ type: 'submitted', ok: true, batchId: providerBatchId, status, requestCount: targets.length, immediateUpdates });
    res.end();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (streamStarted) {
      res.write(`data: ${JSON.stringify({ type: 'fatal', error: message })}\n\n`);
      res.end();
    } else {
      res.status(error instanceof MissingActivitySourceError ? 400 : 500).json({ error: message });
    }
  }
});

router.get('/:classId/pending', async (req, res) => {
  res.json(await queryAll<any>(
    `SELECT cs.id AS student_id,cs.student_num,cs.name,d.id AS activity_date_id,d.activity_date,d.lesson_no,d.progress,
       COUNT(f.id) AS pending_file_count,COALESCE(s.manually_edited,0) AS manually_edited
     FROM activity_files f JOIN class_students cs ON cs.id=f.student_id
     JOIN activity_dates d ON d.id=f.activity_date_id
     LEFT JOIN activity_summaries s ON s.student_id=cs.id AND s.activity_date_id=d.id
     WHERE cs.class_id=? AND d.source_mode!='excel_deleted' AND COALESCE(f.summarized_at,'')=''
     GROUP BY cs.id,d.id ORDER BY d.activity_date,cs.student_num`,
    [req.params.classId]
  ));
});

router.get('/:classId/semester-summaries', async (req, res) => {
  res.json(await queryAll<any>(
    `SELECT cs.id AS student_id,COALESCE(s.summary,'') AS summary FROM class_students cs
     LEFT JOIN activity_semester_summaries s ON s.student_id=cs.id WHERE cs.class_id=? ORDER BY cs.student_num`,
    [req.params.classId]
  ));
});

router.get('/files/:id', async (req, res) => {
  const file = await queryOne<{ filename: string; filepath: string; mime_type: string }>('SELECT filename,filepath,mime_type FROM activity_files WHERE id=?', [req.params.id]);
  if (!file) return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
  sendArtifactFile(res, file);
});

export default router;
