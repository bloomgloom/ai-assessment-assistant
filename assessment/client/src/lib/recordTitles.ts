export function newRecordExtensions(id = 'rec_' + crypto.randomUUID()) {
  return JSON.stringify({ recordId: id });
}

export function recordColumns(items: Array<{ type: string; title: string; extensions: string }>) {
  const records = items.filter(item => item.type === '항목');
  if (!records.length) return [{ title: '기록', key: 'rec_default' }];
  return records.flatMap((item, i) => {
    const title = item.title?.trim() || (records.length === 1 ? '기록' : `기록 ${i + 1}`);
    let key: string | undefined;
    try { key = JSON.parse(item.extensions)?.recordId; } catch { return []; }
    return typeof key === 'string' && key.startsWith('rec_') ? [{ title, key }] : [];
  });
}
