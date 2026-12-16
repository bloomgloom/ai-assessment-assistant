export function isRecordId(value: unknown): value is string {
  return typeof value === 'string' && /^rec_(default|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(value);
}

export function recordKey(item: { extensions: string }): string {
  let id: unknown;
  try { id = JSON.parse(item.extensions)?.recordId; } catch { /* 아래에서 검증 */ }
  if (!isRecordId(id)) throw new Error('기록 항목 ID가 없거나 올바르지 않습니다.');
  return id;
}

export function validateRecordIds(items: Array<{ type: string; extensions: string }>) {
  const seen = new Set<string>();
  for (const item of items) {
    if (item.type !== '항목') continue;
    const id = recordKey(item);
    if (seen.has(id)) throw new Error('기록 항목 ID가 중복되었습니다.');
    seen.add(id);
  }
}

export function isDomainRecord(type: string, domain: string) {
  return type === 'comments' && domain !== '__SUBJECT_COMPREHENSIVE__';
}

export function backupItemKey(type: string, domain: string, label: string, id: string) {
  if (!isDomainRecord(type, domain)) return label;
  if (isRecordId(id)) return id;
  if (!id && label.startsWith('__')) return label;
  throw new Error('기록 항목 ID가 없거나 올바르지 않아 복원할 수 없습니다.');
}
