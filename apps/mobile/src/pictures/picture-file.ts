import { File } from 'expo-file-system';
import { fetch as nativeFetch } from 'expo/fetch';
import { cacheResponse } from '../chat/ui/cache-file';
import { resolveHttpURL } from '../chat/ui/chat-web-api';
import { isPrivatePicturePath, localPictureURI } from '../chat/ui/message-attachment-source';
import type { ChatLocalAttachment, ChatMessageAttachment } from '../chat/runtime/types';
import type { MobileSession } from '../session/types';
import { createSessionCacheFile, discardSessionCacheFile } from '../workspace/session-cache';
import { httpOrigin } from '../workspace/workspaceRoutes';

export type PictureFrame = { x: number; y: number; width: number; height: number };
export type PictureSource =
  ({ uri: string; name: string; mimeType?: string } | { attachment: ChatMessageAttachment }) & { frame?: PictureFrame };

type PictureFile = { file: File; name: string; mimeType: string; owned: boolean };

const extensions: Readonly<Record<string, string>> = {
  'image/apng': 'apng', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/gif': 'gif',
  'image/heic': 'heic', 'image/heif': 'heif', 'image/jpeg': 'jpg', 'image/png': 'png',
  'image/webp': 'webp', 'image/svg+xml': 'svg',
};

export function pictureName(source: PictureSource): string {
  return ('attachment' in source ? source.attachment.fileName : source.name).trim() || '图片';
}

export function pictureThumbnailIdentity(source: PictureSource, origin: string): string | undefined {
  const attachment = 'attachment' in source ? source.attachment : undefined;
  const uri = 'uri' in source ? source.uri : attachment?.fileURL;
  if (uri && localPictureURI.test(uri)) return uri;
  if (attachment?.fileID) return `file-id:${attachment.fileID}`;
  return resolveHttpURL(origin, uri);
}

function resolveMimeType(name: string, mimeType?: string | null): string {
  const contentType = mimeType?.split(';')[0].trim().toLowerCase();
  if (contentType?.startsWith('image/')) return contentType;
  const extension = name.match(/\.([a-z0-9]+)(?:$|[?#])/i)?.[1]?.toLowerCase().replace(/^jpe?g$/, 'jpg');
  return Object.entries(extensions).find(([, ext]) => ext === extension)?.[0] ?? 'application/octet-stream';
}

function nameWithExtension(value: string, mimeType: string) {
  const safeName = value.replace(/[<>:"/\\|?*%\u0000-\u001f]/g, '_').trim().replace(/^\.+|[. ]+$/g, '');
  const ext = safeName.match(/\.([a-z\d]{1,9})$/i)?.[1];
  const extension = ext || extensions[mimeType];
  const base = ext ? safeName.slice(0, -(ext.length + 1)) : safeName;
  return Array.from(base || '图片').slice(0, 56).join('') + (extension ? `.${extension}` : '');
}

export async function loadPicture(source: PictureSource, session: MobileSession, signal: AbortSignal, maxBytes?: number, options?: { preview: boolean }): Promise<PictureFile> {
  const attachment = 'attachment' in source ? source.attachment : undefined;
  const inputURI = 'uri' in source ? source.uri : attachment?.fileURL;
  const inputName = pictureName(source);
  const declaredMime = 'uri' in source ? source.mimeType : attachment?.mimeType;
  const nameHint = resolveMimeType(inputName, declaredMime);
  const sourceMimeType = nameHint === 'application/octet-stream' && inputURI ? resolveMimeType(inputURI) : nameHint;
  if (inputURI && /^(?:file|content):\/\//i.test(inputURI)) {
    return { file: new File(inputURI), name: nameWithExtension(inputName, sourceMimeType), mimeType: sourceMimeType, owned: false };
  }

  let response: Response;
  if (attachment?.fileID) {
    response = await session.request(`/api/v1/files/${encodeURIComponent(attachment.fileID)}/content`, { signal });
  } else {
    const url = resolveHttpURL(session.origin, inputURI);
    if (!url) throw new Error('这张图片无法加载。');
    const parsed = new URL(url);
    const servicePath = httpOrigin(url) === session.origin && parsed.pathname.startsWith('/api/v1/');
    if (servicePath && (!options?.preview || isPrivatePicturePath(parsed.pathname))) {
      response = await session.request(`${parsed.pathname}${parsed.search}`, { signal });
    } else {
      // Images linked by a reply can point anywhere. Download them without
      // passing a bearer, WebView cookie or any other session material.
      response = await nativeFetch(url, { signal, credentials: 'omit' }) as unknown as Response;
    }
  }
  const responseType = resolveMimeType(inputName, response.headers.get('content-type') || declaredMime);
  const mimeType = responseType === 'application/octet-stream' ? sourceMimeType : responseType;
  const name = nameWithExtension(inputName, mimeType);
  const destination = createSessionCacheFile(session.sessionID, name);
  try {
    return { file: await cacheResponse(response, name, signal, destination, maxBytes), name, mimeType, owned: true };
  } catch (error) {
    discardSessionCacheFile(destination);
    throw error;
  }
}

export async function copyNamedPicture(sessionID: string, file: File, name: string): Promise<File> {
  const copy = createSessionCacheFile(sessionID, name);
  try {
    await file.copy(copy);
    return copy;
  } catch (error) {
    discardSessionCacheFile(copy);
    throw error;
  }
}

export function pictureAttachment(file: File, name: string, mimeType: string): ChatLocalAttachment {
  return { uri: file.uri, name, mimeType, size: file.size ?? undefined };
}
