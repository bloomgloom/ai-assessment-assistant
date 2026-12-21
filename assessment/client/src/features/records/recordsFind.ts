import type { Student } from './types';

export type RecordsFindType = 'record' | 'activity' | 'observation' | 'reflection' | 'comprehensive';

export type RecordsFindField = {
  key: string;
  type: RecordsFindType;
  label: string;
  domain?: string;
  date?: string;
  read: (studentId: number) => unknown;
};

export type RecordsFindFilters = {
  room: string;
  number: string;
  name: string;
  type: RecordsFindType | '';
  domain: string;
  date: string;
  text: string;
};

export type RecordsFindTarget = { studentId: number; field?: RecordsFindField };

export function recordsStudentNumber(student: Student) {
  return { room: Math.floor((student.student_num % 10000) / 100), number: student.student_num % 100 };
}

export function recordsFindFieldKey(domain: string, key: string) {
  return JSON.stringify([domain, key]);
}

export function findRecords(students: Student[], fields: RecordsFindField[], filters: RecordsFindFilters) {
  const name = filters.name.trim().normalize('NFC').toLowerCase();
  const text = filters.text.trim().normalize('NFC').toLowerCase();
  const matchingFields = fields.filter(field => !filters.type || (
    field.type === filters.type && (!filters.domain || field.domain === filters.domain)
    && (!filters.date || field.date === filters.date)
  ));
  const results: Array<{ student: Student; field?: RecordsFindField; preview?: string }> = [];

  for (const student of students) {
    const { room, number } = recordsStudentNumber(student);
    if (filters.room && String(room) !== filters.room) continue;
    if (filters.number && String(number) !== filters.number) continue;
    if (!student.name.normalize('NFC').toLowerCase().includes(name)) continue;
    if (!text && !filters.type) {
      results.push({ student });
      continue;
    }

    for (const field of matchingFields) {
      const value = String(field.read(student.id) ?? '').trim().normalize('NFC');
      if (!value) continue;
      const match = value.toLowerCase().indexOf(text);
      if (match < 0) continue;
      const start = Math.max(0, match - 32);
      const end = Math.min(value.length, Math.max(start + 150, match + text.length));
      const preview = (start > 0 ? '…' : '') + value.slice(start, end) + (end < value.length ? '…' : '');
      results.push({ student, field, preview });
    }
  }
  return results;
}
