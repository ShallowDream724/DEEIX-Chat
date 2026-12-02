import { httpOrigin } from '../../workspace/workspaceRoutes';
import type { ChatMessageAttachment } from '../runtime/types';
import { resolveHttpURL } from './chat-web-api';

export const localPictureURI = /^(?:file|content):\/\//i;
export const inlinePictureURI = /^data:image\/(?:avif|gif|jpeg|png|webp);base64,/i;
const imageExtension = /\.(?:apng|avif|bmp|gif|heic|heif|ico|jpe?g|jfif|png|svg|tiff?|webp)$/i;
const fileContentPath = /^\/api\/v1\/files\/([^/]+)\/content$/;
const temporaryContentPath = /^\/api\/v1\/temporary-chat\/files\/[^/]+$/;

export function isImageAttachment(file: ChatMessageAttachment) {
  if (file.fileKind === 'image' || /^image\//i.test(file.mimeType ?? '') || inlinePictureURI.test(file.fileURL ?? '')) return true;
  if (file.mimeType && !/^(?:application\/octet-stream|binary\/octet-stream)(?:;|$)/i.test(file.mimeType)) return false;
  return imageExtension.test(file.fileName.trim()) || imageExtension.test(file.fileURL?.split(/[?#]/, 1)[0] ?? '');
}

export function fileIDFromContentURL(origin: string, value: string) {
  const url = resolveHttpURL(origin, value);
  if (!url || httpOrigin(url) !== origin) return;
  try {
    const id = new URL(url).pathname.match(fileContentPath)?.[1];
    if (!id) return;
    const decoded = decodeURIComponent(id);
    if (decoded !== '.' && decoded !== '..' && !/[\\/]/.test(decoded)) return decoded;
  } catch { /* An invalid escape cannot identify a stored file. */ }
}

export function isPrivatePicturePath(pathname: string) {
  return fileContentPath.test(pathname) || temporaryContentPath.test(pathname);
}
