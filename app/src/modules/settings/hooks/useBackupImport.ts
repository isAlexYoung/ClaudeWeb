import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type { BackupImportStatus } from '@/shared/types';

const POLL_INTERVAL_MS = 1000;
const UPLOAD_ATTEMPTS = 3;
const FINGERPRINT_SAMPLE_BYTES = 64 * 1024;

type BackupImportView =
  | { step: 'idle' }
  | { step: 'uploading'; sentBytes: number; totalBytes: number; resumed: boolean }
  | { step: 'server'; status: BackupImportStatus };

class BackupRequestError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

async function errorCodeOf(response: Response): Promise<string> {
  try {
    const data = await response.json() as { error?: { code?: unknown } };
    return typeof data?.error?.code === 'string' ? data.error.code : 'BACKUP_REQUEST_FAILED';
  } catch {
    return 'BACKUP_REQUEST_FAILED';
  }
}

async function readStatus(response: Response): Promise<BackupImportStatus> {
  if (!response.ok) throw new BackupRequestError(await errorCodeOf(response));
  return await response.json() as BackupImportStatus;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}

function fnv1aHex(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index];
    h1 ^= byte;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= byte ^ (index & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer().then((buffer) => new Uint8Array(buffer));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read file slice'));
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * Computes a fast, deterministic fingerprint for a selected file from its
 * metadata plus head/tail byte samples so re-selecting the same large archive
 * after a network drop or partial failure resumes on the server instead of
 * re-uploading from byte 0.
 */
async function computeUploadKey(file: File): Promise<string> {
  const headBlob = file.slice(0, Math.min(file.size, FINGERPRINT_SAMPLE_BYTES));
  const tailStart = Math.max(0, file.size - FINGERPRINT_SAMPLE_BYTES);
  const tailBlob = tailStart > 0 ? file.slice(tailStart, file.size) : new Blob([]);
  const [headBytes, tailBytes] = await Promise.all([readBlobBytes(headBlob), readBlobBytes(tailBlob)]);
  const meta = new TextEncoder().encode(`${file.name}\0${file.size}\0${file.lastModified}\0`);
  const combined = new Uint8Array(meta.length + headBytes.byteLength + tailBytes.byteLength);
  combined.set(meta, 0);
  combined.set(headBytes, meta.length);
  combined.set(tailBytes, meta.length + headBytes.byteLength);

  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    try {
      const digest = await crypto.subtle.digest('SHA-256', combined);
      return `v1-${file.size}-${bytesToHex(new Uint8Array(digest)).slice(0, 32)}`;
    } catch {
      // Fall back to synchronous hash in restricted/non-secure contexts.
    }
  }
  return `v1-${file.size}-${fnv1aHex(combined)}`;
}

/** Sends one piece, retrying dropped connections and temporary gateway errors. */
async function uploadChunk(importId: string, index: number, chunk: Blob): Promise<void> {
  let lastCode = 'BACKUP_NETWORK';
  for (let attempt = 0; attempt < UPLOAD_ATTEMPTS; attempt += 1) {
    let response: Response;
    try {
      response = await api.backup.uploadChunk(importId, index, chunk);
    } catch {
      lastCode = 'BACKUP_NETWORK';
      continue;
    }
    if (response.ok) return;
    lastCode = await errorCodeOf(response);
    if (response.status < 500) break;
  }
  throw new BackupRequestError(lastCode);
}

/**
 * Drives one backup or local `.claude` import for the settings backup tab:
 * uploads the file in resumable pieces, then follows the server through
 * reading, password, preview, retry and import by polling its status.
 */
export function useBackupImport() {
  // Which step the tab shows; after the upload it mirrors the server's status.
  const [view, setView] = useState<BackupImportView>({ step: 'idle' });
  // A failure in the browser or a refused request, shown above the drop zone.
  const [requestError, setRequestError] = useState<string | null>(null);
  const importIdRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);

  const fail = useCallback((error: unknown) => {
    setRequestError(error instanceof BackupRequestError ? error.code : 'BACKUP_NETWORK');
  }, []);

  useEffect(() => () => {
    // Leaving the tab stops the upload loop; partial uploads remain resumable on the server until TTL.
    cancelledRef.current = true;
  }, []);

  const serverState = view.step === 'server' ? view.status.state : null;
  useEffect(() => {
    if (serverState !== 'reading' && serverState !== 'importing') return undefined;
    const timer = window.setTimeout(() => {
      const importId = importIdRef.current;
      if (!importId) return;
      api.backup.status(importId)
        .then(readStatus)
        .then((status) => {
          if (!cancelledRef.current) setView({ step: 'server', status });
        })
        .catch((error: unknown) => {
          if (cancelledRef.current) return;
          fail(error);
          // Keep polling: a dropped request does not stop the server-side step.
          setView((current) => (current.step === 'server' ? { step: 'server', status: { ...current.status } } : current));
        });
    }, POLL_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [view, serverState, fail]);

  const start = useCallback(async (file: File) => {
    cancelledRef.current = false;
    importIdRef.current = null;
    setRequestError(null);
    setView({ step: 'uploading', sentBytes: 0, totalBytes: file.size, resumed: false });
    try {
      const uploadKey = await computeUploadKey(file);
      if (cancelledRef.current) return;
      const created = await api.backup.createImport(file.size, uploadKey);
      if (!created.ok) throw new BackupRequestError(await errorCodeOf(created));
      const { importId, chunkSize, received = 0, resumed = false } = await created.json() as {
        importId: string;
        chunkSize: number;
        received?: number;
        resumed?: boolean;
      };
      importIdRef.current = importId;
      const initialReceived = Math.min(Math.max(0, received), file.size);
      const startIndex = initialReceived >= file.size ? Math.ceil(file.size / chunkSize) : Math.floor(initialReceived / chunkSize);
      const startOffset = startIndex * chunkSize;
      if (startOffset > 0 || resumed) {
        setView({
          step: 'uploading',
          sentBytes: Math.min(initialReceived, file.size),
          totalBytes: file.size,
          resumed: Boolean(resumed && initialReceived > 0),
        });
      }
      for (let index = startIndex, offset = startOffset; offset < file.size; index += 1, offset += chunkSize) {
        if (cancelledRef.current) return;
        await uploadChunk(importId, index, file.slice(offset, offset + chunkSize));
        if (cancelledRef.current) return;
        setView({
          step: 'uploading',
          sentBytes: Math.min(offset + chunkSize, file.size),
          totalBytes: file.size,
          resumed: Boolean(resumed && initialReceived > 0),
        });
      }
      const status = await readStatus(await api.backup.preview(importId));
      if (!cancelledRef.current) setView({ step: 'server', status });
    } catch (error) {
      if (cancelledRef.current) return;
      fail(error);
      setView({ step: 'idle' });
    }
  }, [fail]);

  const submitPassword = useCallback(async (password: string) => {
    const importId = importIdRef.current;
    if (!importId) return;
    setRequestError(null);
    try {
      setView({ step: 'server', status: await readStatus(await api.backup.preview(importId, password)) });
    } catch (error) {
      fail(error);
    }
  }, [fail]);

  /** Re-scans an already-uploaded archive on the server after a partial failure without re-uploading. */
  const retry = useCallback(async () => {
    const importId = importIdRef.current;
    if (!importId) return;
    setRequestError(null);
    try {
      setView({ step: 'server', status: await readStatus(await api.backup.preview(importId)) });
    } catch (error) {
      fail(error);
    }
  }, [fail]);

  const apply = useCallback(async (projectIds: string[], projectTargets?: Record<string, string>) => {
    const importId = importIdRef.current;
    if (!importId) return;
    setRequestError(null);
    try {
      const response = projectTargets && Object.keys(projectTargets).length > 0
        ? await api.backup.apply(importId, projectIds, projectTargets)
        : await api.backup.apply(importId, projectIds);
      setView({ step: 'server', status: await readStatus(response) });
    } catch (error) {
      fail(error);
    }
  }, [fail]);

  const reset = useCallback(() => {
    const importId = importIdRef.current;
    cancelledRef.current = true;
    importIdRef.current = null;
    setRequestError(null);
    setView({ step: 'idle' });
    // Best effort: a finished import has already removed its upload.
    if (importId) void api.backup.cancel(importId).catch(() => undefined);
  }, []);

  return { view, requestError, start, submitPassword, retry, apply, reset };
}
