import { Directory, type File } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { Platform } from 'react-native';

export function outputFileName(title: string, extension: 'json' | 'png' | 'zip', timestamp?: string) {
  const name = Array.from(title.trim()).slice(0, 48).join('')
    .replace(/[<>:"/\\|?*%\u0000-\u001f\s]+/g, '-').replace(/^-|-$/g, '');
  const date = timestamp && Number.isFinite(Date.parse(timestamp)) ? new Date(timestamp) : new Date();
  const time = date.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  return `conversation-${name || 'conversation'}-${time}.${extension}`;
}

export async function shareConversationFile(file: File, mimeType: string, dialogTitle: string) {
  if (!await isAvailableAsync()) throw new Error('当前设备无法打开文件分享面板。');
  await shareAsync(file.uri, { mimeType, dialogTitle });
}

export async function saveConversationFile(file: File, mimeType: string, dialogTitle: string) {
  if (Platform.OS !== 'android') {
    await shareConversationFile(file, mimeType, dialogTitle);
    return false;
  }
  let directory: Directory;
  try {
    directory = await Directory.pickDirectoryAsync();
  } catch (error) {
    if (error instanceof Error && /cancel|dismiss/i.test(error.message)) return false;
    throw error;
  }
  await file.copy(directory);
  return true;
}
