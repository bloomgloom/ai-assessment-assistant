import { RefObject, useState } from 'react';
import { criteriaApi } from '../../lib/api';
import { useOverwriteUpload } from '../../hooks/useOverwriteUpload';
import { DOMAIN_UPLOAD_TEXT } from './constants';

interface UseDomainDomainsUploadOptions {
  inputRef: RefObject<HTMLInputElement>;
  onUploaded: (target: { year: number; semester: number; grade: number; subject: string }) => Promise<void>;
}

export function useDomainDomainsUpload({
  inputRef,
  onUploaded,
}: UseDomainDomainsUploadOptions) {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { uploading, handleUpload } = useOverwriteUpload({
    inputRef,
    upload: (file, overwrite) => criteriaApi.uploadDomains(file, overwrite),
    getConflictMessage: DOMAIN_UPLOAD_TEXT.conflictConfirm,
    onBeforeUpload: () => {
      setMessage(null);
      setError(null);
    },
    onSuccess: async (res) => {
      const data = res.data;
      setMessage(DOMAIN_UPLOAD_TEXT.successMessage(data));
      await onUploaded(data);
    },
    onError: setError,
  });

  return { uploading, message, error, handleUpload };
}
