import { RefObject } from 'react';
import { type PageHeaderAction } from '../../components/common/PageHeaderActions';
import { ExecutionModeMenu, HeaderColumnFilter, HeaderImportMenu, HeaderViewToggleGroup } from '../../components/common/HeaderViewControls';
import { ClassItem } from './types';
import { isWrittenExamFilter, writtenExamFilter } from './constants';
import type { RecordAction } from '../../hooks/useRecordActions';

interface UseRecordsHeaderOptions {
  selectedClass: ClassItem | null;
  selectedSubject: any;
  writtenExams: Array<{ domain_name: string }>;
  showScoring: boolean;
  showComments: boolean;
  showComprehensive: boolean;
  claudeBatchJobCount: number;
  canShowScoring: boolean;
  canShowComments: boolean;
  canGenerateInFilter: boolean;
  setShowScoring: (value: boolean) => void;
  setShowComments: (value: boolean) => void;
  setShowComprehensive: (value: boolean) => void;
  domainFilter: string;
  setDomainFilter: (value: string) => void;
  uploadingZip: boolean;
  handleBulkZipUpload: (file: File) => void;
  handleBulkFolderUpload: (folderPath: string) => void;
  handleGenerateSelected: () => void;
  handleStartClaudeBatch: () => void;
  handleOpenClaudeBatchResults: () => void;
  batchGenerating: boolean;
  handleBatchSpellcheck: () => void;
  handleStartClaudeSpellcheckBatch: () => void;
  spellcheckProgress: { completed: number; total: number } | null;
  spellcheckingCount: number;
  selectedStudentCount: number;
  handleExport: (type: 'comments' | 'scoring') => void;
  isDirty: boolean;
  activeRecordAction: RecordAction | null;
  handleSaveAll: () => void;
  deleting: boolean;
  handleDeleteContent: () => void;
  fullRecordsInputRef: RefObject<HTMLInputElement>;
  handleImportFullRecords: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleExportFullRecords: () => void;
  aiEnabled: boolean;
  claudeBatchAvailable: boolean;
}

export function useRecordsHeader({
  selectedClass,
  selectedSubject,
  writtenExams,
  showScoring,
  showComments,
  showComprehensive,
  claudeBatchJobCount,
  canShowScoring,
  canShowComments,
  canGenerateInFilter,
  setShowScoring,
  setShowComments,
  setShowComprehensive,
  domainFilter,
  setDomainFilter,
  uploadingZip,
  handleBulkZipUpload,
  handleBulkFolderUpload,
  handleGenerateSelected,
  handleStartClaudeBatch,
  handleOpenClaudeBatchResults,
  batchGenerating,
  handleBatchSpellcheck,
  handleStartClaudeSpellcheckBatch,
  spellcheckProgress,
  spellcheckingCount,
  selectedStudentCount,
  handleExport,
  isDirty,
  activeRecordAction,
  handleSaveAll,
  deleting,
  handleDeleteContent,
  fullRecordsInputRef,
  handleImportFullRecords,
  handleExportFullRecords,
  aiEnabled,
  claudeBatchAvailable,
}: UseRecordsHeaderOptions) {
  const saving = activeRecordAction === 'save';
  const recordActionBusy = activeRecordAction !== null;
  const writtenSelected = isWrittenExamFilter(domainFilter);
  const showDomainControls = showScoring || showComments;
  const showEditableRecords = showComprehensive || (!writtenSelected && (showScoring || showComments));
  const invalidComprehensiveMix = showComprehensive && (showScoring || showComments);
  const showGenerationActions = !writtenSelected && (showScoring !== showComments || showComprehensive) && !invalidComprehensiveMix;
  const showSpellcheckAction = showComprehensive && !showScoring && !showComments;
  const generationLabel = showScoring ? '채점' : '작성';
  const toggleView = (target: 'scoring' | 'comments' | 'comprehensive') => {
    const nextScoring = target === 'scoring' ? !showScoring : showScoring;
    const nextComments = target === 'comments' ? !showComments : showComments;
    const nextComprehensive = target === 'comprehensive' ? !showComprehensive : showComprehensive;
    if (!nextScoring && !nextComments && !nextComprehensive) return;
    if (target === 'scoring') {
      if (!nextScoring && writtenSelected) setDomainFilter('all');
      setShowScoring(nextScoring);
    }
    if (target === 'comments') setShowComments(nextComments);
    if (target === 'comprehensive') setShowComprehensive(nextComprehensive);
  };

  const leading = selectedClass ? [
      <HeaderViewToggleGroup
        key="views"
        options={[
          { value: 'scoring', label: '채점', active: showScoring, enabled: canShowScoring },
          { value: 'comments', label: '기록', active: showComments, enabled: canShowComments },
          { value: 'comprehensive', label: '세특', active: showComprehensive },
        ]}
        onToggle={toggleView}
      />,

      showDomainControls && (
        <HeaderColumnFilter
          key="domain-filter"
          aria-label="평가 영역 선택"
          allLabel="전체 영역 보기"
          value={domainFilter}
          onChange={setDomainFilter}
        >
          {showScoring && writtenExams.map(exam => <option key={writtenExamFilter(exam.domain_name)} value={writtenExamFilter(exam.domain_name)}>{exam.domain_name}(지필)</option>)}
          {(showScoring || showComments) && selectedSubject?.fixedDomains.map((d: any) => (
            <option key={d.name} value={d.name}>{d.name}(수행)</option>
          ))}
          {showComments && selectedSubject?.customDomains.map((d: any) => (
            <option key={d.name} value={d.name}>{d.name}(기록)</option>
          ))}
        </HeaderColumnFilter>
      ),
  ] : undefined;

  const restoreAction: PageHeaderAction = {
    kind: 'restore', key: 'import-full',
    type: 'file',
    loading: activeRecordAction === 'restore',
    inputRef: fullRecordsInputRef,
    accept: '.xlsx',
    onChange: handleImportFullRecords,
    disabled: recordActionBusy,
    title: '복원',
    ariaLabel: '채점 기록 복원',
  };

  const renderExecutionMenu = ({
    menuKey,
    label,
    onImmediate,
    onBatch,
    disabled,
    immediateTitle,
    batchTitle,
    proofreading,
  }: {
    menuKey: string;
    label: string;
    onImmediate: () => void;
    onBatch: () => void;
    disabled: boolean;
    immediateTitle: string;
    batchTitle: string;
    proofreading?: boolean;
  }) => <ExecutionModeMenu
    key={menuKey}
    label={label}
    proofreading={proofreading}
    onImmediate={onImmediate}
    onBatch={onBatch}
    disabled={disabled}
    batchDisabled={!claudeBatchAvailable}
    immediateTitle={immediateTitle}
    batchTitle={claudeBatchAvailable ? batchTitle : 'Claude 공급자에서만 사용할 수 있습니다.'}
  />;

  const actions: PageHeaderAction[] = [
    ...(!selectedClass ? [restoreAction] : [
    ...((showScoring || showComments) && domainFilter !== 'all' && !writtenSelected ? [{
      kind: 'upload' as const, key: 'bulk-artifact-upload',
      type: 'custom' as const,
      render: () => <HeaderImportMenu loading={uploadingZip} disabled={uploadingZip || recordActionBusy} onZip={handleBulkZipUpload} onFolder={handleBulkFolderUpload}/>,
    }] : []),
    ...(showGenerationActions ? [{
      kind: 'execute' as const, key: 'generation-actions',
      type: 'custom' as const,
      render: () => renderExecutionMenu({
        menuKey: 'generation',
        label: generationLabel,
        onImmediate: handleGenerateSelected,
        onBatch: handleStartClaudeBatch,
        disabled: recordActionBusy || batchGenerating || !aiEnabled || !canGenerateInFilter,
        immediateTitle: `선택된 항목 ${generationLabel} 즉시 처리`,
        batchTitle: `선택된 항목 ${generationLabel} Claude 배치 처리`,
      }),
    }] : []),
    ...(showSpellcheckAction ? [{
      kind: 'execute' as const, key: 'spellcheck-actions',
      type: 'custom' as const,
      render: () => renderExecutionMenu({
        menuKey: 'spellcheck',
        label: '교정',
        proofreading: true,
        onImmediate: handleBatchSpellcheck,
        onBatch: handleStartClaudeSpellcheckBatch,
        disabled: recordActionBusy || !!spellcheckProgress || spellcheckingCount > 0 || !aiEnabled,
        immediateTitle: selectedStudentCount > 0 ? '선택한 행 즉시 교정' : '전체 행 즉시 교정',
        batchTitle: selectedStudentCount > 0 ? '선택한 행 Claude 배치 교정' : '전체 행 Claude 배치 교정',
      }),
    }] : []),
    ...(claudeBatchJobCount > 0 ? [{
      kind: 'result' as const, key: 'claude-batch-results',
      label: claudeBatchJobCount,
      onClick: handleOpenClaudeBatchResults,
      title: `Claude 배치 결과 (${claudeBatchJobCount})`,
      disabled: recordActionBusy,
    }] : []),
    ...(showEditableRecords || isDirty ? [{
      kind: 'save' as const, key: 'save',
      loading: saving,
      onClick: handleSaveAll,
      disabled: recordActionBusy,
      title: '저장',
      ariaLabel: '저장',
    }] : []),
    ...(showEditableRecords ? [{
      kind: 'delete' as const, key: 'delete',
      onClick: handleDeleteContent,
      disabled: deleting || recordActionBusy || batchGenerating,
      loading: deleting,
      title: '선택한 행의 내용 삭제',
      ariaLabel: '선택한 행의 내용 삭제',
    }] : []),
    ...(!writtenSelected && ((showScoring && !showComments && !showComprehensive) || (!showScoring && !showComments && showComprehensive)) ? [{
      kind: 'download' as const, key: 'export-current',
      onClick: () => handleExport(showScoring ? 'scoring' : 'comments'),
      title: '현재 기록 다운로드',
      ariaLabel: '현재 기록 다운로드',
    }] : []),
    restoreAction,
    {
      kind: 'backup' as const, key: 'export-full',
      onClick: handleExportFullRecords,
      loading: activeRecordAction === 'backup',
      disabled: recordActionBusy,
      title: '백업',
      ariaLabel: '채점 기록 백업',
    },
    ]),
  ];

  return { leading, actions };
}
