import { requireOptionalNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import { Platform } from 'react-native';

/** Coordinates use the image's display orientation and range from 0 to 1000. */
export type QuestionCropBox = readonly [top: number, left: number, bottom: number, right: number];

export type QuestionCropPage = {
  uri: string;
  regions: readonly QuestionCropBox[];
};

type CropFile = {
  uri: string;
  width: number;
  height: number;
  size: number;
};

export type QuestionCropResult = CropFile & {
  mimeType: 'image/jpeg';
  name: string;
  dispose: () => void;
};

type NativeQuestionCrop = {
  begin(id: string): void;
  compose(id: string, pages: readonly QuestionCropPage[], maxBytes: number): Promise<CropFile>;
  propose(id: string, uri: string): Promise<readonly QuestionCropBox[]>;
  cancel(id: string): void;
  discard(id: string): void;
};

const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeQuestionCrop>('DeeixQuestionCrop') : null;
export const QUESTION_CROP_MAX_BYTES = 4 * 1024 * 1024;
export const isQuestionCropAvailable = native !== null;

/** Composes the pages and their regions in the supplied reading order. */
export async function composeQuestionCrop(
  pages: readonly QuestionCropPage[],
  { signal, maxBytes = QUESTION_CROP_MAX_BYTES }: { signal?: AbortSignal; maxBytes?: number } = {},
): Promise<QuestionCropResult> {
  if (!native) throw new Error('当前设备暂不支持按题裁切。');
  if (signal?.aborted) throw new Error('图片裁切已取消。');
  if (!Number.isInteger(maxBytes) || maxBytes < 64 * 1024 || maxBytes > QUESTION_CROP_MAX_BYTES) {
    throw new Error('图片大小限制无效。');
  }
  const module = native;
  const id = randomUUID();
  const cancel = () => module.cancel(id);
  const dispose = () => module.discard(id);
  module.begin(id);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const result = await module.compose(id, pages, maxBytes);
    if (signal?.aborted) throw new Error('图片裁切已取消。');
    return { ...result, mimeType: 'image/jpeg', name: `题目-${id}.jpg`, dispose };
  } catch (failure) {
    dispose();
    throw failure;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

/** Returns local layout candidates in reading order when the page has a clear layout. */
export async function proposePageRegions(uri: string, signal?: AbortSignal): Promise<readonly QuestionCropBox[]> {
  if (!native || signal?.aborted) return [];
  const module = native;
  const id = randomUUID();
  const cancel = () => module.cancel(id);
  module.begin(id);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const regions = await module.propose(id, uri);
    return signal?.aborted ? [] : regions;
  } catch {
    return [];
  } finally {
    signal?.removeEventListener('abort', cancel);
    module.discard(id);
  }
}
