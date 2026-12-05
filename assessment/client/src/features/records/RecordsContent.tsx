import { ReactNode } from 'react';
import { Users } from 'lucide-react';
import { AiProgressOverlay } from '../../components/common/AiProgressOverlay';

interface RecordsContentProps {
  selected: boolean;
  uploadNotice?: string;
  children: ReactNode;
  spellcheckProgress: { completed: number; total: number } | null;
  spellcheckStopping: boolean;
  onStopSpellcheck: () => void;
}

export function RecordsContent({
  selected,
  uploadNotice,
  children,
  spellcheckProgress,
  spellcheckStopping,
  onStopSpellcheck,
}: RecordsContentProps) {
  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {uploadNotice && <p role="alert" className="max-h-40 shrink-0 overflow-auto whitespace-pre-wrap border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{uploadNotice}</p>}
      {selected && spellcheckProgress && (
        <AiProgressOverlay
          title="맞춤법 검사 중"
          detail={`${spellcheckProgress.completed}/${spellcheckProgress.total}`}
          progress={(spellcheckProgress.completed / Math.max(spellcheckProgress.total, 1)) * 100}
          stopping={spellcheckStopping}
          onStop={onStopSpellcheck}
          tone="green"
        />
      )}
      {selected ? children : <div className="flex flex-1 items-center justify-center text-gray-400">
        <div className="text-center">
          <Users size={40} className="mx-auto mb-3 opacity-30" />
          <p className="text-sm">왼쪽에서 영역을 선택하세요</p>
        </div>
      </div>}
    </div>
  );
}
