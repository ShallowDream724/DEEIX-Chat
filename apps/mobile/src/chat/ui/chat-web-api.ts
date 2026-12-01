import { readData } from '../../session/host';
import { httpOrigin } from '../../workspace/workspaceRoutes';

export async function requestData<T>(request: (path: string, init?: RequestInit) => Promise<Response>, path: string, init?: RequestInit): Promise<T> {
  return readData<T>(await request(path, init));
}

export function resolveHttpURL(origin: string, value?: string | null): string | undefined {
  const input = value?.trim();
  if (!input || /[\u0000-\u001f\\]/.test(input)) return;
  if (/^https?:\/\//i.test(input)) return httpOrigin(input) ? input : undefined;
  const server = httpOrigin(origin);
  if (!server || /^([a-z][a-z\d+.-]*:|\/\/)/i.test(input)) return;
  return `${server}/${input.replace(/^\//, '')}`;
}
