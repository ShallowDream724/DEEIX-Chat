import { getDocumentAsync } from 'expo-document-picker';
import { File as LocalFile } from 'expo-file-system';
import { launchImageLibraryAsync, type ImagePickerAsset } from 'expo-image-picker';
import type { ChatLocalAttachment } from '../chat/runtime/types';

export type { ChatLocalAttachment } from '../chat/runtime/types';

export type CameraMode = 'camera' | 'problem';

export async function pickImageAttachments({ imagesOnly = false, multiple = true, limit = 10 } = {}) {
  const result = await launchImageLibraryAsync({
    mediaTypes: imagesOnly ? ['images'] : ['images', 'videos'],
    allowsMultipleSelection: multiple,
    selectionLimit: multiple ? limit : 1,
    quality: 1,
    base64: false,
  });
  return result.canceled ? [] : result.assets.map(fromLibrary);
}

export async function pickFileAttachments(): Promise<ChatLocalAttachment[]> {
  const result = await getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  return result.canceled ? [] : result.assets.map(({ uri, name, mimeType, size, file }) => ({
    uri, name, mimeType, size, file,
  }));
}

export function fromCapture(uri: string, video: boolean): ChatLocalAttachment {
  const extension = video ? (uri.toLowerCase().endsWith('.mov') ? 'mov' : 'mp4') : 'jpg';
  const name = `${video ? '视频' : '照片'}-${Date.now()}.${extension}`;
  const mimeType = extension === 'mov' ? 'video/quicktime' : video ? 'video/mp4' : 'image/jpeg';
  return { uri, name, mimeType, size: captureFileSize(uri) };
}

export function deleteCapture(uri: string) {
  if (!uri.startsWith('file:')) return;
  try {
    const file = new LocalFile(uri);
    if (file.exists) file.delete();
  } catch {
    // The platform can reclaim its cache file if it is already closed or inaccessible.
  }
}

function captureFileSize(uri: string) {
  if (!uri.startsWith('file:')) return undefined;
  try {
    return new LocalFile(uri).size ?? undefined;
  } catch {
    return undefined;
  }
}

function fromLibrary(asset: ImagePickerAsset): ChatLocalAttachment {
  const lastSegment = asset.uri.split('?')[0]?.split('/').at(-1);
  const extension = (asset.fileName || lastSegment)?.match(/\.([a-z\d]+)$/i)?.[1]?.toLowerCase();
  const video = asset.type === 'video' || asset.mimeType?.startsWith('video/');
  const fallbackExtension = video ? 'mp4' : 'jpg';
  const mimeByExtension: Record<string, string> = {
    gif: 'image/gif', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', mp4: 'video/mp4',
    mov: 'video/quicktime', mkv: 'video/x-matroska', m4v: 'video/x-m4v', webm: 'video/webm',
  };
  return {
    uri: asset.uri,
    name: asset.fileName || (extension && lastSegment ? lastSegment : `相册-${Date.now()}.${fallbackExtension}`),
    mimeType: asset.mimeType || mimeByExtension[extension || ''],
    size: asset.fileSize ?? captureFileSize(asset.uri),
    file: asset.file,
  };
}
