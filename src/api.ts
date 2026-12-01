import type { Asset, StudioPrinterModel, StudioReview, Workshop } from '../shared/contracts.ts';

const gateway = (import.meta.env.VITE_GATEWAY_URL ?? '').replace(/\/$/, '');
const base = gateway + '/api/v1';

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(base + path, options);
  if (!response.ok) {
    const value = await response.json().catch(() => ({}));
    throw new Error(value.error ?? 'The workshop could not complete this request.');
  }
  return response.json();
}

export const gatewayUrl = (path: string) => gateway + path;
export const fileUrl = (id: string) => `${base}/assets/${id}/file`;
export const workshop = () => request<Workshop>('/workshop');
export const studioReview = (jobId: string, signal: AbortSignal) =>
  request<StudioReview & { studioAvailable: boolean }>(`/queue/${jobId}/studio`, { signal });
export const openInStudio = (jobId: string, sha256: string, printer: StudioPrinterModel) =>
  request<{ status: 'open-requested' }>(`/queue/${jobId}/studio`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sha256, printer, confirmed: true }),
  });
export const upload = (file: File) => request<Asset>('/assets?' + new URLSearchParams({ filename: file.name }), {
  method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
});
export const update = (path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: object) =>
  request<Workshop>(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined });
