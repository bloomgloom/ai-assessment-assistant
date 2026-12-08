export const DOMAIN_SELECTION_KEY = 'domainPage_lastSelection';
export const DOMAIN_TREE_OPEN_STATES_KEY = 'domainPage_treeOpenStates';
export const DOMAIN_GUIDE_KEY = 'hideDomainGuide.v2';
export const SUBJECT_COMPREHENSIVE_DOMAIN = '__SUBJECT_COMPREHENSIVE__';
export const DOMAIN_SOURCE_TYPE = 'domains';

export type DomainTab = 'standards' | 'scoring' | 'records' | 'comments' | 'assignment' | 'ratio'
  | 'subject-standards' | 'lesson-plans' | 'activity-records' | 'activity-summary' | 'written-items' | 'written-paper';

export const DOMAIN_TREE_KEY_PREFIXES = {
  year: 'dy',
  semester: 'ds',
  grade: 'dg',
  subject: 'dsub',
  domain: 'ddom',
} as const;

export const DOMAIN_PAGE_TEXT = {
  sidebarTitle: '평가 영역 관리',
  uploadLabel: '파일 업로드',
  guideTitle: '업로드 안내',
  guideLines: [
    '나이스에서 저장한 성취평가기준 또는 반영비율/만점관리 엑셀 파일을 올리세요.',
    '파일에 표시된 학년도·학기·학년·과목에 자동으로 등록됩니다.',
  ],
  emptyTreeMessageLines: ['성취 기준이나 평가 영역 파일을 올리면', '과목과 등록된 평가 영역이 표시됩니다'],
  saveLabel: '저장',
  savingLabel: '저장 중...',
  uploadConfigTitle: '작업 내용 업로드',
  downloadConfigTitle: '작업 내용 다운로드',
} as const;

export const DOMAIN_TAB_TEXT = {
  domainTabs: {
    standards: { value: 'standards', label: '성취 기준 연결', color: 'amber' },
    scoring: { value: 'scoring', label: '채점 기준', color: 'green' },
    records: { value: 'records', label: '기록 기준', color: 'blue', customColor: 'purple' },
    assignment: { value: 'assignment', label: '실시 관리', color: 'blue' },
  },
  subjectTabs: {
    standards: { value: 'subject-standards', label: '성취 기준', color: 'amber' },
    ratio: { value: 'ratio', label: '반영비율/만점관리', color: 'green' },
    lessonPlans: { value: 'lesson-plans', label: '차시별 진도계획', color: 'green' },
    activityRecords: { value: 'activity-records', label: '활동기록 기준', color: 'blue' },
    activitySummary: { value: 'activity-summary', label: '활동종합 기준', color: 'purple' },
    comments: { value: 'comments', label: '세특 기준', color: 'purple' },
  },
} as const;

export const DOMAIN_TREE_TEXT = {
  deleteSubjectConfirm: (subject: string) => `${subject}의 성취 기준과 평가 영역 데이터를 삭제하시겠습니까?`,
  deleteScopeConfirm: (label: string) => `${label} 아래 평가 영역 데이터를 모두 삭제하시겠습니까?`,
  missingParentSubject: '상위 과목 정보가 없습니다.',
} as const;

export const DOMAIN_UPLOAD_TEXT = {
  conflictConfirm: (data: { year: number; semester: number; grade: number; subject: string; kind?: string }) =>
    `${data.year}학년도 ${data.semester}학기 ${data.grade}학년 ${data.subject}의 ${data.kind === 'standards' ? '성취 기준' : '평가 영역'}을 새 파일 내용으로 교체하시겠습니까?`,
  successMessage: (data: {
    year: number;
    semester: number;
    grade: number;
    subject: string;
    credit: number | string;
    totalCount: number;
    reflectedPerformanceCount: number;
    kind?: string;
    standardsCount?: number;
    seededStandardsCount?: number;
  }) => {
    const subject = `${data.year}학년도 ${data.semester}학기 ${data.grade}학년 ${data.subject}`;
    if (data.kind === 'standards') return `${subject} 성취 기준 ${data.standardsCount}행을 등록했습니다.`;
    const seeded = data.seededStandardsCount ? ` · 내장 성취 기준 ${data.seededStandardsCount}개 등록` : '';
    return `${subject} 평가 영역 ${data.totalCount}개 등록${seeded}`;
  },
} as const;
