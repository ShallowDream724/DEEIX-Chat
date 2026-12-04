import { readData, type SessionHost } from '../session/host';
import type { AdminRow } from './admin-types';

export async function adminRequest(session: SessionHost, path: string, method = 'GET', body?: AdminRow | FormData, signal?: AbortSignal) {
  const response = await session.request(`/api/v1${path}`, {
    method, signal, body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined;
  return path === '/version' && response.ok ? response.json() as Promise<unknown> : readData<unknown>(response);
}
