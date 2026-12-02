import { requireOptionalNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import { File } from 'expo-file-system';
import { fetch as nativeFetch } from 'expo/fetch';
import { Platform } from 'react-native';
import { clearQuestionBankBinding, getQuestionBankBinding, QuestionBankBindingRequired, type BankOwner } from './binding';

export type QuestionBankCandidate = {
  questionId?: string;
  questionContent: string;
  questionAnswer: string;
  questionAnalysis: string;
  source: '移动云盘题库';
};

type TimingStages = Partial<Record<'inspectMs' | 'createTempMs' | 'prepareUploadMs' | 'uploadMs' | 'completeUploadMs' | 'lookupMs', number>> & {
  uploadMode?: 'normal' | 'rapid' | 'existing';
};

export type QuestionBankTiming = TimingStages & {
  outcome: 'success' | 'binding' | 'error' | 'cancelled';
  totalMs: number;
};

type SearchOptions = { signal?: AbortSignal; onTiming?: (timing: QuestionBankTiming) => void };

type ImageInspection = { format: string; sourceSizeBytes: number; sourceSha256: string };
type NativeImageInput = {
  inspect(id: string, uri: string, declaredImage: boolean): Promise<ImageInspection | null>;
  putQuestionBankImage(id: string, signedUrl: string): Promise<number>;
  cancel(id: string): void;
  release(id: string): void;
};

type BankPath = '/ai-camera/scans/createTmp' | '/ai-camera/scans/uploads/prepare' |
  '/ai-camera/scans/uploads/complete' | '/question/api/analysisQuestion';

const endpoint = 'https://orches.yun.139.com/adaptor';
const maxImageBytes = 20 * 1024 * 1024;
const expiredCodes = new Set(['401', '403', '01000002', '01000003', '200000401']);

class QuestionBankError extends Error { }

function requestID() {
  return randomUUID().replace(/-/g, '');
}

function abortIfRequested(signal?: AbortSignal) {
  if (!signal?.aborted) return;
  const error = new Error('题库查询已取消。');
  error.name = 'AbortError';
  throw error;
}

function record(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function identifier(value: unknown) {
  return typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function authFailure(code: unknown, message: unknown) {
  return expiredCodes.has(identifier(code)) || typeof message === 'string' && (
    /(?:登录|认证|令牌|token)\s*(?:已经?|已)?\s*(?:过期|失效|无效)|未登录|请重新登录/i.test(message) ||
    /\b(?:token.{0,16}(?:expired|invalid)|unauthenticated|invalid token)\b/i.test(message)
  );
}

async function post(path: BankPath, payload: object, token: string, signal?: AbortSignal) {
  abortIfRequested(signal);
  const device = `||21|1.2.4|||${requestID()}|||||||`;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timeout = setTimeout(cancel, 120_000);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const response = await nativeFetch(endpoint + path, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: token,
        'x-huawei-channelSrc': '10252400',
        'x-inner-ntwk': '2',
        'x-NetType': '4g',
        'x-DeviceInfo': device,
        'mcloud-channel': '1000101',
        'mcloud-client': '10805',
        'mcloud-version': '1.2.4',
        'mcloud-network': '4g',
        'mcloud-skey': '',
        'x-yun-api-version': 'v1',
        'x-yun-app-channel': '101',
        'x-yun-client-info': device,
        'INNER-HCY-ROUTER-HTTPS': '1',
        'x-yun-tid': requestID(),
      },
      body: JSON.stringify(payload),
    });
    abortIfRequested(signal);
    if (response.status === 401 || response.status === 403) throw new QuestionBankBindingRequired(true);
    if (response.status === 429) throw new QuestionBankError('题库请求过于频繁，请稍后再试。');
    if (response.status !== 200) throw new QuestionBankError('移动云盘题库暂时不可用，请稍后再试。');
    const reply = record(await response.json());
    abortIfRequested(signal);
    if (reply.success !== true) {
      if (authFailure(reply.code, reply.message ?? reply.msg)) throw new QuestionBankBindingRequired(true);
      throw new QuestionBankError('移动云盘题库暂时无法处理此请求。');
    }
    return record(reply.data);
  } catch (error) {
    abortIfRequested(signal);
    if (controller.signal.aborted) throw new QuestionBankError('移动云盘题库响应超时，请重试。');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
}

function questionCandidates(data: Record<string, unknown>): QuestionBankCandidate[] {
  if (!Array.isArray(data.questions)) return [];
  const textField = (value: unknown) => typeof value === 'string' ? value.trim() : '';
  return data.questions.flatMap((value): QuestionBankCandidate[] => {
    const entry = record(value);
    const questionContent = textField(entry.questionContent);
    const questionAnswer = textField(entry.questionAnswer);
    const questionAnalysis = textField(entry.questionAnalysis);
    if (!questionContent && !questionAnswer && !questionAnalysis) return [];
    return [{ questionId: identifier(entry.questionId) || undefined, questionContent, questionAnswer, questionAnalysis, source: '移动云盘题库' }];
  });
}

export async function searchQuestionBank(owner: BankOwner, imageURI: string, { signal, onTiming }: SearchOptions = {}) {
  if (!onTiming) return runQuestionBankSearch(owner, imageURI, signal);

  const start = performance.now();
  const timing: TimingStages = {};
  let outcome: QuestionBankTiming['outcome'] = 'success';
  try {
    return await runQuestionBankSearch(owner, imageURI, signal, timing);
  } catch (error) {
    outcome = signal?.aborted || error instanceof Error && error.name === 'AbortError' ? 'cancelled'
      : error instanceof QuestionBankBindingRequired ? 'binding' : 'error';
    throw error;
  } finally {
    try {
      onTiming({ ...timing, outcome, totalMs: Math.round(performance.now() - start) });
    } catch { /* Diagnostic callbacks must not change lookup results. */ }
  }
}

async function runQuestionBankSearch(owner: BankOwner, imageURI: string, signal?: AbortSignal, timing?: TimingStages) {
  async function measure<T>(stage: Exclude<keyof TimingStages, 'uploadMode'>, work: () => Promise<T>) {
    if (!timing) return work();
    const start = performance.now();
    try {
      return await work();
    } finally {
      timing[stage] = Math.round(performance.now() - start);
    }
  }

  abortIfRequested(signal);
  const binding = await getQuestionBankBinding(owner);
  abortIfRequested(signal);
  if (!binding) throw new QuestionBankBindingRequired();

  const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeImageInput>('DeeixImageInput') : null;
  if (!native?.putQuestionBankImage) throw new QuestionBankError('当前安装版本不支持题库查题。');
  if (!/^file:\/\/\//i.test(imageURI)) throw new QuestionBankError('无法读取题目裁图。');
  const file = new File(imageURI);
  if (!file.size) throw new QuestionBankError('无法读取题目裁图。');
  if (file.size > maxImageBytes) throw new QuestionBankError('题目裁图超过 20 MB。');

  const imageJob = randomUUID();
  const cancel = () => native.cancel(imageJob);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const image = await measure('inspectMs', () => native.inspect(imageJob, imageURI, true));
    abortIfRequested(signal);
    if (!image || !['jpeg', 'png'].includes(image.format)) throw new QuestionBankError('请使用 JPG 或 PNG 题目裁图。');
    if (image.sourceSizeBytes > maxImageBytes) throw new QuestionBankError('题目裁图超过 20 MB。');

    const temporary = await measure('createTempMs', () => post('/ai-camera/scans/createTmp', {}, binding.token, signal));
    const tempId = identifier(temporary.tempFolderId);
    if (!tempId) throw new QuestionBankError('移动云盘未能创建图片上传目录。');
    const fingerprint = { contentHashAlgorithm: 'sha256', contentHash: image.sourceSha256 };
    const prepared = await measure('prepareUploadMs', () => post('/ai-camera/scans/uploads/prepare', {
      tempId, name: `question.${image.format === 'jpeg' ? 'jpg' : 'png'}`, size: image.sourceSizeBytes, ...fingerprint,
    }, binding.token, signal));
    const fileId = identifier(prepared.fileId);
    if (!fileId) throw new QuestionBankError('移动云盘未返回图片标识。');

    const uploadMode = prepared.rapidUpload ? 'rapid' : prepared.exist ? 'existing' : 'normal';
    if (timing) timing.uploadMode = uploadMode;
    if (uploadMode === 'normal') {
      const uploadId = identifier(prepared.uploadId);
      const signedURL = typeof prepared.fileUploadUrl === 'string' ? prepared.fileUploadUrl : '';
      if (!uploadId || !signedURL) throw new QuestionBankError('移动云盘未返回可用的图片上传地址。');
      abortIfRequested(signal);
      const status = await measure('uploadMs', () => native.putQuestionBankImage(imageJob, signedURL)).catch(() => {
        abortIfRequested(signal);
        throw new QuestionBankError('无法把裁图上传至移动云盘，请重试。');
      });
      if (status !== 200) throw new QuestionBankError('移动云盘未能接收题目裁图，请重试。');
      await measure('completeUploadMs', () => post('/ai-camera/scans/uploads/complete', { fileId, uploadId, ...fingerprint }, binding.token, signal));
    }

    return questionCandidates(await measure('lookupMs', () => post('/question/api/analysisQuestion', { cloudFileId: fileId }, binding.token, signal)));
  } catch (error) {
    abortIfRequested(signal);
    if (error instanceof QuestionBankBindingRequired) {
      await clearQuestionBankBinding(owner, binding.revision);
      throw error;
    }
    if (error instanceof QuestionBankError) throw error;
    throw new QuestionBankError('无法连接移动云盘题库，请重试。');
  } finally {
    signal?.removeEventListener('abort', cancel);
    native.release(imageJob);
  }
}
