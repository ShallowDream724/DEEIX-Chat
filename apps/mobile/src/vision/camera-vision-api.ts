import type { ComposerSavedFile } from '../composer/composer-contract';
import { composerRequest, type AttachmentPreparation } from '../composer/composer-api';
import type { ChatLocalAttachment } from '../media/attachments';
import { appendMultipartFile } from '../pictures/native-multipart';
import type { BankOwner } from '../question-bank';

export type CameraSubmitDetails = {
  prompt?: string;
  uploaded?: (ComposerSavedFile | undefined)[];
  pendingUploads?: (Promise<ComposerSavedFile> | undefined)[];
  cancelUpload?: (attachment: ChatLocalAttachment) => void;
};

export type FrameKind = 'stem' | 'figure' | 'option';
export type CameraRegion = { pageId: string; x: number; y: number; width: number; height: number; kind?: FrameKind };
export type CameraSolveInput = {
  pages: { id: string; attachment: ChatLocalAttachment; uploaded?: ComposerSavedFile }[];
  problems: { id: string; label: string; text?: string; pageIds?: string[]; regions: CameraRegion[] }[];
  mode: 'selected' | 'page';
};
export type CameraSolveAnswer = { id: string; answer: string; analysis: string };
export type CameraFollowUpInput = {
  pages: CameraSolveInput['pages'];
  questionId: string;
  label: string;
  source: 'bank' | 'model';
  answer: string;
  analysis: string;
  question?: string;
  imageURLs?: string[];
  relatedAttachments?: ChatLocalAttachment[];
  prompt: string;
  regions: CameraRegion[];
  pageIds?: string[];
};
export type CameraVisionOptions = {
  origin: string;
  request: typeof fetch;
  preparation?: AttachmentPreparation;
  bankOwner?: BankOwner;
  onSolve?: (input: CameraSolveInput, signal: AbortSignal) => Promise<CameraSolveAnswer[]>;
  onFollowUp?: (input: CameraFollowUpInput) => boolean;
};

export type CameraSuggestion = { label: string; prompt: string };
type VisionMode = 'suggestions' | 'questions';
type VisionCapabilities = {
  enabled: boolean;
  suggestionsEnabled: boolean;
  questionsEnabled: boolean;
  maxPages: number;
  maxPageBytes: number;
  maxTotalBytes: number;
};
export type CameraAnalysis = {
  suggestions: CameraSuggestion[];
  questions: { id: string; label: string; printedLabel?: string; continuesPrevious?: boolean; text?: string; regions: { pageId: string; kind: FrameKind; box: readonly [number, number, number, number] }[] }[];
};

export function getCameraVisionCapabilities({ origin, request }: CameraVisionOptions, signal: AbortSignal) {
  return composerRequest<VisionCapabilities>(origin, request, '/api/v1/vision/capabilities', { signal });
}

export function inspectCameraPages(
  { origin, request }: CameraVisionOptions,
  mode: VisionMode,
  pages: { id: string; attachment: ChatLocalAttachment }[],
  signal: AbortSignal,
) {
  const form = new FormData();
  form.append('mode', mode);
  form.append('locale', 'zh-CN');
  for (const { id, attachment } of pages) {
    form.append('pageIds', id);
    appendMultipartFile(form, 'photos', attachment);
  }
  return composerRequest<CameraAnalysis>(origin, request, '/api/v1/vision/inspect', { method: 'POST', body: form, signal });
}

export function toCropBox(region: CameraRegion): readonly [number, number, number, number] {
  return [region.y * 1000, region.x * 1000, (region.y + region.height) * 1000, (region.x + region.width) * 1000];
}

export function fromVisionBox({ pageId, kind, box }: CameraAnalysis['questions'][number]['regions'][number]): CameraRegion | undefined {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return undefined;
  const [top, left, bottom, right] = box.map((value) => Math.max(0, Math.min(1, value / 1000)));
  if (bottom <= top || right <= left) return undefined;
  return { pageId, kind, x: left, y: top, width: right - left, height: bottom - top };
}

export const WHOLE_PAGE_BOX = [0, 0, 1000, 1000] as const;
export const CAMERA_PAGE_LIMIT = 6;
export const CAMERA_ANALYSIS_BYTES_PER_PAGE = Math.floor(16 * 1024 * 1024 / CAMERA_PAGE_LIMIT);
