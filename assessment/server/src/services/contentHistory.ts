import type { Client } from '@libsql/client';

type Row = 'OLD' | 'NEW';

const sources = [
  {
    table: 'generated_content',
    kind: (row: Row) => `${row}.content_type`,
    scope: (row: Row) => `${row}.domain`,
    eligible: (row: Row) => `${row}.content_type IN ('comments', 'spellcheck')`,
    snapshot: (row: Row) => `NULLIF(CASE WHEN json_valid(${row}.content) THEN (
      SELECT json_group_object(key, value) FROM (
        SELECT key, value FROM json_each(${row}.content)
        WHERE substr(key, 1, 2) != '__' AND COALESCE(CAST(value AS TEXT), '') != ''
        ORDER BY key
      )
    ) ELSE ${textSnapshot(`${row}.content`)} END, '{}')`,
  },
  {
    table: 'activity_summaries',
    kind: () => "'activity'",
    scope: (row: Row) => `CAST(${row}.activity_date_id AS TEXT)`,
    snapshot: (row: Row) => textSnapshot(`${row}.summary`),
  },
  {
    table: 'activity_semester_summaries',
    kind: () => "'activity-comprehensive'",
    scope: () => "''",
    snapshot: (row: Row) => textSnapshot(`${row}.summary`),
  },
  {
    table: 'activity_observations',
    kind: () => "'observation'",
    scope: (row: Row) => `CAST(${row}.activity_date_id AS TEXT)`,
    snapshot: (row: Row) => textSnapshot(`CASE WHEN ${row}.is_absent = 0 THEN ${row}.note
      WHEN ${row}.note = '' THEN '결석' ELSE '결석' || char(10) || ${row}.note END`),
  },
  {
    table: 'activity_reflections',
    kind: () => "'reflection'",
    scope: (row: Row) => `${row}.activity_date`,
    snapshot: (row: Row) => textSnapshot(`rtrim(
      CASE WHEN ${row}.topic != '' THEN '주제: ' || ${row}.topic || char(10) ELSE '' END ||
      CASE WHEN ${row}.plus_text != '' THEN 'Plus: ' || ${row}.plus_text || char(10) ELSE '' END ||
      CASE WHEN ${row}.minus_text != '' THEN 'Minus: ' || ${row}.minus_text || char(10) ELSE '' END ||
      CASE WHEN ${row}.interesting_text != '' THEN 'Interesting: ' || ${row}.interesting_text ELSE '' END,
      char(10)
    )`),
  },
];

function textSnapshot(value: string) {
  return `CASE WHEN (${value}) != '' THEN json_object('text', (${value})) END`;
}

export async function initContentHistory(db: Client) {
  await db.executeMultiple(`
    CREATE TABLE IF NOT EXISTS content_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES class_students(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      scope TEXT NOT NULL,
      previous_content TEXT,
      next_content TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_content_history_target
      ON content_history(student_id, kind, scope, id);
  `);

  for (const source of sources) {
    for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
      const row = operation === 'DELETE' ? 'OLD' : 'NEW';
      const previous = operation === 'INSERT' ? 'NULL' : source.snapshot('OLD');
      const next = operation === 'DELETE' ? 'NULL' : source.snapshot('NEW');
      await db.execute(`
        CREATE TRIGGER IF NOT EXISTS history_${source.table}_${operation.toLowerCase()}
        AFTER ${operation} ON ${source.table}
        WHEN ${source.eligible?.(row) ?? '1'} AND EXISTS (SELECT 1 FROM class_students WHERE id = ${row}.student_id)
        BEGIN
          INSERT INTO content_history(student_id, kind, scope, previous_content, next_content)
          SELECT ${row}.student_id, ${source.kind(row)}, ${source.scope(row)}, before, after
          FROM (SELECT ${previous} AS before, ${next} AS after)
          WHERE before IS NOT after;
        END
      `);
    }
  }
}
