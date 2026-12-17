import { useState } from 'react';
import { Plus } from 'lucide-react';
import { ToolbarOverflow } from '../../components/common/ToolbarOverflow';
import { WrittenStandardChips, writtenStandardsByCode, type WrittenStandard } from './WrittenStandardChips';

export type ItemsRow = { row: number; page: number; height: number; cells: string[] };

const difficultyLabels = ['상', '중', '하'];
const answers = ['1', '2', '3', '4', '5'];
const columnWidths = [5, 7, 12, 24, 5, 5, 5, 9, 5.6, 5.6, 5.6, 5.6, 5.6];
const headingClass = 'border-b border-r px-1 py-1.5 text-center text-xs font-medium';
const bodyClass = 'border-b border-r p-0.5 align-middle';
const countClass = 'border-b border-r px-1 py-2 text-center tabular-nums';

interface Props {
  rows: ItemsRow[];
  standards: WrittenStandard[];
  disabled: boolean;
  onRowsChange: (rows: ItemsRow[]) => void;
}

export function WrittenExamItemsTable({ rows, standards, disabled, onRowsChange }: Props) {
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [bulkPoints, setBulkPoints] = useState('');
  const allSelected = rows.length > 0 && selected.size === rows.length;
  const canApply = /^\d+(?:\.\d+)?$/.test(bulkPoints) && Number.isFinite(Number(bulkPoints));
  const onChange = (id: number, cells: string[]) =>
    onRowsChange(rows.map(row => row.row === id ? { ...row, cells } : row));
  const toggle = (id: number, checked: boolean) => setSelected(previous => {
    const next = new Set(previous);
    if (checked) next.add(id);
    else next.delete(id);
    return next;
  });
  const insertRow = (index: number) => {
    const previousNumber = Number(rows[index - 1]?.cells[0]);
    const nextNumber = Number.isSafeInteger(previousNumber) && previousNumber >= 0 ? previousNumber + 1 : index + 1;
    const row = Math.min(0, ...rows.map(item => item.row)) - 1;
    onRowsChange([
      ...rows.slice(0, index),
      { row, page: 0, height: 20, cells: [String(nextNumber), '', '', '', '', '', '', ''] },
      ...rows.slice(index).map(item => {
        const number = Number(item.cells[0]);
        if (!/^[0-9]+$/.test(item.cells[0]) || !Number.isSafeInteger(number)) return item;
        return { ...item, cells: [String(number + 1), ...item.cells.slice(1)] };
      }),
    ]);
  };
  const addButton = (index: number, label: string, position: string) => !disabled && (
    <button type="button" title={label} aria-label={label} onClick={() => insertRow(index)}
      className={`absolute left-1/2 z-20 -translate-x-1/2 rounded-full border border-blue-200 bg-white p-0.5 text-blue-600 opacity-0 shadow-sm transition-opacity group-hover/insert:opacity-100 focus:opacity-100 hover:bg-blue-50 ${position}`}>
      <Plus size={12}/>
    </button>
  );
  const choices = writtenStandardsByCode(standards);
  const difficultyTotals = [0, 0, 0];
  const answerTotals = [0, 0, 0, 0, 0];
  const difficultyMark = rows.flatMap(row => row.cells.slice(3, 6)).find(value => value.trim()) || '○';
  let scoreTotal = 0;
  for (const row of rows) {
    const difficulty = row.cells.slice(3, 6).findIndex(value => value.trim());
    if (difficulty >= 0) difficultyTotals[difficulty]++;
    const score = Number(row.cells[6]);
    if (Number.isFinite(score)) scoreTotal += score;
    const answer = answers.indexOf(row.cells[7]);
    if (answer >= 0) answerTotals[answer]++;
  }

  return <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-gray-50/70">
    <ToolbarOverflow className="px-2 py-1.5 text-sm" actionsStart={0} controls={[
      <button key="delete" type="button" className="btn-secondary text-red-700 disabled:opacity-50" disabled={disabled || selected.size === 0}
        onClick={() => {
          onRowsChange(rows.filter(row => !selected.has(row.row)));
          setSelected(new Set());
        }}>삭제</button>,
      <label key="bulk-points" className="flex shrink-0 items-center gap-2">
        배점 일괄 입력
        <input type="number" step="0.1" min={0} className="input w-24 tabular-nums" value={bulkPoints}
          disabled={disabled} onChange={event => setBulkPoints(event.target.value)}/>
      </label>,
      <button key="apply" type="button" className="btn-secondary disabled:opacity-50" disabled={disabled || selected.size === 0 || !canApply}
        onClick={() => onRowsChange(rows.map(row => selected.has(row.row)
          ? { ...row, cells: row.cells.map((value, index) => index === 6 ? bulkPoints : value) } : row))}>적용</button>
    ]} />
    <div className="min-h-0 flex-1 overflow-auto px-2">
    <table aria-label="문항정보표" className="w-full min-w-[36rem] table-fixed border-separate border-spacing-0 border-l bg-white text-sm">
      <colgroup>{columnWidths.map((width, i) => <col key={i} style={{ width: `${width}%` }}/>)}</colgroup>
      <thead className="sticky top-0 z-10 bg-gray-50">
        <tr>
          <th rowSpan={2} scope="col" className={`${headingClass} group/insert relative`}>
            <input type="checkbox" aria-label="모든 문항 선택" disabled={disabled || !rows.length}
              checked={allSelected} ref={node => { if (node) node.indeterminate = !allSelected && selected.size > 0; }}
              onChange={event => setSelected(new Set(event.target.checked ? rows.map(row => row.row) : []))}
              className="accent-blue-600"/>
            {addButton(0, '맨 위에 행 추가', 'bottom-0 translate-y-1/2')}
          </th>
          <th rowSpan={2} scope="col" className={headingClass}>문항번호</th>
          <th rowSpan={2} scope="col" className={headingClass}>내용영역</th>
          <th rowSpan={2} scope="col" className={headingClass}>성취기준</th>
          <th colSpan={3} scope="colgroup" className={headingClass}>난이도</th>
          <th rowSpan={2} scope="col" className={headingClass}>배점</th>
          <th colSpan={5} scope="colgroup" className={headingClass}>정답</th>
        </tr>
        <tr>{[...difficultyLabels, ...answers].map(label => <th key={label} scope="col" className={headingClass}>{label}</th>)}</tr>
      </thead>
      <tbody>{rows.map((row, index) => {
        const update = (index: number, value: string) => onChange(row.row, row.cells.map((cell, i) => i === index ? value : cell));
        const selectedDifficulty = row.cells.slice(3, 6).findIndex(value => value.trim());
        return <tr key={row.row}>
          <td className={`${bodyClass} group/insert relative text-center`}>
            {index > 0 && addButton(index, `${row.cells[0]}번 위에 행 추가`, 'top-0 -translate-y-1/2')}
            <input type="checkbox" aria-label={`${row.cells[0]}번 문항 선택`} disabled={disabled}
              checked={selected.has(row.row)} onChange={event => toggle(row.row, event.target.checked)}
              className="accent-blue-600"/>
          </td>
          {['문항번호', '내용영역'].map((label, index) => <td key={label} className={bodyClass}>
            <textarea aria-label={`행 ${row.row} ${label}`} rows={1} disabled={disabled}
              className={`block min-h-7 w-full min-w-0 resize-none rounded border border-transparent px-1 py-0.5 leading-5 [field-sizing:content] focus:border-blue-400 focus:outline-none ${index === 0 ? 'text-center' : ''}`}
              value={row.cells[index]} onChange={event => update(index, event.target.value)}/>
          </td>)}
          <td className={bodyClass}>
            <WrittenStandardChips row={row.row} value={row.cells[2]} standards={choices} disabled={disabled} onChange={value => update(2, value)}/>
          </td>
          {difficultyLabels.map((label, i) => <td key={label} className={`${bodyClass} text-center`}>
            <input type="radio" name={`written-difficulty-${row.row}`} aria-label={`행 ${row.row} 난이도 ${label}`}
              disabled={disabled} checked={i === selectedDifficulty}
              onChange={() => onChange(row.row, row.cells.map((cell, index) => index >= 3 && index <= 5 ? (index === 3 + i ? row.cells[index] || difficultyMark : '') : cell))}
              className="cursor-pointer accent-blue-600"/>
          </td>)}
          <td className={bodyClass}>
            <input type="number" step="0.1" min={0} aria-label={`행 ${row.row} 배점`} value={row.cells[6]} disabled={disabled}
              className="input w-full min-w-0 px-1 text-center text-sm tabular-nums" onChange={event => update(6, event.target.value)}/>
          </td>
          {answers.map(answer => <td key={answer} className={`${bodyClass} text-center`}>
            <input type="radio" name={`written-answer-${row.row}`} aria-label={`행 ${row.row} 정답 ${answer}`}
              title={row.cells[7] && !answers.includes(row.cells[7]) ? `원본 정답: ${row.cells[7]}` : undefined}
              disabled={disabled} checked={row.cells[7] === answer} onChange={() => update(7, answer)}
              className="cursor-pointer accent-blue-600"/>
          </td>)}
        </tr>;
      })}
        <tr className="group/insert h-5">
          <td className="relative border-b border-r">
            {addButton(rows.length, '맨 아래에 행 추가', 'top-0 -translate-y-1/2')}
          </td>
          <td colSpan={columnWidths.length - 1} className="border-b border-r"/>
        </tr>
      </tbody>
      <tfoot className="bg-gray-50 font-semibold">
        <tr>
          <th colSpan={4} scope="row" className={countClass}>합계</th>
          {difficultyTotals.map((count, i) => <td key={difficultyLabels[i]} className={countClass} aria-label={`난이도 ${difficultyLabels[i]} 개수`}>{count}</td>)}
          <td className={countClass} aria-label="배점 합계">{new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 8 }).format(scoreTotal)}</td>
          {answerTotals.map((count, i) => <td key={answers[i]} className={countClass} aria-label={`정답 ${answers[i]} 개수`}>{count}</td>)}
        </tr>
      </tfoot>
    </table>
    </div>
  </div>;
}
