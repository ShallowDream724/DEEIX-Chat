import { requireOptionalNativeModule } from 'expo';
import { File as LocalFile } from 'expo-file-system';
import { Platform } from 'react-native';
import type { ChatLocalAttachment } from '../chat/runtime/types';

const streamsLocalParts = Platform.OS === 'android' &&
  Boolean(requireOptionalNativeModule('DeeixImageInput'));

export function appendMultipartFile(form: FormData, field: string, attachment: ChatLocalAttachment): void {
  if (streamsLocalParts && /^(?:file|content):\/\//.test(attachment.uri)) {
    const localPart = { uri: attachment.uri, name: attachment.name, type: attachment.mimeType || 'application/octet-stream' };
    form.append(field, localPart as unknown as Blob);
    return;
  }
  if (attachment.file) {
    form.append(field, attachment.file, attachment.name);
    return;
  }
  const file = new LocalFile(attachment.uri);
  const part: Blob & { name: string } = {
    name: attachment.name,
    type: attachment.mimeType || file.type || 'application/octet-stream',
    size: file.size,
    bytes: () => file.bytes(),
    arrayBuffer: () => file.arrayBuffer(),
    slice: (start, end, type) => file.slice(start, end, type),
    stream: () => file.stream(),
    text: () => file.text(),
  };
  form.append(field, part, attachment.name);
}
