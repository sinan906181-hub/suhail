import { useEffect, useState } from 'react';
import { Download, FileText } from 'lucide-react';
import { getAuthToken, resolveApiUrl } from '../lib/api';
import type { MessageAttachment } from '../types';

interface MessageAttachmentViewProps {
  attachment: MessageAttachment;
  isMine?: boolean;
  isAdmin?: boolean;
  compact?: boolean;
}

function resolveScopedAttachmentUrl(rawUrl: string, isAdmin: boolean): string {
  if (isAdmin && rawUrl.startsWith('/api/student/attachments/')) {
    return rawUrl.replace('/api/student/attachments/', '/api/admin/attachments/');
  }
  return rawUrl;
}

async function fetchAttachmentBlob(url: string): Promise<Blob> {
  const token = getAuthToken();
  const res = await fetch(resolveApiUrl(url), {
    credentials: 'include',
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.blob();
}

export function MessageAttachmentView({
  attachment,
  isMine = false,
  isAdmin = false,
  compact = false,
}: MessageAttachmentViewProps) {
  const scopedUrl = resolveScopedAttachmentUrl(attachment.data, isAdmin);
  const isDataUrl = scopedUrl.startsWith('data:');
  const isImage = attachment.type.startsWith('image/');

  const [imageObjectUrl, setImageObjectUrl] = useState<string | null>(
    isDataUrl && isImage ? scopedUrl : null
  );
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!isImage) return;
    if (isDataUrl) {
      setImageObjectUrl(scopedUrl);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;
    const inlineUrl = `${scopedUrl}${scopedUrl.includes('?') ? '&' : '?'}inline=1`;

    fetchAttachmentBlob(inlineUrl)
      .then((blob) => {
        if (cancelled) return;
        createdUrl = URL.createObjectURL(blob);
        setImageObjectUrl(createdUrl);
      })
      .catch(() => {
        if (!cancelled) setImageObjectUrl(null);
      });

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [isDataUrl, isImage, scopedUrl]);

  async function handleDownload() {
    if (downloading) return;
    if (isDataUrl) {
      const a = document.createElement('a');
      a.href = scopedUrl;
      a.download = attachment.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }

    setDownloading(true);
    try {
      const blob = await fetchAttachmentBlob(scopedUrl);
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = attachment.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
    } catch {
      // Ignore failed download
    } finally {
      setDownloading(false);
    }
  }

  if (isImage) {
    return (
      <button
        type="button"
        onClick={handleDownload}
        title={`Download ${attachment.name}`}
        className="block rounded-xl overflow-hidden border border-black/10 text-left cursor-pointer max-w-full"
      >
        {imageObjectUrl ? (
          <img
            src={imageObjectUrl}
            alt={attachment.name}
            className={`${compact ? 'max-h-36' : 'max-h-60'} w-auto max-w-full object-cover`}
          />
        ) : (
          <div className="px-3 py-2 text-xs text-slate-500 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 flex items-center gap-2">
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate max-w-[180px]">{attachment.name}</span>
          </div>
        )}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={handleDownload}
      disabled={downloading}
      title={`Download ${attachment.name}`}
      className={`flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-medium border cursor-pointer disabled:opacity-60 max-w-full ${
        isMine
          ? 'bg-black/15 border-white/20 text-white'
          : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
      }`}
    >
      <FileText className="w-4 h-4 shrink-0" />
      <span className="truncate max-w-[180px]">{attachment.name}</span>
      <Download className="w-3.5 h-3.5 shrink-0" />
    </button>
  );
}
