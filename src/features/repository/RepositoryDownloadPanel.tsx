'use client';

import { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';

export interface RepositoryAsset {
  path: string;
  kind: 'image' | 'archive';
  checkoutIds: string[];
}

export function RepositoryDownloadPanel({ asset, apiBase, onClose }: {
  asset: RepositoryAsset; apiBase: string; onClose(): void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<string>();
  const [error, setError] = useState<string>();
  const filename = asset.path.split('/').at(-1)!;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const reader = new FileReader();
    setError(undefined);
    setPreview(undefined);
    async function download() {
      for (const checkoutId of asset.checkoutIds) {
        const query = new URLSearchParams({ checkoutId, path: asset.path, format: 'download' });
        const response = await fetch(`${apiBase}/repository/file?${query}`, { signal, cache: 'no-store' });
        if (response.status === 404) continue;
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          throw new Error(data?.error || 'Could not read this file.');
        }
        const mime = response.headers.get('content-type') || '';
        if (asset.kind === 'image' ? !mime.startsWith('image/') : mime !== 'application/octet-stream') {
          throw new Error('This session’s repository server did not return the requested file.');
        }
        const data = await response.blob();
        if (signal.aborted) return;
        if (asset.kind === 'image') {
          // Even a sandboxed download's text is user-controlled. A data URL keeps image contents in an opaque origin.
          reader.onload = () => { if (!signal.aborted) setPreview(String(reader.result)); };
          reader.onerror = () => { if (!signal.aborted) setError('The image could not be downloaded.'); };
          reader.readAsDataURL(data);
        } else {
          const url = URL.createObjectURL(data);
          const link = document.createElement('a');
          link.href = url;
          link.download = filename;
          link.click();
          URL.revokeObjectURL(url);
          onClose();
        }
        return;
      }
      throw new Error('File not found. Ask for a link to a file in this repository.');
    }
    void download().catch(reason => { if (!signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not read this file.'); });
    return () => { controller.abort(); reader.abort(); };
  }, [asset, apiBase, attempt, filename, onClose]);

  return <Dialog open onClose={onClose} aria-label={filename} maxWidth="lg">
    <DialogTitle sx={{ overflowWrap: 'anywhere' }}>{filename}</DialogTitle>
    <DialogContent>
      {error ? <div role="alert">{error}</div> : preview
        ? <img src={preview} alt={filename} style={{ display: 'block', maxWidth: '100%', maxHeight: '65vh', objectFit: 'contain' }}
          onError={() => setError('This image could not be displayed.')} />
        : <div role="status">Downloading…</div>}
    </DialogContent>
    <DialogActions>
      {error && <Button onClick={() => setAttempt(value => value + 1)}>Try again</Button>}
      {preview && <Button component="a" href={preview} download={filename}>Download</Button>}
      <Button onClick={onClose}>Close</Button>
    </DialogActions>
  </Dialog>;
}
