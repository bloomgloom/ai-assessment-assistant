import { Request, Response, RequestHandler, Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import AdmZip from 'adm-zip';
import { load } from 'cheerio';
import { execute, queryAll, queryOne, transaction } from '../services/db';
import { ensureDir, EVALUATION_DOMAINS_DIR, moveFileToTrash, resolveStoredPath, toStoredPath } from '../services/storage';
import { decodeUploadFilename } from '../services/filename';
import { editItemSheet, itemLabels, readItemSheet } from '../services/writtenExam';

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
  const doc = (await documents(await scopeOf(req))).find(file => file.kind === kind);
  if (!doc) return res.sendStatus(404);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(doc.filename)}`);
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
  const list = await documents(await scopeOf(req));
  const zip = new AdmZip();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(list.map(({ kind, filename }) => ({ kind, filename })))));
  for (const file of list) zip.addFile(file.kind, fs.readFileSync(resolveStoredPath(file.filepath)));
  res.type('zip').send(zip.toBuffer());
}));

router.post('/restore', multer({ limits: { fileSize: 2 * limit + 65536 } }).single('file'), handle(async (req, res) => {
  const scope = await scopeOf(req);
  if (!req.file) throw new Error('지필 자료 백업 ZIP 파일을 선택하세요.');
  const zip = new AdmZip(req.file.buffer);
  const list = JSON.parse(checkedZipEntry(zip, 'manifest.json').toString('utf8'));
  if (!Array.isArray(list) || list.length > kinds.length) throw new Error('지필 자료 백업 형식이 올바르지 않습니다.');
  const replacements = new Map<Kind, Input | null>(kinds.map(kind => [kind, null]));
  for (const item of list) {
    const kind = kindOf(item?.kind);
    if (replacements.get(kind)) throw new Error('백업에 중복된 문서가 있습니다.');
    const input = { filename: item.filename, buffer: checkedZipEntry(zip, kind) };
    await validate(kind, input);
    replacements.set(kind, input);
  }
  await replaceDocuments(scope, replacements);
  res.json({ ok: true });
}));

router.use((error: unknown, _req: Request, res: import('express').Response, _next: import('express').NextFunction) => {
  res.status(400).json({ error: error instanceof Error ? error.message : '지필 자료 처리에 실패했습니다.' });
});

export default router;
