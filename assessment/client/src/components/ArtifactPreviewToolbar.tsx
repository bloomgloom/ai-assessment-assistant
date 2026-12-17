import type { ReactNode } from 'react';
import { ToolbarOverflow } from './common/ToolbarOverflow';

interface ArtifactPreviewToolbarProps {
  artifact: { filename: string; filepath?: string };
  controls: ReactNode[];
}

export function ArtifactPreviewToolbar({ artifact, controls }: ArtifactPreviewToolbarProps) {
  return (
    <ToolbarOverflow
      className="border-b border-gray-200 px-4 py-3"
      actionsStart={0}
      controls={controls}
      heading={(
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-gray-800">{artifact.filename}</div>
          {artifact.filepath && (
            <div className="truncate text-[11px] text-gray-500" title={artifact.filepath}>저장 위치: {artifact.filepath}</div>
          )}
        </div>
      )}
    />
  );
}
