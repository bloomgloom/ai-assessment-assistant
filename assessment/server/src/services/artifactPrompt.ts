import fs from 'fs';
import { extractHwpxText } from './hwpx';
import { imageFileToAttachment, pdfToRedactedJpegAttachments } from './visionArtifacts';
import { logOmittedImages, artifactExecutionFiles, buildNotebookExecutionEvidence, buildPythonFileExecutionEvidence, buildTabularDataEvidence, type EvidenceArtifact } from './artifactEvidence';
import { resolveStoredPath } from './storage';
import type { LLMImageAttachment, LLMSettings, StructuredPrompt } from './llm';

export interface ArtifactRow extends EvidenceArtifact {
  id: number;
  mime_type: string;
  promptHeader?: string;
  referenceOnly?: boolean;
  // Reference notebooks are prompt inputs only, never execution dependencies.
  referenceNotebookText?: string;
}

type ArtifactPrivacySettings = Pick<LLMSettings, 'artifactStripIntroBlocks' | 'pdfRedactionTopCm'>;

export function artifactIntroStripOptions(settings: ArtifactPrivacySettings) {
  return {
    skipFirstTableRow: settings.artifactStripIntroBlocks,
    skipFirstMarkdownCell: settings.artifactStripIntroBlocks,
  };
}

const FILE_REFERENCE_EXTENSIONS = [
  'csv', 'tsv', 'xlsx', 'xls', 'json', 'txt', 'md', 'ipynb', 'py', 'js', 'ts', 'html', 'css',
  'xml', 'sql', 'pkl', 'pickle', 'parquet', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'hwpx',
];
const FILE_REFERENCE_EXT_PATTERN = FILE_REFERENCE_EXTENSIONS.join('|');
const UNQUOTED_FILE_REFERENCE_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}_./\\\\'"\`"-])((?:\\.{1,2}[/\\\\])?(?:[^\\s'"\`<>(){}\\[\\],;:]+[/\\\\])*[^\\s'"\`<>(){}\\[\\],;:]+\\s*\\.(${FILE_REFERENCE_EXT_PATTERN}))(?![\\p{L}\\p{N}_./\\\\'"\`"-])`,
  'giu'
);
const QUOTED_TEXT_PATTERN = /(['"`])([^'"`\r\n]{0,300})\1/g;

export interface ArtifactPrivacyMapper {
  artifactName(artifact: ArtifactRow): string;
  sanitizeText(text: string): string;
}

export function createArtifactPrivacyMapper(artifacts: ArtifactRow[]): ArtifactPrivacyMapper {
  const mapping = new Map<string, string>();
  const anonymizedNames = new Set<string>();
  let nextFileIndex = 1;

  const anonymize = (rawReference: string): string => {
    const key = rawReference.normalize('NFC');
    if (anonymizedNames.has(key)) return key;
    const existing = mapping.get(key);
    if (existing) return existing;

    const ext = key.match(/\.([A-Za-z0-9]+)\s*$/)?.[1]?.toLowerCase();
    const anonymized = `file_${String(nextFileIndex).padStart(3, '0')}${ext ? `.${ext}` : ''}`;
    nextFileIndex += 1;
    mapping.set(key, anonymized);
    anonymizedNames.add(anonymized);
    return anonymized;
  };

  for (const artifact of artifacts) anonymize(artifact.filename);

  const executionReferences = new Map<string, string>();
  for (const [filename, artifact] of artifactExecutionFiles(artifacts)) {
    if (artifact.executionFilename) executionReferences.set(filename, anonymize(artifact.filename));
  }
  const anonymizeReference = (reference: string) => executionReferences.get(reference.normalize('NFC')) ?? anonymize(reference);

  const knownFilenameVariants = [...artifacts.map(artifact => artifact.filename), ...executionReferences.keys()]
    .flatMap(filename => [filename, filename.normalize('NFC'), filename.normalize('NFD')])
    .filter((filename, index, filenames) => filename && filenames.indexOf(filename) === index)
    .sort((left, right) => right.length - left.length);

  const replaceKnownFilenames = (text: string): string => {
    let sanitized = text;
    for (const filename of knownFilenameVariants) {
      sanitized = sanitized.split(filename).join(anonymizeReference(filename));
    }
    return sanitized;
  };

  return {
    artifactName(artifact: ArtifactRow): string {
      return anonymize(artifact.filename);
    },
    sanitizeText(text: string): string {
      return replaceKnownFilenames(text)
        .replace(QUOTED_TEXT_PATTERN, (_match, quote: string, content: string) => {
          const sanitizedContent = content.replace(UNQUOTED_FILE_REFERENCE_PATTERN, (_contentMatch, reference: string) => {
            return anonymizeReference(reference);
          });
          return `${quote}${sanitizedContent}${quote}`;
        })
        .replace(UNQUOTED_FILE_REFERENCE_PATTERN, (_match, reference: string) => {
          return anonymizeReference(reference);
        });
    },
  };
}

interface DecodedTextBuffer {
  text: string;
  encoding: string;
}

function decodeTextBufferWithEncoding(buffer: Buffer): DecodedTextBuffer {
  const encodings = ['utf-8', 'euc-kr', 'utf-16le'];
  for (const encoding of encodings) {
    try {
      const decoded = new TextDecoder(encoding, { fatal: encoding === 'utf-8' }).decode(buffer);
      if (!decoded.includes('\uFFFD')) return { text: decoded, encoding };
    } catch { /* try next encoding */ }
  }
  return { text: buffer.toString('utf8'), encoding: 'utf-8-fallback' };
}

function decodeTextBuffer(buffer: Buffer): string {
  return decodeTextBufferWithEncoding(buffer).text;
}

function normalizeNotebookSource(source: unknown): string {
  if (Array.isArray(source)) return source.join('');
  return typeof source === 'string' ? source : '';
}

export function extractIpynbInputText(buffer: Buffer, options: { skipFirstMarkdownCell?: boolean; showEmptyCode?: boolean } = {}): string {
  const notebook = JSON.parse(decodeTextBuffer(buffer)) as {
    cells?: { cell_type?: string; source?: unknown }[];
  };
  if (!Array.isArray(notebook.cells)) return '';

  const chunks: string[] = [];
  notebook.cells.forEach((cell, index) => {
    if (options.skipFirstMarkdownCell && index === 0 && cell.cell_type === 'markdown') {
      return;
    }
    const raw = normalizeNotebookSource(cell.source);
    const source = options.showEmptyCode && cell.cell_type === 'code' ? raw : raw.trim();
    if (!source.trim()) {
      if (options.showEmptyCode && cell.cell_type === 'code') chunks.push(`[Code Cell ${index + 1}]\n(비어 있음)`);
      return;
    }
    if (cell.cell_type === 'markdown') {
      chunks.push(`[Markdown Cell ${index + 1}]\n${source}`);
    } else if (cell.cell_type === 'code') {
      chunks.push(`[Code Cell ${index + 1}]\n\`\`\`python\n${source}\n\`\`\``);
    }
  });
  return chunks.join('\n\n');
}

function extractCsvInputText(buffer: Buffer): DecodedTextBuffer {
  const decoded = decodeTextBufferWithEncoding(buffer);
  return { ...decoded, text: decoded.text.trim() };
}

function stripLeadingCStyleBlockComment(code: string): string {
  return code.replace(/^(\uFEFF?\s*)\/\*[\s\S]*?\*\/[ \t]*(?:\r?\n)?/, '$1');
}

function stripLeadingPythonDocstring(code: string): string {
  return code.replace(/^(\uFEFF?\s*)("""|''')[\s\S]*?\2[ \t]*(?:\r?\n)?/, '$1');
}

function stripLeadingCodeIntroBlock(code: string, ext: string): string {
  if (ext === 'py') return stripLeadingPythonDocstring(code);

  const cStyleBlockCommentExts = new Set([
    'c', 'cpp', 'h', 'java', 'js', 'jsx', 'ts', 'tsx', 'css', 'sql',
  ]);
  if (cStyleBlockCommentExts.has(ext)) return stripLeadingCStyleBlockComment(code);

  return code;
}

interface ArtifactContext {
  dependencies: ArtifactRow[];
  privacy: ArtifactPrivacyMapper;
  image: (attachment: LLMImageAttachment, detail: string) => string;
}

export async function appendArtifactContents(
  parts: string[],
  entries: Array<ArtifactRow | string>,
  settings: ArtifactPrivacySettings,
  attachments: LLMImageAttachment[] = [],
  context?: ArtifactContext,
): Promise<boolean> {
  // Keep one privacy map and execution context across all prompt sections.
  const artifacts = entries.filter((entry): entry is ArtifactRow => typeof entry !== 'string');
  let hasContent = false;
  const privacyMapper = context?.privacy ?? createArtifactPrivacyMapper(artifacts);
  const introStripOptions = artifactIntroStripOptions(settings);
  const executionArtifacts = (context?.dependencies ?? artifacts)
    .filter(item => item.referenceNotebookText === undefined)
    .map(item => ({ ...item, filepath: resolveStoredPath(item.filepath) }));
  const codeExts: Record<string, string> = {
    py: 'python', js: 'javascript', ts: 'typescript', jsx: 'javascript', tsx: 'typescript',
    c: 'c', cpp: 'cpp', h: 'c', java: 'java', html: 'html', css: 'css', sql: 'sql', json: 'json',
  };

  let number = 0;
  for (const artifact of entries) {
    if (typeof artifact === 'string') {
      parts.push(artifact);
      continue;
    }
    number++;
    const ext = artifact.filename.split('.').pop()?.toLowerCase() || '';
    const filepath = resolveStoredPath(artifact.filepath);
    const resolvedArtifact = { ...artifact, filepath };
    const promptLabel = artifact.promptHeader ?? `[산출물 ${number}: ${privacyMapper.artifactName(artifact)}]`;
    if (ext === 'hwpx') {
      try {
        const text = privacyMapper.sanitizeText(
          await extractHwpxText(fs.readFileSync(filepath), {
            skipFirstTableRow: introStripOptions.skipFirstTableRow,
          })
        );
        if (text) {
          const note = introStripOptions.skipFirstTableRow
            ? 'HWPX XML 텍스트 추출: 첫 표 행 제외'
            : 'HWPX XML 텍스트 추출';
          parts.push(`${promptLabel}\n[${note}]\n${text}\n---`);
          hasContent = true;
        }
      } catch { /* skip */ }
    } else if (ext === 'ipynb') {
      try {
        const text = privacyMapper.sanitizeText(
          artifact.referenceNotebookText ?? extractIpynbInputText(fs.readFileSync(filepath), {
            skipFirstMarkdownCell: introStripOptions.skipFirstMarkdownCell,
            showEmptyCode: !!context,
          })
        );
        if (text) {
          const note = introStripOptions.skipFirstMarkdownCell
            ? 'Jupyter Notebook 입력 추출: 첫 마크다운 셀 및 실행 결과 제외'
            : 'Jupyter Notebook 입력 추출: 실행 결과 제외';
          parts.push(`${promptLabel}\n[${note}]\n${text}\n---`);
          hasContent = true;
        }
      } catch { /* skip */ }
      if (artifact.referenceNotebookText !== undefined) continue;
      const evidence = await buildNotebookExecutionEvidence(
        resolvedArtifact,
        executionArtifacts,
        privacyMapper.artifactName(artifact),
        { skipFirstMarkdownCell: introStripOptions.skipFirstMarkdownCell, ...(context && { structured: true }) },
      );
      let text: string;
      if (context) {
        logOmittedImages(promptLabel, evidence.omittedImages || []);
        const images = new Map(evidence.attachments.map(image => [image.filename, image]));
        text = evidence.text.split('\n').map(line => {
          const marker = /^\[image output\] (\S+) 첨부$/.exec(line);
          if (!marker) return privacyMapper.sanitizeText(line);
          const image = images.get(marker[1]);
          if (!image) return '';
          images.delete(marker[1]);
          return context.image(image, `Cell ${image.cell}, ${image.origin}`);
        }).join('\n');
      } else {
        text = privacyMapper.sanitizeText(evidence.text);
        attachments.push(...evidence.attachments);
      }
      if (text) {
        const executionLabel = artifact.promptHeader ? promptLabel.replace(/\]$/, ' 실행 결과]') : promptLabel;
        parts.push(`${executionLabel}\n${text}\n---`);
        hasContent = true;
      }
    } else if (['csv', 'tsv', 'xlsx', 'xls'].includes(ext)) {
      try {
        const text = privacyMapper.sanitizeText(await buildTabularDataEvidence(resolvedArtifact));
        if (text) {
          parts.push(`${promptLabel}\n${text}\n---`);
          hasContent = true;
        }
      } catch { /* skip */ }
    } else if (codeExts[ext]) {
      let code: string | null = null;
      try {
        const rawCode = fs.readFileSync(filepath, 'utf-8');
        code = privacyMapper.sanitizeText(
          settings.artifactStripIntroBlocks ? stripLeadingCodeIntroBlock(rawCode, ext) : rawCode
        );
      } catch { /* skip */ }
      if (code !== null) {
        let executionText = '';
        if (ext === 'py' && !artifact.referenceOnly) {
          const evidence = await buildPythonFileExecutionEvidence(
            resolvedArtifact,
            executionArtifacts,
            privacyMapper.artifactName(artifact),
          );
          executionText = `\n${privacyMapper.sanitizeText(evidence.text)}`;
        }
        parts.push(`${promptLabel}\n\`\`\`${codeExts[ext]}\n${code}\n\`\`\`${executionText}\n---`);
        hasContent = true;
      }
    } else if (artifact.mime_type === 'text/plain' || ext === 'txt') {
      try {
        let text: string;
        try {
          text = fs.readFileSync(filepath, 'utf-8');
        } catch {
          text = fs.readFileSync(filepath, 'utf16le');
        }
        text = privacyMapper.sanitizeText(text);
        parts.push(`${promptLabel}\n${text}\n---`);
        hasContent = true;
      } catch { /* skip */ }
    } else if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
      try {
        const image = imageFileToAttachment(filepath, privacyMapper.artifactName(artifact), ext);
        if (context) {
          parts.push(`${promptLabel}\n${context.image(image, '이미지')}`);
          hasContent = true;
          continue;
        }
        attachments.push(image);
        parts.push(`${promptLabel} (이미지 파일 첨부)\n---`);
        hasContent = true;
      } catch { /* skip */ }
    } else if (artifact.mime_type === 'application/pdf' || ext === 'pdf') {
      try {
        const topHeightCm = settings.artifactStripIntroBlocks ? settings.pdfRedactionTopCm : 0;
        const pdfAttachments = await pdfToRedactedJpegAttachments(
          filepath,
          privacyMapper.artifactName(artifact),
          topHeightCm,
        );
        if (context) {
          parts.push([promptLabel, ...pdfAttachments.map((image, i) => context.image(image, `PDF ${i + 1}쪽`))].join('\n'));
          hasContent ||= pdfAttachments.length > 0;
          continue;
        }
        attachments.push(...pdfAttachments);
        parts.push(`${promptLabel} (원본 PDF를 LLM 입력용 이미지 ${pdfAttachments.length}쪽으로 변환해 첨부${topHeightCm > 0 ? `, 첫 페이지 상단 ${topHeightCm}cm 제거` : ''})\n---`);
        if (pdfAttachments.length > 0) hasContent = true;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        throw new Error(`${promptLabel}의 PDF 이미지 변환에 실패했습니다. 채점을 중단했습니다. ${message}`);
      }
    }
  }

  return hasContent;
}

export const ACTIVITY_REQUEST = '위 학생 산출물을 보고, 작성 지침과 기준에 따라 [수업 자료]에 있는 활동의 기록을 작성하세요.';

export async function prepareStudentPrompt({
  systemParts, materials = [], submissions, settings, studentParts = [], task, sanitize = text => text,
}: {
  systemParts: string[];
  materials?: Array<ArtifactRow | string>;
  submissions: ArtifactRow[];
  settings: ArtifactPrivacySettings;
  studentParts?: string[];
  task: string;
  sanitize?: (value: string) => string;
}): Promise<StructuredPrompt> {
  const parts = [...systemParts];
  const originals = materials.filter((entry): entry is ArtifactRow => typeof entry !== 'string');
  const user: StructuredPrompt['user'] = [];
  let imageIndex = 0;
  const render = async (entries: Array<ArtifactRow | string>, dependencies: ArtifactRow[], privacy: ArtifactPrivacyMapper, student: boolean) => {
    for (const entry of entries) {
      if (typeof entry === 'string') { parts.push(entry); continue; }
      const body: string[] = [];
      const images: StructuredPrompt['user'] = [];
      const label = entry.promptHeader?.split('\n')[0].slice(1, -1) ?? '수업 자료';
      await appendArtifactContents(body, [entry], settings, [], {
        dependencies, privacy,
        image(image, detail) {
          const ext = image.mimeType === 'image/jpeg' ? 'jpg' : image.mimeType.split('/')[1];
          const filename = `file_${String(++imageIndex).padStart(3, '0')}.${ext}`;
          images.push(`${filename} (${label}, ${detail})`, { filename, mimeType: image.mimeType, data: image.data });
          return `[image output] ${filename} 첨부`;
        },
      });
      const text = body.join('\n\n---\n\n') || `${entry.promptHeader}\n(내용 없음)`;
      // Keep generated marker names independent of student-ID redaction.
      if (student) {
        const sanitized = text.split(/(\[image output\] file_\d+\.\w+ 첨부)/g)
          .map((part, index) => index % 2 ? part : sanitize(part)).join('');
        user.push(sanitized);
      } else parts.push(text);
      // Binary blocks are user content, including images referenced by lesson materials.
      user.push(...images);
    }
  };
  await render(materials, originals, createArtifactPrivacyMapper(originals), false);
  const system = parts.join(materials.length ? '\n\n---\n\n' : '\n\n');
  user.push(...studentParts);
  if (submissions.length) user.push('[학생 산출물 전체]');
  const dependencies = [...originals, ...submissions];
  const numbered = submissions.map((file, index) => ({ ...file, promptHeader: `[학생 산출물 ${index + 1}]` }));
  await render(numbered, dependencies, createArtifactPrivacyMapper(dependencies), true);
  user.push(task);
  return { system, user };
}

export type ArtifactPromptPreparation =
  | { ok: true; hasContent: boolean; attachments: LLMImageAttachment[] }
  | { ok: false; hasContent: false; attachments: LLMImageAttachment[]; error: string };

/**
 * Shared boundary for every LLM workflow that consumes student artifacts.
 * It keeps notebook/PDF execution failures out of provider requests while
 * returning one consistent error shape to scoring and activity workflows.
 */
export async function prepareArtifactPromptContents(
  parts: string[],
  entries: Array<ArtifactRow | string>,
  settings: ArtifactPrivacySettings,
): Promise<ArtifactPromptPreparation> {
  const attachments: LLMImageAttachment[] = [];
  try {
    const hasContent = await appendArtifactContents(parts, entries, settings, attachments);
    return { ok: true, hasContent, attachments };
  } catch (error) {
    return {
      ok: false,
      hasContent: false,
      attachments: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}


