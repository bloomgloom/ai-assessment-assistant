import { useState } from 'react';
import { HeaderFilterSelect } from '../../components/common/HeaderViewControls';
import { CriteriaStandardRow } from './types';

interface CriteriaContentProps {
  standards: CriteriaStandardRow[];
  loading?: boolean;
}
function buildRowSpans(standards: CriteriaStandardRow[]) {
  const result: Record<number, number> = {};
  let groupStart = 0;
  standards.forEach((row, i) => {
    const prev = standards[i - 1];
    if (prev && row.domain_name === prev.domain_name && row.code === prev.code && row.content === prev.content) {
      result[groupStart]++;
      result[i] = 0;
    } else {
      groupStart = i;
      result[i] = 1;
    }
  });
  return result;
}

export function CriteriaContent({ standards, loading }: CriteriaContentProps) {
  const [area, setArea] = useState('');
  const areas = Array.from(new Set(standards.map(row => row.domain_name).filter(Boolean)))
    .sort((a, b) => a.localeCompare(b, 'ko'));
  const selectedArea = areas.includes(area) ? area : '';
  const visibleStandards = selectedArea ? standards.filter(row => row.domain_name === selectedArea) : standards;
  const spans = buildRowSpans(visibleStandards);

  return (
    <div className="flex-1 min-h-0 overflow-auto scrollbar-stable px-6 pt-6 pb-32">
      <label className="mb-3 flex w-max items-center gap-2 text-sm text-gray-700">
        <span className="shrink-0 whitespace-nowrap">표시 영역</span>
        <HeaderFilterSelect value={selectedArea} onChange={event => setArea(event.target.value)}>
          <option value="">전체 영역</option>
          {areas.map(name => <option key={name} value={name}>{name}</option>)}
        </HeaderFilterSelect>
      </label>
      <div className="min-w-[760px] bg-white border border-gray-200 rounded-md overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-xs text-gray-500">
            <tr>
              <th className="w-32 px-4 py-2 text-left font-medium">영역</th>
              <th className="text-center px-4 py-2 font-medium w-32">코드</th>
              <th className="text-left px-4 py-2 font-medium w-[35%]">성취기준</th>
              <th className="text-center px-3 py-2 font-medium w-16">수준</th>
              <th className="text-left px-4 py-2 font-medium">성취수준</th>
            </tr>
          </thead>
          <tbody>
            {visibleStandards.map((row, i) => {
              const span = spans[i];
              return (
                <tr key={row.id} className="border-t border-gray-100 align-top">
                  {span > 0 && (
                    <td rowSpan={span} className="border-r border-gray-100 px-4 py-2 align-middle text-gray-700">
                      {row.domain_name || '—'}
                    </td>
                  )}
                  {span > 0 && (
                    <td rowSpan={span} className="px-2 py-2 font-mono text-xs text-blue-600 text-center border-r border-gray-100 align-middle">
                      {row.code}
                    </td>
                  )}
                  {span > 0 && (
                    <td rowSpan={span} className="px-4 py-2 text-gray-700 border-r border-gray-100 align-middle">
                      {row.content.replace(row.code, '').trim()}
                    </td>
                  )}
                  <td className="px-3 py-2 text-center font-bold text-gray-700 border-r border-gray-100">{row.level}</td>
                  <td className="px-4 py-2 text-gray-700 leading-relaxed">{row.description}</td>
                </tr>
              );
            })}
            {visibleStandards.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-8 text-center text-gray-400">
                {loading ? '성취 기준을 불러오는 중…' : '등록된 성취 기준이 없습니다.'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
