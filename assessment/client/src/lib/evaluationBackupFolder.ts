const legacyWorkbooks = ['백업.xlsx', '지필자료.xlsx'];
const maxFileBytes = 200 * 1024 * 1024;
const maxBackupBytes = 512 * 1024 * 1024;

export async function evaluationBackupFolder(files: File[]): Promise<File> {
  const selected = files.map(file => ({ file, path: file.webkitRelativePath.normalize('NFC') }));
  const workbooks = selected.filter(({ file }) => {
    const name = file.name.normalize('NFC');
    return legacyWorkbooks.includes(name) || (name.startsWith('평가영역관리_') && name.endsWith('.xlsx'));
  });
  if (workbooks.length !== 1) throw new Error('백업 엑셀이 한 개 들어 있는 폴더를 선택하세요.');

  const workbook = workbooks[0];
  const name = workbook.file.name.normalize('NFC');
  const parent = workbook.path.slice(0, workbook.path.lastIndexOf('/') + 1);
  const stem = name.slice(0, -'.xlsx'.length);
  const attachments = selected.flatMap(entry => {
    if (!entry.path.startsWith(parent)) return [];
    const relativePath = entry.path.slice(parent.length);
    const [folder, filename, nested] = relativePath.split('/');
    if (!folder || folder.startsWith('.') || !filename || !/^\d+-/.test(filename) || nested !== undefined) return [];
    return [{ path: relativePath, file: entry.file }];
  });
  const legacy = legacyWorkbooks.includes(name) || attachments.some(entry => entry.path.startsWith('첨부파일/'));
  const directory = legacy ? '' : stem + '/';
  const entries = [{ path: name, file: workbook.file }, ...attachments];
  if (entries.length > 2000 || entries.some(({ file }) => file.size > maxFileBytes) ||
      entries.reduce((size, { file }) => size + file.size, 0) > maxBackupBytes) {
    throw new Error('백업 폴더의 파일 수 또는 크기가 허용 범위를 초과합니다.');
  }
  if (new Set(entries.map(entry => entry.path)).size !== entries.length) {
    throw new Error('백업 폴더에 이름이 같은 파일이 있습니다.');
  }

  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const { path, file } of entries) zip.file(directory + path, file);
  const data = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  return new File([data], stem + '.zip', { type: 'application/zip' });
}
