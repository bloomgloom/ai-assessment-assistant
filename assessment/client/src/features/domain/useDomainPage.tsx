import { Award, BookOpen, CalendarRange, ClipboardCheck, FileText, Layers, School, TextQuote } from 'lucide-react';
import { type PageHeaderAction } from '../../components/common/PageHeaderActions';
import { PageTab } from '../../components/common/PageTabs';
import { DOMAIN_PAGE_TEXT, DOMAIN_SOURCE_TYPE, DOMAIN_TAB_TEXT, DomainTab } from './constants';
import { useDomainController } from './useDomainController';
import { useAiEnabled } from '../../hooks/useAiEnabled';
import { useRecordsUnsavedStore } from '../../stores/recordsUnsavedStore';
import { useEffect } from 'react';
import { subscribeLessonJournalLinkChanged } from '../../components/common/LessonJournalLink';
import { useWrittenExamWorkspace } from './useWrittenExamWorkspace';
import { SubjectStandards, useEvaluationBackupActions } from './SubjectStandards';
import { criteriaApi } from '../../lib/api';
import { downloadFilename, treeBackupFilename } from '../../lib/backupFilename';
import { saveBlob } from '../../lib/desktopFiles';
import type { SubjectItem } from './types';

async function downloadDomainSource(subject: SubjectItem) {
  try {
    const response = await criteriaApi.downloadSource(DOMAIN_SOURCE_TYPE, subject.year, subject.semester, subject.grade, subject.subject);
    await saveBlob(
      downloadFilename(response.headers['content-disposition'] || '', treeBackupFilename({ ...subject, menu: '평가영역관리', scope: '평가영역' })),
      response.data,
    );
  } catch (error: any) {
    const blob = error?.response?.data;
    let message = '평가 영역 원본 파일 다운로드에 실패했습니다.';
    if (blob instanceof Blob && blob.type.includes('application/json')) {
      try { message = JSON.parse(await blob.text())?.error || message; } catch {}
    }
    alert(message);
  }
}

export function useDomainPage() {
  const domain = useDomainController();
  const written = useWrittenExamWorkspace(domain.selectedSubject, domain.selectedDomain, domain.activeTab, domain.setIsDirty);
  const aiEnabled = useAiEnabled();
  const lessonTab = ['lesson-plans', 'activity-records', 'activity-summary'].includes(domain.activeTab);
  const standardsSubject = domain.activeTab === 'subject-standards' && !domain.selectedDomain ? domain.selectedSubject : null;
  const ratioSubject = domain.activeTab === 'ratio' && !domain.selectedDomain ? domain.selectedSubject : null;
  const backupActions = useEvaluationBackupActions(
    domain.selectedSubject, domain.selectedDomain, !!standardsSubject, domain.reloadBackupScope,
  );
  useEffect(() => subscribeLessonJournalLinkChanged(() => { void domain.reloadSubjects(); }), [domain.reloadSubjects]);

  const domainTabs: PageTab<DomainTab>[] = [
    { ...DOMAIN_TAB_TEXT.domainTabs.standards, icon: <Award size={14} /> },
    ...(!domain.isCustomDomain ? [{ ...DOMAIN_TAB_TEXT.domainTabs.scoring, icon: <ClipboardCheck size={14} /> }] : []),
    {
      value: DOMAIN_TAB_TEXT.domainTabs.records.value,
      label: DOMAIN_TAB_TEXT.domainTabs.records.label,
      icon: <BookOpen size={14} />,
      color: domain.isCustomDomain ? DOMAIN_TAB_TEXT.domainTabs.records.customColor : DOMAIN_TAB_TEXT.domainTabs.records.color,
    },
    { ...DOMAIN_TAB_TEXT.domainTabs.assignment, icon: <FileText size={14} /> },
  ];
  const subjectTabs: PageTab<DomainTab>[] = [
    { ...DOMAIN_TAB_TEXT.subjectTabs.standards, icon: <Award size={14} /> },
    { ...DOMAIN_TAB_TEXT.subjectTabs.ratio, icon: <ClipboardCheck size={14} /> },
    { ...DOMAIN_TAB_TEXT.subjectTabs.lessonPlans, icon: <CalendarRange size={14} /> },
    { ...DOMAIN_TAB_TEXT.subjectTabs.activityRecords, icon: <BookOpen size={14} /> },
    { ...DOMAIN_TAB_TEXT.subjectTabs.activitySummary, icon: <Layers size={14} /> },
    { ...DOMAIN_TAB_TEXT.subjectTabs.comments, icon: <TextQuote size={14} /> },
  ];
  const headerActions: PageHeaderAction[] = [
    ...(domain.selectedSubject && lessonTab ? [
      {
        kind: 'save' as const, key: 'lesson-save',
        onClick: () => window.dispatchEvent(new Event('lesson-plan-save')),
        title: '저장', ariaLabel: '저장',
      },
    ] : []),
    ...(domain.selectedSubject && domain.activeTab === 'lesson-plans' ? [
      {
        kind: 'link' as const, key: 'lesson-journal-link',
        onClick: () => window.dispatchEvent(new Event('lesson-plan-link')),
        title: domain.selectedSubject.has_lesson_source ? '수업 일지 엑셀 연결 관리' : '수업 일지 엑셀 연결',
      },
      {
        kind: 'refresh' as const, key: 'lesson-refresh',
        onClick: () => window.dispatchEvent(new Event('lesson-plan-refresh')),
        title: '새로고침', ariaLabel: '새로고침',
      },
      {
        kind: 'download' as const, key: 'lesson-download',
        onClick: () => window.dispatchEvent(new Event('lesson-plan-download')),
        title: '차시별 진도계획 다운로드', ariaLabel: '차시별 진도계획 다운로드',
      },
    ] : []),
    ...(ratioSubject?.has_source ? [{
      kind: 'download' as const, key: 'ratio-source-download',
      onClick: () => void downloadDomainSource(ratioSubject),
      title: '반영비율/만점관리 원본 다운로드',
    }] : []),
    ...(domain.selectedSubject && !lessonTab && !standardsSubject ? [{
      kind: 'save' as const, key: 'save',
      loading: domain.saving,
      onClick: domain.handleSave,
      disabled: domain.saving || (!domain.selectedDomain && domain.subjectDomainsStatus !== 'ready'),
      title: DOMAIN_PAGE_TEXT.saveLabel,
      ariaLabel: DOMAIN_PAGE_TEXT.saveLabel,
    }] : []),
    ...backupActions,
  ];

  return {
    sidebar: {
      title: DOMAIN_PAGE_TEXT.sidebarTitle,
      upload: {
        label: DOMAIN_PAGE_TEXT.uploadLabel,
        loading: domain.uploadingDomains,
        input: <input ref={domain.domainsFileRef} type="file" className="hidden" accept=".xlsx" onChange={domain.handleDomainsUpload} disabled={domain.uploadingDomains}/>,
      },
      notices: [
        {
          type: 'guide' as const,
          visible: domain.showGuide,
          title: DOMAIN_PAGE_TEXT.guideTitle,
          lines: [...DOMAIN_PAGE_TEXT.guideLines],
          onDismiss: domain.hideGuide,
        },
        { type: 'message' as const, visible: !!domain.uploadMessage, tone: 'success' as const, text: domain.uploadMessage },
        { type: 'message' as const, visible: !!domain.uploadError, tone: 'error' as const, text: domain.uploadError },
      ],
      tree: {
        nodes: domain.domainTree.visibleTree,
        empty: {
          icon: <School size={32} />,
          message: <>{DOMAIN_PAGE_TEXT.emptyTreeMessageLines[0]}<br />{DOMAIN_PAGE_TEXT.emptyTreeMessageLines[1]}</>,
          addYear: true,
          onAddYear: () => domain.domainTree.addNode(),
        },
        addYear: true,
        onAddYear: () => domain.domainTree.addNode(),
        node: domain.domainTree.nodeConfig,
      },
    },
    header: {
      title: domain.selectedDomain || domain.selectedSubject?.subject,
      actions: written.active ? written.actions : headerActions,
    },
    tabs: domain.selectedSubject ? {
      value: domain.activeTab,
      tabs: written.active ? [
        { value: 'written-items' as const, label: '문항정보표', icon: <ClipboardCheck size={14}/> },
        { value: 'written-paper' as const, label: '원안지 관리', icon: <FileText size={14}/> },
      ] : domain.selectedDomain ? domainTabs : subjectTabs,
      onChange: (value: DomainTab) => {
        if (value === domain.activeTab) return;
        if (useRecordsUnsavedStore.getState().hasUnsavedChanges && !confirm('저장되지 않은 변경 사항이 있습니다. 이동하시겠습니까?')) return;
        domain.setActiveTab(value);
      },
    } : undefined,
    writtenContent: written.active ? written.content : null,
    backupRevision: domain.backupRevision,
    subjectStandardsContent: standardsSubject ? (
      <SubjectStandards key={JSON.stringify([standardsSubject.year, standardsSubject.semester, standardsSubject.grade, standardsSubject.subject])} subject={standardsSubject} />
    ) : null,
    contentProps: {
      selectedSubject: domain.selectedSubject,
      selectedDomain: domain.selectedDomain,
      activeTab: domain.activeTab,
      isCustomDomain: domain.isCustomDomain,
      subjectDomains: {
        prompt: {
          label: '평가 영역 AI 채팅',
          generateLabel: '반영',
          placeholder: '예: 지필 2개와 수행평가 1개로 구성해 줘',
          messages: domain.subjectDomainsChat,
          draft: domain.subjectDomainsDraft,
          onDraftChange: domain.setSubjectDomainsDraft,
          onSend: domain.handleSubjectDomainsChatSend,
          onGenerate: domain.handleGenerateSubjectDomains,
          onClearChat: domain.clearSubjectDomainsChat,
          generating: domain.generatingSubjectDomains,
          chatting: domain.chattingSubjectDomains,
          disabled: !aiEnabled,
        },
        status: domain.subjectDomainsStatus,
        rows: domain.allSubjectDomains,
        uploaded: domain.subjectHasUploadedFile,
        ratioError: domain.subjectAssessmentRatioError,
        invalidRatio: domain.subjectAssessmentRatioInvalid,
        isLocked: domain.isLockedSubjectDomainRow,
        onUpdate: domain.updateSubjectDomainRow,
        onRemove: domain.removeSubjectDomainRow,
        onMove: domain.moveSubjectDomainRow,
        onAdd: domain.addSubjectDomainRow,
      },
      achievementStandards: domain.achievementStandards,
      standardsMetaPrompt: domain.standardsMetaPrompt,
      setStandardsMetaPrompt: domain.setStandardsMetaPrompt,
      domainAiChats: domain.domainAiChats,
      domainAiDrafts: domain.domainAiDrafts,
      chattingDomainAi: domain.chattingDomainAi,
      setDomainAiDraft: domain.setDomainAiDraft,
      handleDomainAiChatSend: domain.handleDomainAiChatSend,
      clearDomainAiChat: domain.clearDomainAiChat,
      generatingStandards: domain.generatingStandards,
      handleGenerateStandards: domain.handleGenerateStandards,
      addStandardRef: domain.addStandardRef,
      standardRefs: domain.standardRefs,
      uniqueStandardDomains: domain.uniqueStandardDomains,
      uniqueCodesForDomain: domain.uniqueCodesForDomain,
      updateStandardRefDomain: domain.updateStandardRefDomain,
      updateStandardRefCode: domain.updateStandardRefCode,
      removeStandardRef: domain.removeStandardRef,
      evalItems: domain.evalItems,
      currentMaxScore: domain.currentMaxScore,
      calculatedScore: domain.calculatedScore,
      isScoreMismatch: domain.isScoreMismatch,
      updateEvalItem: domain.updateEvalItem,
      evalMetaPrompts: domain.evalMetaPrompts,
      setEvalMetaPrompts: domain.setEvalMetaPrompts,
      setIsDirty: domain.setIsDirty,
      handleGenerateEvalItems: domain.handleGenerateEvalItems,
      generatingEval: domain.generatingEval,
      handleGenerateEvalRubrics: domain.handleGenerateEvalRubrics,
      addEvalItem: domain.addEvalItem,
      evalChecked: domain.evalChecked,
      setEvalChecked: domain.setEvalChecked,
      removeEvalItem: domain.removeEvalItem,
      moveEvalItem: domain.moveEvalItem,
      commentsMetaPrompts: domain.commentsMetaPrompts,
      setCommentsMetaPrompts: domain.setCommentsMetaPrompts,
      handleGenerateCommentsItems: domain.handleGenerateCommentsItems,
      generatingComments: domain.generatingComments,
      handleGenerateCommentsCriteria: domain.handleGenerateCommentsCriteria,
      addDomainCommentsItem: domain.addDomainCommentsItem,
      commentsItems: domain.commentsItems,
      commentsChecked: domain.commentsChecked,
      setCommentsChecked: domain.setCommentsChecked,
      updateCommentsItem: domain.updateCommentsItem,
      removeCommentsItem: domain.removeCommentsItem,
      moveCommentsItem: domain.moveCommentsItem,
      subjectCommentsPrompt: domain.subjectCommentsPrompt,
      updateSubjectCommentsPrompt: domain.updateSubjectCommentsPrompt,
      subjectCommentsChat: domain.subjectCommentsChat,
      subjectCommentsDraft: domain.subjectCommentsDraft,
      setSubjectCommentsDraft: domain.setSubjectCommentsDraft,
      chattingSubjectComments: domain.chattingSubjectComments,
      generatingSubjectComments: domain.generatingSubjectComments,
      handleSubjectCommentsChatSend: domain.handleSubjectCommentsChatSend,
      handleGenerateSubjectComments: domain.handleGenerateSubjectComments,
      clearSubjectCommentsChat: domain.clearSubjectCommentsChat,
      aiEnabled,
      assignmentGuideFileRef: domain.assignmentGuideFileRef,
      assignmentResourceFileRef: domain.assignmentResourceFileRef,
      assignmentConfig: domain.assignmentConfig,
      assignmentResources: domain.assignmentResources,
      assignmentClasses: domain.assignmentClasses,
      assignmentLoading: domain.assignmentLoading,
      assignmentUploading: domain.assignmentUploading,
      updateAssignmentConfig: domain.updateAssignmentConfig,
      saveAssignmentConfig: domain.saveAssignmentConfig,
      handleAssignmentGuideUpload: domain.handleAssignmentGuideUpload,
      handleAssignmentResourceUpload: domain.handleAssignmentResourceUpload,
      addAssignmentResourceLink: domain.addAssignmentResourceLink,
      deleteAssignmentResource: domain.deleteAssignmentResource,
    },
  };
}
