import { useEffect, useState } from 'react';

import { api } from '@/shared/api';
import { registerSessionCacheReset } from '@/shared/sessionCache';

// Cache only authenticated image bytes, never response headers or credentials.
// Keep snapshots independent when Claude overwrites a file in a later read.
const MAX_BYTES = 128 * 1024 * 1024;
const MAX_IMAGES = 512;
const MAX_CONCURRENT = 4;
const images = new Map<string, Blob>();
const pending = new Map<string, Promise<Blob>>();
const queue: Array<() => void> = [];
let active = 0;
let bytes = 0;
let session = new AbortController();

registerSessionCacheReset(() => {
  session.abort();
  session = new AbortController();
  images.clear();
  pending.clear();
  bytes = 0;
});

function forget(key: string) {
  bytes -= images.get(key)?.size ?? 0;
  images.delete(key);
}

function remember(key: string, blob: Blob) {
  if (blob.size > MAX_BYTES) return;
  forget(key);
  images.set(key, blob);
  bytes += blob.size;
  while (bytes > MAX_BYTES || images.size > MAX_IMAGES) {
    forget(images.keys().next().value!);
  }
}

async function download(projectId: string, path: string, signal: AbortSignal) {
  // A burst of parallel reads can overload a slow tunnel. Share slots across rows.
  if (active >= MAX_CONCURRENT) await new Promise<void>(resolve => queue.push(resolve));
  else active++;
  try {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const response = await api.readFileBlob(projectId, path, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      }).catch(() => null);
      if (response?.ok) {
        const blob = await response.blob().catch(() => null);
        if (blob?.size) return blob;
      } else if (response && response.status < 500 && ![408, 429].includes(response.status)) {
        throw new Error('Image unavailable');
      }
      if (attempt >= 2 || signal.aborted) throw new Error('Image load failed');
      await new Promise(resolve => setTimeout(resolve, 350 * 3 ** attempt));
    }
  } finally {
    const next = queue.shift();
    if (next) next();
    else active--;
  }
}

function load(key: string, projectId: string, path: string) {
  const cached = images.get(key);
  if (cached) {
    remember(key, cached);
    return Promise.resolve(cached);
  }
  const existing = pending.get(key);
  if (existing) return existing;
  const signal = session.signal;
  const request = download(projectId, path, signal).then(blob => {
    signal.throwIfAborted();
    // Generic octet-stream is common for scratch files. SVG needs a MIME type.
    const image = /\.svg$/i.test(path) ? blob.slice(0, blob.size, 'image/svg+xml') : blob;
    remember(key, image);
    return image;
  }).finally(() => {
    if (pending.get(key) === request) pending.delete(key);
  });
  pending.set(key, request);
  return request;
}

/** The transcript virtualizes rows. Each mount owns its URL, while the local
 * blob and any in-flight request survive scrolling and history rehydration. */
export function useViewedImage(projectId: string, readKey: string, path: string, visible: boolean) {
  const key = JSON.stringify([projectId, readKey, path]);
  // The thumbnail is keyed by read and path. Only retry a decode failure once automatically.
  const [revision, setRevision] = useState(0);
  // Keep the blob for opening the same snapshot in the sidebar without downloading again.
  const [image, setImage] = useState<{ url: string; blob: Blob } | null>(null);
  // A failed load is distinct from a thumbnail that hasn't entered the viewport.
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let disposed = false;
    let url: string | undefined;
    load(key, projectId, path).then(blob => {
      if (disposed) return;
      url = URL.createObjectURL(blob);
      setImage({ url, blob });
    }).catch(() => {
      if (!disposed) setFailed(true);
    });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [key, projectId, path, visible, revision]);

  function retry() {
    setFailed(false);
    setRevision(value => value + 1);
  }

  function decodeFailed() {
    if (images.get(key) === image?.blob) forget(key);
    setImage(null);
    if (revision === 0) retry();
    else setFailed(true);
  }

  return { image, failed, retry, decodeFailed };
}
