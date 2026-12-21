import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { findRecords, recordsStudentNumber, type RecordsFindField, type RecordsFindFilters, type RecordsFindTarget, type RecordsFindType } from './recordsFind';
import type { Student } from './types';

const initialFilters: RecordsFindFilters = {
  room: '', number: '', name: '', type: '', domain: '', date: '', text: '',
};

const recordsTypes: Array<{ value: RecordsFindType; label: string }> = [
  { value: 'record', label: '기록' },
  { value: 'activity', label: '활동' },
  { value: 'comprehensive', label: '세특' },
];

export function RecordsFindDialog({ open, students, fields, domains, dates, types = recordsTypes, onFind, onClose }: {
  open: boolean;
  students: Student[];
  fields: RecordsFindField[];
  domains?: string[];
  dates?: string[];
  types?: Array<{ value: RecordsFindType; label: string }>;
  onFind: (target: RecordsFindTarget) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [filters, setFilters] = useState(initialFilters);
  const rooms = useMemo(() => [...new Set(students.map(student => recordsStudentNumber(student).room))]
    .sort((a, b) => a - b), [students]);
  const numbers = useMemo(() => [...new Set(students.map(recordsStudentNumber)
    .filter(student => !filters.room || String(student.room) === filters.room)
    .map(student => student.number))].sort((a, b) => a - b), [students, filters.room]);
  const showDate = Boolean(dates && (filters.type === 'activity' || filters.type === 'observation' || filters.type === 'reflection'));
  const results = useMemo(() => open ? findRecords(students, fields, {
    ...filters,
    domain: domains?.includes(filters.domain) ? filters.domain : '',
    date: showDate && dates?.includes(filters.date) ? filters.date : '',
  }) : [], [open, students, fields, filters, domains, dates, showDate]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
  }, [open]);

  if (!open) return null;

  const jump = ({ student, field }: (typeof results)[number]) => {
    dialogRef.current?.close();
    onFind({ studentId: student.id, field });
  };

  return <dialog ref={dialogRef} aria-labelledby={titleId} onClose={onClose}
    className="m-auto w-[calc(100%-2rem)] max-w-[40rem] overflow-hidden rounded-xl border border-gray-200 bg-white text-gray-900 shadow-xl backdrop:bg-gray-900/25">
    <section className="flex max-h-[85vh] flex-col">
      <header className="flex shrink-0 items-center justify-between border-b px-4 py-3">
        <h2 id={titleId} className="flex items-center gap-2 text-base font-semibold"><Search size={17} aria-hidden="true"/> 찾기</h2>
        <button type="button" aria-label="닫기" className="toolbar-action" onClick={() => dialogRef.current?.close()}><X size={18}/></button>
      </header>
      <form className="grid shrink-0 grid-cols-2 gap-3 px-4 py-3 text-xs sm:grid-cols-6" onSubmit={event => {
        event.preventDefault();
        if (results[0]) jump(results[0]);
      }}>
        <label className="flex flex-col gap-1 sm:col-span-1">
          반
          <select className="input min-w-0 px-2" value={filters.room}
            onChange={event => setFilters({ ...filters, room: event.target.value, number: '' })}>
            <option value="">전체</option>
            {rooms.map(room => <option value={room} key={room}>{room}반</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 sm:col-span-1">
          번호
          <select className="input min-w-0 px-2" value={filters.number}
            onChange={event => setFilters({ ...filters, number: event.target.value })}>
            <option value="">전체</option>
            {numbers.map(number => <option value={number} key={number}>{number}번</option>)}
          </select>
        </label>
        <label className="col-span-2 flex flex-col gap-1 sm:col-span-4">
          이름
          <input autoFocus className="input min-w-0" type="search" value={filters.name}
            onChange={event => setFilters({ ...filters, name: event.target.value })}/>
        </label>
        <label className="flex flex-col gap-1 sm:col-span-2">
          종류
          <select className="input min-w-0 px-2" value={filters.type}
            onChange={event => setFilters({ ...filters, type: event.target.value as RecordsFindFilters['type'], domain: '', date: '' })}>
            <option value="">전체</option>
            {types.map(type => <option key={type.value} value={type.value}>{type.label}</option>)}
          </select>
        </label>
        {filters.type === 'record' && domains && <label className="flex flex-col gap-1 sm:col-span-2">
          영역
          <select className="input min-w-0 px-2" value={domains.includes(filters.domain) ? filters.domain : ''}
            onChange={event => setFilters({ ...filters, domain: event.target.value })}>
            <option value="">전체</option>
            {domains.map(domain => <option value={domain} key={domain}>{domain}</option>)}
          </select>
        </label>}
        {showDate && dates && <label className="flex flex-col gap-1 sm:col-span-2">
          날짜
          <select className="input min-w-0 px-2" value={dates.includes(filters.date) ? filters.date : ''}
            onChange={event => setFilters({ ...filters, date: event.target.value })}>
            <option value="">전체 날짜</option>
            {dates.map(date => <option value={date} key={date}>{date}</option>)}
          </select>
        </label>}
        <label className={`col-span-2 flex min-w-0 flex-col gap-1 ${filters.type === 'record' || showDate ? '' : 'sm:col-span-4'}`}>
          내용
          <input className="input min-w-0" type="search" value={filters.text}
            onChange={event => setFilters({ ...filters, text: event.target.value })}/>
        </label>
        <button type="submit" className="sr-only" tabIndex={-1}>첫 결과로 이동</button>
      </form>
      <p role="status" className="shrink-0 border-y bg-gray-50 px-4 py-2 text-xs text-gray-600">
        {results.length ? `${results.length}개 결과` : '일치하는 결과가 없습니다.'}
      </p>
      <ul className="min-h-0 overflow-auto">
        {results.map(result => {
          const { student, field, preview } = result;
          const { room, number } = recordsStudentNumber(student);
          return <li key={JSON.stringify([student.id, field?.key])} className="border-b last:border-b-0">
            <button type="button" className="block w-full px-4 py-2.5 text-left hover:bg-blue-50 focus-visible:bg-blue-50 focus-visible:outline-none" onClick={() => jump(result)}>
              <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <span className="text-xs tabular-nums text-gray-500">{room}반 {number}번</span>
                <span className="font-medium">{student.name}</span>
                {field && <span className="text-xs text-blue-700">{field.label}</span>}
              </span>
              {preview && <span className="mt-1 line-clamp-2 break-words text-xs leading-relaxed text-gray-600">{preview}</span>}
            </button>
          </li>;
        })}
      </ul>
    </section>
  </dialog>;
}
