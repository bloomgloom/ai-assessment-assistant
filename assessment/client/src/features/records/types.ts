import { TreeNodeKind } from '../../components/common/TreeNodeView';

export interface ClassItem {
  id: number;
  year: number;
  semester: number;
  grade: number;
  subject: string;
  room: string;
  scoring_filename: string;
  comments_filename: string;
  has_written_exam?: number;
}

export interface Student {
  id: number;
  student_num: number;
  name: string;
  personal_num?: string;
}

export interface EvalItem {
  name: string;
  score: string;
  item_type: 'llm' | 'formula';
  sort_order: number;
}

export interface WrittenExam {
  domain_name: string;
  max_score: number;
  ratio: number;
  sort_order: number;
  file_id?: number | null;
  filename?: string | null;
  uploaded_at?: string | null;
  questions: string[];
}

export type WrittenAnswer = { value: string; wrong: boolean };

export interface WrittenExamScore {
  student_id: number;
  domain_name: string;
  score: string;
  answers: WrittenAnswer[];
  source_file_id?: number | null;
}

export interface ScoringContent {
  [key: string]: string | number | Record<string, string> | undefined;
  total?: string | number;
  __reasons?: Record<string, string>;
  __llmError?: string;
  __llmErrorResult?: string;
}

export interface ScoreHistoryItem {
  id: number;
  event_id: string;
  student_id: number;
  domain: string;
  item_name: string;
  previous_score: string;
  new_score: string;
  source: 'llm' | 'manual' | 'restore' | 'system';
  reason: string;
  created_at: string;
}

export interface ContentItem {
  student_id: number;
  content_type: string;
  domain: string;
  content: string;
}

export interface SpellcheckResult {
  correctedText: string;
}

export interface RecordsTreeNode {
  kind: TreeNodeKind;
  year?: number;
  semester?: number;
  grade?: number;
  subject?: string;
  room?: string;
  domain?: string;
  classItem?: ClassItem;
  label: string;
  children?: RecordsTreeNode[];
  path?: string;
}

export type RecordsUploadMessage = {
  type: 'success' | 'warn' | 'error';
  text: string;
};
