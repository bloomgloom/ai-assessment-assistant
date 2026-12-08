export interface TreeBackupFilenameOptions {
  year: number;
  semester: number;
  grade: number;
  subject: string;
  scope?: string;
  menu: '평가영역관리' | '활동기록관리' | '채점기록관리';
  extension?: string;
}

function safeFilenameSegment(value: unknown): string {
  return String(value ?? '')
    .normalize('NFC')
    .trim()
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/-+/g, '-')
    .replace(/^[. -]+|[. -]+$/g, '');
}

function compactAreaName(value: string): string {
  const characters = Array.from(safeFilenameSegment(value));
  if (characters.length <= 24) return characters.join('');
  const leading = characters.slice(0, 10).join('');
  const trailing = characters.slice(-9).join('');
  const first = characters[10] === ' ' ? leading : leading.replace(/ +\S+$/, '');
  const last = characters.at(-10) === ' ' ? trailing : trailing.replace(/^\S+ +/, '');
  return `${first.trimEnd()} ... ${last.trimStart()}`;
}

export function treeBackupFilename(options: TreeBackupFilenameOptions): string {
  const extension = safeFilenameSegment(options.extension || 'xlsx') || 'xlsx';
  return `${[
    options.menu,
    Math.trunc(options.year),
    Math.trunc(options.semester),
    Math.trunc(options.grade),
    safeFilenameSegment(options.subject),
    compactAreaName(options.scope ?? ''),
  ].filter(value => value !== '').join('_')}.${extension}`;
}

export function downloadFilename(disposition: string, fallback: string): string {
  const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plain = disposition.match(/filename="?([^";]+)"?/i);
  if (utf8) {
    try { return decodeURIComponent(utf8[1]); } catch { return utf8[1]; }
  }
  return plain?.[1] || fallback;
}
