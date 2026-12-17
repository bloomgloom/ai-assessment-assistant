import { useRef, useState, type ChangeEvent } from 'react';
import { isAxiosError, type AxiosResponse } from 'axios';
import { downloadFilename } from '../lib/backupFilename';
import { saveBlob } from '../lib/desktopFiles';
import { hasSaveChanges } from '../lib/saveChanges';

export type RecordAction = 'save' | 'backup' | 'restore';
type FailureMessage = string | ((detail: string) => string);

function errorDetail(error: unknown): string {
  if (isAxiosError<{ error?: unknown }>(error)) {
    const detail = error.response?.data?.error;
    if (typeof detail === 'string' && detail) return detail;
  }
  return error instanceof Error ? error.message : String(error ?? '');
}

export function useRecordActions() {
  const running = useRef(false);
  const [activeAction, setActiveAction] = useState<RecordAction | null>(null);

  const run = async (action: RecordAction, perform: () => Promise<string | void>, failureMessage: FailureMessage) => {
    if (running.current) return;
    running.current = true;
    setActiveAction(action);
    try {
      const message = await perform();
      if (message) alert(message);
    } catch (error) {
      alert(typeof failureMessage === 'function' ? failureMessage(errorDetail(error)) : failureMessage);
    } finally {
      running.current = false;
      setActiveAction(null);
    }
  };

  const save = <Result>({ hasChanges, validate, persist, onSaved, failureMessage }: {
    hasChanges: boolean;
    validate?: () => string | undefined;
    persist: () => Promise<Result>;
    onSaved: (result: Result) => void | Promise<void>;
    failureMessage: FailureMessage;
  }) => {
    if (running.current || !hasSaveChanges(hasChanges)) return;
    const invalid = validate?.();
    if (invalid) return alert(invalid);
    return run('save', async () => {
      const result = await persist();
      await onSaved(result);
      return '저장되었습니다.';
    }, failureMessage);
  };

  const backup = ({ exportFile, fallbackFilename, failureMessage }: {
    exportFile: () => Promise<Pick<AxiosResponse<Blob>, 'data' | 'headers'>>;
    fallbackFilename: string;
    failureMessage: FailureMessage;
  }) => run('backup', async () => {
    const { data, headers } = await exportFile();
    const disposition = headers['content-disposition'];
    await saveBlob(downloadFilename(typeof disposition === 'string' ? disposition : '', fallbackFilename), data);
  }, failureMessage);

  const restore = (event: ChangeEvent<HTMLInputElement>, { confirmation, restoreFile, failureMessage }: {
    confirmation: string;
    restoreFile: (file: File) => Promise<string | void>;
    failureMessage: FailureMessage;
  }) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || running.current || !confirm(confirmation)) return;
    return run('restore', () => restoreFile(file), failureMessage);
  };

  return { activeAction, save, backup, restore };
}
