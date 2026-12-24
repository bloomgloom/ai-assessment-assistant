export interface ActivityLessonPlanLike {
  lessonNo: number;
  progress: string;
}

// SQLite stores single lessons as numbers and comma-separated lists as text.
export type ActivityLessons = number | string;

export function lessonNumbers(value: unknown): number[] {
  if (typeof value !== 'string' && typeof value !== 'number') return [];
  const parts = String(value).split(',').map(part => part.trim());
  if (!parts.every(part => /^\d+$/.test(part) && Number.isSafeInteger(Number(part)) && Number(part) > 0)) return [];
  return [...new Set(parts.map(Number))];
}

export function lessonValue(value: unknown): ActivityLessons | null {
  const numbers = lessonNumbers(value);
  if (!numbers.length) return null;
  return numbers.length === 1 ? numbers[0] : numbers.join(', ');
}

export function nextActivityLessonNo(previousLessonNo?: ActivityLessons | null): number {
  return Math.max(0, ...lessonNumbers(previousLessonNo)) + 1;
}

export function activityProgressForLesson(plans: ActivityLessonPlanLike[], lessons: ActivityLessons): string {
  return lessonNumbers(lessons).map(n => plans.find(plan => plan.lessonNo === n)?.progress).filter(Boolean).join('\n');
}

export function activityFilenameDecision(existingFilenames: Iterable<string>, candidate: string): 'add' | 'unchanged' {
  const normalized = candidate.normalize('NFC');
  return [...existingFilenames].some(filename => filename.normalize('NFC') === normalized) ? 'unchanged' : 'add';
}

export function appendActivityFilename(existingFilenames: string[], candidate: string): string[] {
  return activityFilenameDecision(existingFilenames, candidate) === 'unchanged'
    ? [...existingFilenames]
    : [...existingFilenames, candidate.normalize('NFC')];
}

export const DEFAULT_ACTIVITY_COMMON_PROMPT = '학생이 제출물에서 보여 준 수행 과정과 결과를 근거로 삼아, 익명으로 객관적인 사실을 한국어로 기록한다.';
export const DEFAULT_APPLICATION_PROMPT = '배운 개념이나 방법을 어떤 문제에 어떻게 적용했는지와 그 결과를 쓴다.';
export const ACTIVITY_COLUMNS = [
  ['개념', 'concept_files', 'concept_prompt'],
  ['실습', 'practice_files', 'practice_prompt'],
  ['응용', 'application_files', 'application_prompt'],
  ['탐구', 'inquiry_files', 'inquiry_prompt'],
  ['기타', 'other_files', 'other_prompt'],
] as const;
export const SOURCE_FIELDS = ACTIVITY_COLUMNS.map(([, field]) => field);
export type PlanSources = Record<typeof SOURCE_FIELDS[number], string>;
export const PLAN_HEADERS = ['차시', '진도', '내용', '프롬프트', ...ACTIVITY_COLUMNS.map(([label]) => label)];

// A positive integer identifies an activity with no teacher-provided file.
export function isMaterialNumber(value: string): boolean {
  return /^[1-9]\d*$/.test(value);
}

export function materialEntries(value: string): string[] {
  const lines = value.split(/\r\n?|\n/).map(line => line.trim().normalize('NFC')).filter(Boolean);
  return [...new Set(lines.flatMap(line => {
    const numbers = line.split(',').map(part => part.trim());
    return numbers.every(isMaterialNumber) ? numbers : [line];
  }))];
}

export function sourceFields(values: unknown[]): PlanSources {
  return Object.fromEntries(SOURCE_FIELDS.map((field, index) =>
    [field, materialEntries(String(values[index] ?? '')).join('\n')])) as PlanSources;
}

export function planMaterials(plan: PlanSources) {
  const materials = new Map<string, string[]>();
  for (const [label, field] of ACTIVITY_COLUMNS) {
    for (const key of materialEntries(plan[field])) {
      const kinds = materials.get(key) ?? [];
      kinds.push(label);
      materials.set(key, kinds);
    }
  }
  return Array.from(materials, ([key, kinds]) => ({ key, kinds, hasFile: !isMaterialNumber(key) }));
}

export function planPaths(plan: PlanSources): string[] {
  return planMaterials(plan).filter(material => material.hasFile).map(material => material.key);
}

export function hasMaterials(plan?: PlanSources): boolean {
  return !!plan && SOURCE_FIELDS.some(field => !!plan[field].trim());
}

export function activityKindPrompts(plans: PlanSources[], settings: Record<string, string>): string[] {
  return ACTIVITY_COLUMNS.flatMap(([label, field, prompt]) =>
    plans.some(plan => plan[field].trim())
      ? [`[${label} 기준]\n${settings[prompt] || ''}`] : []);
}
