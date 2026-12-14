import { Request, Response, RequestHandler, Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import AdmZip from 'adm-zip';
import ExcelJS from 'exceljs';
import { load } from 'cheerio';
import { execute, queryAll, queryOne, transaction } from '../services/db';
import { ensureDir, EVALUATION_DOMAINS_DIR, moveFileToTrash, resolveStoredPath, toStoredPath } from '../services/storage';
import { decodeUploadFilename } from '../services/filename';
import { editItemSheet, itemLabels, readItemSheet } from '../services/writtenExam';
import { attachmentEntry, backupSheet, evaluationBackupPaths, evaluationWorkbookEntry, isBackupAttachment, loadBackupWorkbook, openBackupZip, readBackupSheet, sendBackup } from '../services/backupWorkbook';
import { treeBackupFilename } from '../services/backupFilename';

const router = Router();
const limit = 60 * 1024 * 1024;
const upload = multer({ limits: { fileSize: limit } });
const storage = path.join(EVALUATION_DOMAINS_DIR, 'written-exams');
const where = 'year=? AND semester=? AND grade=? AND subject=? AND domain_name=?';
type Scope = [number, number, number, string, string];
type Kind = 'items' | 'paper';
type Document = { kind: Kind; filename: string; filepath: string };
type Input = { filename: string; buffer: Buffer };
const kinds: Kind[] = ['items', 'paper'];
const itemsTab = '문항정보표';
const paperTab = '원안지 관리';

function handle(run: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return (req, res, next) => { void run(req, res).catch(next); };
}

function kindOf(value: string): Kind {
  if (value !== 'items' && value !== 'paper') throw new Error('문서 유형을 확인하세요.');
  return value;
}

async function scopeOf(req: Request): Promise<Scope> {
  const scope: Scope = [
    Number(req.query.year), Number(req.query.semester), Number(req.query.grade),
    String(req.query.subject || ''), String(req.query.domain || ''),
  ];
  if (!await queryOne(`SELECT id FROM subject_domains WHERE year=? AND semester=? AND grade=? AND subject=? AND name=? AND eval_type='지필'`, scope)) {
    throw new Error('평가 영역 관리에서 지필 영역을 찾을 수 없습니다.');
  }
  return scope;
}

const documents = (scope: Scope) => queryAll<Document>(`SELECT kind, filename, filepath FROM written_exam_documents WHERE ${where}`, scope);

function checkedZipEntry(zip: AdmZip, name: string) {
  const entry = zip.getEntry(name);
  if (!entry || entry.header.size > limit) throw new Error('문서 또는 백업 파일의 항목을 읽을 수 없습니다.');
  return entry.getData();
}

async function validate(kind: Kind, input: Input) {
  if (typeof input.filename !== 'string' || path.basename(input.filename) !== input.filename
    || /[\\\x00-\x1f]/.test(input.filename) || !input.buffer.length) throw new Error('파일 이름 또는 내용이 올바르지 않습니다.');
  const ext = path.extname(input.filename).toLowerCase();
  if (kind === 'items') {
    if (ext !== '.xlsx') throw new Error('문항정보표는 XLSX 파일을 선택하세요.');
    await readItemSheet(input.buffer);
  } else if (ext === '.pdf') {
    if (!input.buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('PDF 파일을 읽을 수 없습니다.');
  } else if (ext === '.docx' || ext === '.hwpx') {
    const zip = new AdmZip(input.buffer);
    if (ext === '.docx') checkedZipEntry(zip, 'word/document.xml');
    else if (!zip.getEntries().some(entry => /^Contents\/section\d+\.xml$/i.test(entry.entryName))) throw new Error('HWPX 본문을 찾을 수 없습니다.');
  } else {
    throw new Error('원안지는 HWPX, DOCX, PDF 파일을 선택하세요.');
  }
}

async function replaceDocuments(scope: Scope, replacements: Map<Kind, Input | null>, expectedItems?: string) {
  const staged = new Map<Kind, Document | null>();
  const retired: string[] = [];
  try {
    ensureDir(storage);
    for (const [kind, input] of replacements) {
      if (!input) {
        staged.set(kind, null);
        continue;
      }
      const target = path.join(storage, randomUUID() + path.extname(input.filename).toLowerCase());
      fs.writeFileSync(target, input.buffer, { flag: 'wx' });
      staged.set(kind, { kind, filename: input.filename, filepath: toStoredPath(target) });
    }
    await transaction(async () => {
      const previous = await documents(scope);
      if (expectedItems && previous.find(doc => doc.kind === 'items')?.filepath !== expectedItems) {
        throw new Error('문항정보표가 변경되었습니다. 다시 불러온 뒤 수정하세요.');
      }
      for (const [kind, next] of staged) {
        const old = previous.find(item => item.kind === kind);
        if (old) retired.push(old.filepath);
        await execute(`DELETE FROM written_exam_documents WHERE ${where} AND kind=?`, [...scope, kind]);
        if (next) {
          await execute('INSERT INTO written_exam_documents(year,semester,grade,subject,domain_name,kind,filename,filepath) VALUES(?,?,?,?,?,?,?,?)',
            [...scope, kind, next.filename, next.filepath]);
        }
      }
    });
  } catch (error) {
    for (const file of staged.values()) {
      if (file) try { fs.unlinkSync(resolveStoredPath(file.filepath)); } catch { /* retain original error */ }
    }
    throw error;
  }
  for (const file of retired) {
    try { moveFileToTrash(file, 'written-exam-documents'); } catch { /* replacement is already stored */ }
  }
}

router.get('/', handle(async (req, res) => {
  const list = await documents(await scopeOf(req));
  const items = list.find(file => file.kind === 'items');
  const paper = list.find(file => file.kind === 'paper');
  res.json({
    items: items ? { filename: items.filename, revision: path.basename(items.filepath), rows: await readItemSheet(fs.readFileSync(resolveStoredPath(items.filepath))) } : null,
    paper: paper ? { filename: paper.filename, revision: path.basename(paper.filepath) } : null,
    labels: itemLabels,
  });
}));

router.post('/file/:kind', upload.single('file'), handle(async (req, res) => {
  const scope = await scopeOf(req);
  const kind = kindOf(req.params.kind);
  if (!req.file) throw new Error('업로드할 파일을 선택하세요.');
  const input = { filename: decodeUploadFilename(req.file.originalname), buffer: req.file.buffer };
  await validate(kind, input);
  await replaceDocuments(scope, new Map([[kind, input]]));
  res.json({ ok: true });
}));

router.put('/items', handle(async (req, res) => {
  const scope = await scopeOf(req);
  const doc = (await documents(scope)).find(file => file.kind === 'items');
  if (!doc || req.body?.revision !== path.basename(doc.filepath)) throw new Error('문항정보표를 다시 불러오세요.');
  const original = fs.readFileSync(resolveStoredPath(doc.filepath));
  const edited = await editItemSheet(original, req.body.rows, req.body.deletedRows);
  if (edited !== original) await replaceDocuments(scope, new Map([['items', { filename: doc.filename, buffer: edited }]]), doc.filepath);
  res.json({ ok: true });
}));

router.get('/file/:kind', handle(async (req, res) => {
  const kind = kindOf(req.params.kind);
  const scope = await scopeOf(req);
  const doc = (await documents(scope)).find(file => file.kind === kind);
  if (!doc) return res.sendStatus(404);
  const [year, semester, grade, subject, domain] = scope;
  const filename = req.query.download
    ? treeBackupFilename({
      year, semester, grade, subject, scope: domain, menu: '평가영역관리',
      extension: path.extname(doc.filename).slice(1),
    })
    : doc.filename;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()]/g, escape)}`);
  res.sendFile(resolveStoredPath(doc.filepath));
}));

router.get('/docx', handle(async (req, res) => {
  const doc = (await documents(await scopeOf(req))).find(file => file.kind === 'paper');
  if (!doc || !doc.filename.toLowerCase().endsWith('.docx')) return res.sendStatus(404);
  const zip = new AdmZip(resolveStoredPath(doc.filepath));
  const xml = checkedZipEntry(zip, 'word/document.xml').toString('utf8');
  const $ = load(xml, { xmlMode: true });
  const images = new Map<string, string>();
  if (zip.getEntry('word/_rels/document.xml.rels')) {
    const rels = load(checkedZipEntry(zip, 'word/_rels/document.xml.rels').toString('utf8'), { xmlMode: true });
    let total = 0;
    for (const node of rels('Relationship').toArray()) {
      const relation = rels(node);
      const id = relation.attr('Id');
      const target = relation.attr('Target');
      if (!id || !target || relation.attr('TargetMode') === 'External') continue;
      const name = path.posix.normalize(path.posix.join('word', target));
      const ext = path.extname(name).toLowerCase();
      if (!name.startsWith('word/media/') || !['.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(ext)) continue;
      const entry = zip.getEntry(name);
      if (!entry || entry.header.size > 12 * 1024 * 1024 || total + entry.header.size > 24 * 1024 * 1024) continue;
      const buffer = entry.getData();
      total += buffer.length;
      images.set(id, `data:image/${ext === '.jpg' ? 'jpeg' : ext.slice(1)};base64,${buffer.toString('base64')}`);
    }
  }
  const paragraph = (el: ReturnType<typeof $>) =>
    el.find('w\\:t,w\\:br,w\\:tab,a\\:blip').toArray().flatMap<{ text: string } | { image: string }>(child => {
      const item = $(child);
      if (item.is('a\\:blip')) {
        const image = images.get(item.attr('r:embed') || '');
        return image ? [{ image }] : [];
      }
      return [{ text: item.is('w\\:br') ? '\n' : item.is('w\\:tab') ? '\t' : item.text() }];
    });
  const body = $('w\\:body').children().toArray();
  res.json(body.flatMap<{ paragraph: ReturnType<typeof paragraph> } | { table: ReturnType<typeof paragraph>[][] }>(node => {
    const el = $(node);
    if (el.is('w\\:p')) return [{ paragraph: paragraph(el) }];
    if (el.is('w\\:tbl')) {
      return [{ table: el.children('w\\:tr').toArray().map(row => $(row).children('w\\:tc').toArray().map(cell => paragraph($(cell)))) }];
    }
    return [];
  }));
}));

router.get('/backup', handle(async (req, res) => {
  const scope = await scopeOf(req);
  const [year, semester, grade, subject, domain] = scope;
  const paths = evaluationBackupPaths({ year, semester, grade, subject, scope: domain });
  const list = await documents(scope);
  const zip = new AdmZip();
  const workbook = new ExcelJS.Workbook();
  const items = list.find(file => file.kind === 'items');
  const paper = list.find(file => file.kind === 'paper');
  const itemEntry = items ? attachmentEntry(paths.directory, itemsTab, 1, items.filename) : '';
  const paperEntry = paper ? attachmentEntry(paths.directory, paperTab, 2, paper.filename) : '';
  backupSheet(workbook, '기본정보', ['형식', '학년도', '학기', '학년', '과목', '영역', '문항정보표 파일명', '문항정보표 ZIP 파일명'],
    [[1, ...scope, items?.filename ?? '', itemEntry]]);
  const itemBuffer = items ? fs.readFileSync(resolveStoredPath(items.filepath)) : undefined;
  const rows = itemBuffer ? await readItemSheet(itemBuffer) : [];
  backupSheet(workbook, itemsTab, ['원본 행 번호', ...itemLabels], rows.map(row => [row.row, ...row.cells]));
  backupSheet(workbook, paperTab, ['파일명', 'ZIP 파일명'], paper ? [[paper.filename, paperEntry]] : []);
  if (itemBuffer) zip.addFile(itemEntry, itemBuffer);
  if (paper) zip.addFile(paperEntry, fs.readFileSync(resolveStoredPath(paper.filepath)));
  zip.addFile(paths.workbookEntry, Buffer.from(await workbook.xlsx.writeBuffer()));
  sendBackup(res, paths.zipName, zip.toBuffer(), true);
}));

router.post('/restore', multer({ limits: { fileSize: 3 * limit } }).single('file'), handle(async (req, res) => {
  const scope = await scopeOf(req);
  if (!req.file) throw new Error('지필 자료 백업 ZIP 파일을 선택하세요.');
  const entries = openBackupZip(req.file.buffer);
  const read = (name: string) => {
    const entry = entries.get(name.normalize('NFC'));
    if (!entry) throw new Error(`백업에 파일이 없습니다: ${name}`);
    const buffer = entry();
    if (buffer.length > limit) throw new Error('문서의 최대 크기를 초과했습니다.');
    return buffer;
  };
  const workbookEntry = evaluationWorkbookEntry(entries, '지필자료.xlsx');
  if (!workbookEntry) throw new Error('ZIP에 평가영역관리 백업 엑셀이 없습니다.');
  const workbookBuffer = workbookEntry.read();
  if (workbookBuffer.length > limit) throw new Error('문서의 최대 크기를 초과했습니다.');
  const workbook = await loadBackupWorkbook(workbookBuffer);
  const metadata = readBackupSheet(workbook, '기본정보', ['형식', '학년도', '학기', '학년', '과목', '영역', '문항정보표 파일명', '문항정보표 ZIP 파일명']);
  if (metadata.length !== 1 || Number(metadata[0][0]) !== 1 || !scope.every((value, i) => String(value) === String(metadata[0][i + 1]))) {
    throw new Error('백업에 기록된 과목 또는 영역과 현재 선택이 일치하지 않습니다.');
  }
  const itemRows = readBackupSheet(workbook, itemsTab, ['원본 행 번호', ...itemLabels]);
  const paperRows = readBackupSheet(workbook, paperTab, ['파일명', 'ZIP 파일명']);
  if (paperRows.length > 1) throw new Error('원안지 관리 시트에 중복된 문서가 있습니다.');
  const replacements = new Map<Kind, Input | null>(kinds.map(kind => [kind, null]));
  const [, , , , , , itemName, itemEntry] = metadata[0];
  if (itemName || itemEntry || itemRows.length) {
    if (!itemName || !isBackupAttachment(String(itemEntry).normalize('NFC'), workbookEntry.directory, itemsTab)) throw new Error('문항정보표 원본의 파일명을 확인하세요.');
    const original = read(String(itemEntry));
    const originalRows = await readItemSheet(original);
    const edits = itemRows.map(([row, ...cells]) => ({ row: Number(row), cells: cells.map(String) }));
    const retained = new Set(edits.map(row => row.row));
    const deleted = originalRows.filter(row => !retained.has(row.row)).map(row => row.row);
    const buffer = await editItemSheet(original, edits, deleted);
    const input = { filename: String(itemName), buffer };
    await validate('items', input);
    replacements.set('items', input);
  }
  if (paperRows.length) {
    const [filename, entry] = paperRows[0].map(String);
    if (!filename || !isBackupAttachment(entry.normalize('NFC'), workbookEntry.directory, paperTab) ||
        entry.normalize('NFC') === String(itemEntry).normalize('NFC')) throw new Error('원안지의 파일명을 확인하세요.');
    const input = { filename, buffer: read(entry) };
    await validate('paper', input);
    replacements.set('paper', input);
  }
  await replaceDocuments(scope, replacements);
  res.json({ ok: true });
}));

router.use((error: unknown, _req: Request, res: import('express').Response, _next: import('express').NextFunction) => {
  res.status(400).json({ error: error instanceof Error ? error.message : '지필 자료 처리에 실패했습니다.' });
});

export default router;
