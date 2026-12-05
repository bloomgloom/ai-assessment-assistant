export interface GradeDomain {
  name: string;
  max_score: number;
  ratio: number;
}

export interface GradeCohort {
  students: Array<{ studentId: number; classId: number }>;
  performance: Array<{ studentId: number; domain: string; score: number | string }>;
  written: Array<{ studentId: number; domain: string; score: number | string }>;
  overrides: Array<{ studentId: number; grade: number; tieKey: string }>;
}

export interface GradeTotal {
  total: number | null;
  complete: boolean;
}

export function calculateGradeTotal(
  performance: GradeDomain[],
  written: GradeDomain[],
  getPerformance: (name: string) => unknown,
  getWritten: (name: string) => unknown,
): GradeTotal {
  let total = 0;
  let ratioSum = 0;
  let hasScore = false;
  let complete = true;

  const add = (domains: GradeDomain[], getScore: (name: string) => unknown) => {
    for (const domain of domains) {
      const ratio = Number(domain.ratio);
      const max = Number(domain.max_score);
      if (!(ratio > 0)) continue;
      ratioSum += ratio;
      const input = getScore(domain.name);
      const score = typeof input === 'number' || (typeof input === 'string' && input.trim()) ? Number(input) : NaN;
      if (!Number.isFinite(score) || !(max > 0)) {
        complete = false;
        continue;
      }
      if (score < 0 || score > max) complete = false;
      hasScore = true;
      total += score * ratio / max;
    }
  };
  add(performance, getPerformance);
  add(written, getWritten);
  return {
    total: hasScore ? Math.round((total + Number.EPSILON * Math.max(1, total)) * 100) / 100 : null,
    complete: complete && hasScore && Math.abs(ratioSum - 100) < 0.000001,
  };
}

export function achievementLevel(total: number | null) {
  if (total === null) return null;
  if (total >= 90) return 'A';
  if (total >= 80) return 'B';
  if (total >= 70) return 'C';
  if (total >= 60) return 'D';
  return 'E';
}

export function isFiveGradeCohort(year: number, grade: number) {
  return Number.isInteger(year) && [1, 2, 3].includes(grade) && year - (grade - 1) >= 2025;
}

export interface RelativeGrade {
  rank: number;
  grade: number;
  tie?: { key: string; crossesBoundary: boolean; remainingSeats: number; tiedStudents: number };
}

export function calculateRelativeGrades(scores: Map<number, number>, enrollment: number) {
  const result = new Map<number, RelativeGrade>();
  if (enrollment < 1 || scores.size > enrollment) return result;

  // 2022 curriculum. The final position of a tied group determines its provisional grade.
  const boundaries = [10, 34, 66, 90, 100].map(percent => Math.round(enrollment * percent / 100));
  const students = [...scores].sort((a, b) => b[1] - a[1]);
  for (let start = 0; start < students.length;) {
    let end = start + 1;
    while (end < students.length && students[start][1] === students[end][1]) end++;
    const upper = boundaries.findIndex(limit => start + 1 <= limit);
    const lower = boundaries.findIndex(limit => end <= limit);
    const grade: RelativeGrade = { rank: start + 1, grade: lower + 1 };
    const tiedStudents = end - start;
    if (tiedStudents > 1) {
      const remainingSeats = boundaries[upper] - start;
      grade.tie = {
        key: [enrollment, Math.round(students[start][1] * 100), grade.rank, tiedStudents, upper + 1, lower + 1, remainingSeats].join(':'),
        crossesBoundary: upper !== lower,
        remainingSeats,
        tiedStudents,
      };
    }
    for (let i = start; i < end; i++) result.set(students[i][0], grade);
    start = end;
  }
  return result;
}
