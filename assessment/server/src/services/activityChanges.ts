import type { ActivityLessons } from './activityRules';

export type ActivityChange =
  | { kind: 'date'; dateId: number; date: string; lessonNo: ActivityLessons; journal: string }
  | { kind: 'summary'; dateId: number; studentId: number; summary: string; generated: boolean }
  | { kind: 'observation'; dateId: number; studentId: number; isAbsent: boolean; note: string }
  | { kind: 'semester'; studentId: number; summary: string };

export interface ActivitySaveResult {
  dates: Array<{
    clientId: number;
    id: number;
    lesson_no: ActivityLessons;
    progress: string;
    reflections?: Array<{ student_id: number; topic: string; plus_text: string; minus_text: string; interesting_text: string }>;
  }>;
  summarizedAt: string;
}

export function trackChange(current: Map<string, ActivityChange>, change: ActivityChange, changed: boolean) {
  const key = [change.kind, 'dateId' in change ? change.dateId : '', 'studentId' in change ? change.studentId : ''].join(':');
  if (!changed && !current.has(key)) return current;
  const next = new Map(current);
  if (changed) next.set(key, change);
  else next.delete(key);
  return next;
}
