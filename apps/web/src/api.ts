import { AccessSessionExpiredError } from '@todontist/client';

export { AccessSessionExpiredError };

/** Plain JSON GET/POST to the API for things outside the sync protocol (uploads, history). */
export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    credentials: 'same-origin',
    redirect: 'manual',
    headers: { accept: 'application/json', ...init.headers },
  });
  if (res.type === 'opaqueredirect' || res.status === 401) throw new AccessSessionExpiredError();
  if (!res.ok) throw new Error(`API ${path} failed: ${res.status}`);
  return (await res.json()) as T;
}

export interface UploadedFile {
  uploadId: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  url: string;
}

/** Uploads a file (max 100 MB) and returns the attachment to put on a comment. */
export async function uploadFile(file: File): Promise<UploadedFile> {
  const body = new FormData();
  body.append('file', file, file.name);
  return apiFetch<UploadedFile>('/uploads', { method: 'POST', body });
}
