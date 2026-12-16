import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { backupItemKey, recordKey, validateRecordIds } from './recordIds';

const makeItem = () => ({
  type: '항목', title: '기록', extensions: JSON.stringify({ recordId: 'rec_' + randomUUID() }),
});
const first = makeItem();
const second = makeItem();
const renamed = { ...first, title: '탐구 활동' };
validateRecordIds([second, renamed]);
const data = { [recordKey(first)]: '원본', [recordKey(second)]: '추가' };
assert.deepEqual([second, renamed].map(item => data[recordKey(item)]), ['추가', '원본']);
assert.equal(data[recordKey(makeItem())], undefined);
assert.throws(() => validateRecordIds([first, renamed]), /중복/);
for (const extensions of ['', '{}', 'bad', '{"recordId":"기록"}']) {
  assert.throws(() => validateRecordIds([{ ...first, extensions }]), /ID/);
}
assert.equal(backupItemKey('comments', 'D', '다른 이름', recordKey(first)), recordKey(first));
assert.equal(backupItemKey('comments', 'D', '기록', 'rec_default'), 'rec_default');
assert.throws(() => backupItemKey('comments', 'D', '기록', ''), /ID/);
assert.throws(() => backupItemKey('comments', 'D', recordKey(first), ''), /ID/);
assert.equal(backupItemKey('comments', 'D', '__llmError', ''), '__llmError');
assert.equal(backupItemKey('comments', '__SUBJECT_COMPREHENSIVE__', 'text', ''), 'text');
assert.equal(backupItemKey('scoring', 'D', '점수', ''), '점수');
