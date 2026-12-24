import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'student-prompt-'));
process.env.APP_STORAGE_DIR = root;
const python = path.resolve(__dirname, '../../../python/.venv/bin/python3');
if (!process.env.ASSESSMENT_PYTHON && fs.existsSync(python)) process.env.ASSESSMENT_PYTHON = python;
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const imageCode = `from IPython.display import display, Image\nimport base64\ndisplay(Image(data=base64.b64decode('${png}'), format='png'))`;
const code = (source: string, count = 0) => ({
  cell_type: 'code', execution_count: null, source, metadata: {},
  outputs: Array.from({ length: count }, () => ({ output_type: 'display_data', data: { 'image/png': png }, metadata: {} })),
});

async function run() {
  const db = await import('./db');
  const llm = await import('./llm');
  const { prepareStudentPrompt, ACTIVITY_REQUEST } = await import('./artifactPrompt');
  const { default: router } = await import('../routes/activity');
  const { selectNotebookEvidence } = await import('./artifactEvidence');
  const offline = mock.method(globalThis, 'fetch', async () => { throw new Error('Network disabled'); });
  const instant: unknown[] = [];
  const capture: typeof llm.callLLM = async (prompt, settings, _signal, _log, images, temp, prefix, schema, task) => {
    instant.push(llm.buildAnthropicMessageParams(prompt, settings!, images, temp, prefix, schema, task));
    return '{"summary":"테스트"}';
  };
  const direct = mock.method(llm, 'callLLM', capture);
  const submit = mock.method(llm, 'createAnthropicMessageBatch', async (_cfg: import('./llm').LLMSettings, _items: import('./llm').AnthropicBatchRequest[]) =>
    ({ id: 'offline', processing_status: 'in_progress' }));
  try {
    await db.initDb();
    const { execute } = db;
    await execute("INSERT OR REPLACE INTO settings(key,value) VALUES('llm_model_anthropic','claude-sonnet-5-5')");
    await execute("INSERT INTO subject_plan_settings(year, semester, grade, subject, practice_prompt) VALUES(2099,1,2,'예시','작성한 코드와 실행 결과를 설명한다.')");
    await execute("INSERT INTO classes(id,year,semester,grade,subject,room) VALUES(1,2099,1,2,'예시','1')");
    await execute("INSERT INTO activity_dates(id,class_id,activity_date,lesson_no,progress,journal) VALUES(1,1,'2099-08-12',1,'데이터 분석','분석 결과를 시각화함')");
    const write = (name: string, content: string) => {
      const target = path.join(root, name);
      fs.writeFileSync(target, content);
      return target;
    };
    const notebook = (name: string, cells: unknown[]) => write(name, JSON.stringify({
      nbformat: 4, nbformat_minor: 4, metadata: { kernelspec: { display_name: 'Python', language: 'python', name: 'python3' } }, cells,
    }));
    const original = notebook('source.ipynb', [code('# reference'), code('')]);
    await execute("INSERT INTO lesson_plans(id,year,semester,grade,subject,lesson_no,practice_files,progress,content,prompt) VALUES('plan',2099,1,2,'예시',1,?,'자료 분석','그래프','과정 기록')", [original]);
    for (const id of [1, 2]) {
      await execute("INSERT INTO class_students(id,class_id,student_num,name) VALUES(?,1,?,?)", [id, 20100 + id, '가상학생' + id]);
    }
    const files = [
      notebook('first.ipynb', [code('  '), code('# comment only'), code(imageCode, 1), code(imageCode)]),
      notebook('second.ipynb', [code(imageCode, 2)]),
      write('unrelated.txt', 'unmatched submission'),
    ];
    const add = (id: number, file: string) => execute(
      'INSERT INTO activity_files(student_id,activity_date_id,filename,filepath) VALUES(?,1,?,?)', [id, path.basename(file), file]);
    for (const file of files) await add(1, file);
    await add(2, write('other.txt', 'second student'));
    // Invoke the handlers in memory. No server, HTTP client or provider is needed.
    for (const endpoint of ['generate', 'batch']) {
      const layer = router.stack.find(item => item.route?.path === '/:classId/' + endpoint)!;
      const handler = layer.route!.stack.at(-1)!.handle as Function;
      let events = '';
      const req = { params: { classId: '1' }, body: { mode: 'date', targets: [1, 2].map(studentId => ({ studentId, activityDateId: 1 })) }, on() {} };
      const res = { setHeader() {}, flushHeaders() {}, on() {}, end() {}, status() { return this; },
        write(data: string) { events += data; }, json(data: unknown) { throw Error(JSON.stringify(data)); } };
      await handler(req, res);
      assert.doesNotMatch(events, /"type":"(?:error|fatal)"/);
    }
    const requests = submit.mock.calls[0].arguments[1];
    assert.equal(requests.length, 2);
    assert.deepEqual(instant, requests.map(request => request.params));
    const [a,b] = JSON.parse(JSON.stringify(instant));
    assert.deepEqual(a.system, b.system);
    assert.deepEqual(a.messages.map((m: {role: string}) => m.role), ['user']);
    assert.equal(a.system.length, 1);
    assert.equal(a.model, 'claude-sonnet-5-5');
    assert.ok(a.system[0].text.includes('작성한 코드와 실행 결과를 설명한다.'));
    assert.deepEqual(a.system[0].cache_control, { type: 'ephemeral', ttl: '1h' });
    assert.match(a.system[0].text, /\[수업 자료 1-1\][\s\S]*# reference/);
    assert.doesNotMatch(a.system[0].text, /학생 산출물 전체|unmatched submission|second student|가상학생/);
    assert.deepEqual(a.output_config.format.schema, { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'], additionalProperties: false });
    const blocks = a.messages[0].content;
    assert.equal(a.messages[0].role, 'user');
    assert.equal(blocks[0].text, '[학생 산출물 전체]');
    assert.equal(blocks.at(-1).text, ACTIVITY_REQUEST);
    assert.equal(blocks.at(-2).text.includes('unmatched submission'), true);
    assert.equal(blocks[1].text.match(/\[Code Cell 1\]\n\(비어 있음\)/g)?.length, 3);
    assert.equal(blocks[1].text.match(/# comment only/g)?.length, 3);
    const labels: string[] = [];
    const markers: string[] = [];
    for (const [i, block] of blocks.entries()) {
      assert.ok(!block.cache_control);
      if (block.type === 'image') {
        assert.equal(blocks[i-1].type, 'text');
        labels.push(blocks[i-1].text);
        assert.equal(block.source.data, png);
      } else {
        for (const match of block.text.matchAll(/\[image output\] (\S+) 첨부/g)) markers.push(match[1]);
      }
    }
    assert.deepEqual(labels, [
      'file_001.png (학생 산출물 1, Cell 3, 저장된 출력)',
      'file_002.png (학생 산출물 1, Cell 4, 재실행 결과)',
      'file_003.png (학생 산출물 2, Cell 1, 저장된 출력)',
      'file_004.png (학생 산출물 2, Cell 1, 저장된 출력)',
    ]);
    assert.deepEqual(markers, labels.map(label => label.split(' ')[0]));
    assert.match(blocks[6].text, /^\[학생 산출물 2\]/);
    const selected = selectNotebookEvidence({ ok: true, saved: { cells: Array.from({length: 14}, (_, index) =>
      ({ index: index+1, cell_type: 'code', source: 'x'.repeat(3500), outputs: [{type:'image',filename: String(index)}] })) } }, () => png);
    assert.equal(selected.attachments.length, 12);
    assert.equal(selected.omittedImages.length, 2);
    assert.equal(selected.text.match(/\[image output\]/g)?.length, 12);
    const settings = await llm.getLLMSettings();
    const scoring = await prepareStudentPrompt({ systemParts: ['[채점 기준]'], studentParts:['학생별 점수'], task:'채점 요청', settings,
      submissions: files.map((filepath,id) => ({id, filepath, filename: path.basename(filepath), mime_type: ''})) });
    assert.equal(scoring.system, '[채점 기준]');
    assert.equal(scoring.user[0], '학생별 점수');
    assert.equal(scoring.user.at(-1), '채점 요청');
    const input = direct.mock.calls[0].arguments[0];
    assert.ok(typeof input !== 'string');
    assert.deepEqual(scoring.user.slice(1,-1), input.user.slice(0,-1));
    const { logOmittedImages, buildNotebookExecutionEvidence } = await import('./artifactEvidence');
    logOmittedImages('[학생 산출물 1]', selected.omittedImages);
    assert.match(fs.readFileSync(path.join(root, 'logs', 'artifact-images.log'), 'utf8'), /Cell 14: image limit 12/);
    const fallback = await buildNotebookExecutionEvidence(
      { filename: 'missing.ipynb', filepath: files[0] }, [], 'file_001.ipynb', { structured: true });
    assert.equal(fallback.executionSucceeded, false);
    assert.equal(fallback.attachments.length, 1);
    assert.match(fallback.text, /\[Code Cell 1\]\n\(비어 있음\)/);
    const legacy = llm.buildAnthropicMessageParams('other feature', settings) as any;
    assert.equal(legacy.system[0].text, 'other feature');
    assert.equal(legacy.messages[0].content[0].text, '응답을 생성하세요.');
    assert.equal(offline.mock.callCount(), 0);
    if (process.env.PROMPT_SAMPLE_DIR) {
      for (const [name, value] of [['instant', a], ['batch', {requests}]]) {
        fs.writeFileSync(path.join(process.env.PROMPT_SAMPLE_DIR, name + '.json'), JSON.stringify(value, null, 2));
      }
    }
    console.log('Verified immediate and batch payloads, shared scoring, stable system, image labels/order/limit, empty and comment cells. HTTP calls: 0');
  } finally {
    mock.restoreAll();
    db.closeDb();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
