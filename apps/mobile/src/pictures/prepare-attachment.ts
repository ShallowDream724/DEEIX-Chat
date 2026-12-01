import type {
  ChatFilePolicyResponse, FileObjectResponse, ImageSourceFingerprintRequest, LookupImageReuseResponse,
} from '@deeix/api-contract';
import { requireOptionalNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import type { File } from 'expo-file-system';
import { Platform } from 'react-native';
import type { ChatLocalAttachment } from '../chat/runtime/types';
import { readData, ServiceError } from '../session/host';
import { createSessionCacheFile, discardSessionCacheFile } from '../workspace/session-cache';

type Inspection = {
  format: 'jpeg' | 'png' | 'webp' | 'gif';
  animated: boolean;
  supportedColor: boolean;
  sourceSha256: string;
  sourceSizeBytes: number;
};

type NativeImageInput = {
  inspect(id: string, uri: string, declaredImage: boolean): Promise<Inspection | null>;
  prepare(id: string, size: number, target: string): Promise<{ mimeType: string; sizeBytes: number }>;
  cancel(id: string): void;
  release(id: string): void;
};

export type PreparedAttachment = {
  attachment: ChatLocalAttachment;
  reused?: FileObjectResponse;
  source?: ImageSourceFingerprintRequest;
  dispose?: () => void;
};

export type PicturePreparationOptions = {
  origin: string;
  fetcher: typeof fetch;
  /** Session ID, optionally followed by a newline and a temporary chat key. */
  scope: string;
  current: () => boolean;
  temporary: boolean;
  signal?: AbortSignal;
  policy?: ChatFilePolicyResponse;
};

type Policy = { raw: ChatFilePolicyResponse; dimension: number; version: string; alias: boolean };
type PreparedLocal = PreparedAttachment & { file: File };
type Scope = { active: boolean; files: Map<string, PreparedLocal> };
const localScopes = new Map<string, Scope>();
const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeImageInput>('DeeixImageInput') : null;
const policyCache = new WeakMap<typeof fetch, { key: string; expires: number; value: Promise<Policy> }>();
const policyTTL = 30_000;

function failIfStale(options: PicturePreparationOptions, scope?: Scope) {
  if (options.signal?.aborted || !options.current() || scope?.active === false) {
    throw new Error('图片准备已取消。');
  }
}

function imageHint(attachment: ChatLocalAttachment) {
  return /^image\//i.test(attachment.mimeType ?? '') ||
    /\.(?:jpe?g|jfif|png|gif|webp|svg|heic|heif|avif|bmp|tiff?|ico|jxl)$/i.test(attachment.name.trim());
}

function normalizePolicy(raw: ChatFilePolicyResponse): Policy {
  const alias = Boolean(raw.imagePolicyVersion);
  const version = raw.imagePolicyVersion?.match(/^image-normalize-v1:(0|[1-9]\d*)$/);
  const dimension = raw.imageMaxDimension ?? (version ? Number(version[1]) : 0);
  if (!Number.isInteger(dimension) || dimension < 0 || dimension > 32768 || alias && (!version || Number(version[1]) !== dimension)) {
    throw new Error('服务的图片处理策略无效。');
  }
  return { raw, dimension, version: `image-normalize-v1:${dimension}`, alias };
}

function policyFor(options: PicturePreparationOptions, sessionID: string, refresh = false): Promise<Policy> {
  const key = JSON.stringify([options.origin, sessionID]);
  const current = policyCache.get(options.fetcher);
  if (!refresh && current?.key === key && current.expires > Date.now()) return current.value;
  const value = options.fetcher(options.origin + '/api/v1/runtime/chat-file-policy')
    .then((response) => readData<ChatFilePolicyResponse>(response))
    .catch((reason: unknown) => {
      if (reason instanceof ServiceError && reason.status === 404 && options.policy) return options.policy;
      throw reason;
    })
    .then(normalizePolicy);
  const entry = { key, expires: Date.now() + policyTTL, value };
  policyCache.set(options.fetcher, entry);
  void value.catch(() => { if (policyCache.get(options.fetcher) === entry) policyCache.delete(options.fetcher); });
  return value;
}

function validate(policy: Policy, mimeType: string, sizeBytes: number) {
  const mime = mimeType.split(';', 1)[0].trim().toLowerCase();
  if (!mime.startsWith('image/') || (policy.raw.allowedMIMETypes?.length &&
    !policy.raw.allowedMIMETypes.some((allowed) => allowed.trim().toLowerCase() === mime))) {
    throw new Error('此图片格式不在服务允许的上传范围内。');
  }
  const limit = policy.raw.effectiveImageMaxBytes || policy.raw.imageMaxBytes || policy.raw.maxUploadFileBytes;
  if (sizeBytes <= 0 || limit > 0 && sizeBytes > limit) throw new Error('图片超过服务允许的单张上传大小。');
}

function sourceFingerprint(inspection: Inspection, policy: Policy): ImageSourceFingerprintRequest {
  return {
    sourceSha256: inspection.sourceSha256,
    sourceSizeBytes: inspection.sourceSizeBytes,
    imagePolicyVersion: policy.version,
  };
}

async function lookup(options: PicturePreparationOptions, source: ImageSourceFingerprintRequest) {
  try {
    return await readData<LookupImageReuseResponse>(await options.fetcher(options.origin + '/api/v1/files/image-reuse/lookup', {
      method: 'POST',
      body: JSON.stringify({ items: [source] }),
      signal: options.signal,
    }));
  } catch (reason) {
    failIfStale(options);
    if (reason instanceof ServiceError && (reason.status === 401 || reason.status === 403)) throw reason;
    return undefined;
  }
}

function outputName(name: string, jpeg: boolean) {
  const base = name.replace(/\.[^.]{1,10}$/, '').replace(/[<>:"/\\|?*%\u0000-\u001f]/g, '_').replace(/^\.+|[. ]+$/g, '').trim();
  return Array.from(base || '图片').slice(0, 56).join('') + (jpeg ? '.jpg' : '.png');
}

function localScope(key: string): Scope {
  let known = localScopes.get(key);
  if (!known) {
    known = { active: true, files: new Map() };
    localScopes.set(key, known);
  }
  return known;
}

export function disposePreparedAttachments(scope: string) {
  const known = localScopes.get(scope);
  if (!known) return;
  localScopes.delete(scope);
  known.active = false;
  for (const result of known.files.values()) discardSessionCacheFile(result.file);
  known.files.clear();
}

export async function prepareChatAttachment(attachment: ChatLocalAttachment, options: PicturePreparationOptions): Promise<PreparedAttachment> {
  failIfStale(options);
  const [sessionID] = options.scope.split('\n', 1);
  if (!native || !sessionID || !/^(?:file|content):\/\//.test(attachment.uri)) return { attachment };
  const scope = options.temporary ? localScope(options.scope) : undefined;
  const operation = randomUUID();
  const cancel = () => native.cancel(operation);
  options.signal?.addEventListener('abort', cancel, { once: true });
  let output: File | undefined;
  try {
    const inspection = await native.inspect(operation, attachment.uri, imageHint(attachment));
    failIfStale(options, scope);
    if (!inspection) return { attachment };
    if (inspection.animated) throw new Error('当前对话无法读取动画，请选择静态图片。');

    let policy = await policyFor(options, sessionID);
    failIfStale(options, scope);
    let source: ImageSourceFingerprintRequest | undefined;
    if (!options.temporary && policy.alias) {
      source = sourceFingerprint(inspection, policy);
      let result = await lookup(options, source);
      if (result && result.imagePolicyVersion !== source.imagePolicyVersion) {
        policy = await policyFor(options, sessionID, true);
        failIfStale(options, scope);
        source = policy.alias && policy.version === result.imagePolicyVersion ? sourceFingerprint(inspection, policy) : undefined;
        result = source ? await lookup(options, source) : undefined;
        if (result && result.imagePolicyVersion !== policy.version) source = undefined;
      }
      failIfStale(options, scope);
      const hit = source && result?.items.find((item) =>
        item.sourceSha256 === source?.sourceSha256 && item.sourceSizeBytes === source.sourceSizeBytes &&
        item.imagePolicyVersion === source.imagePolicyVersion)?.file;
      if (hit) {
        validate(policy, hit.mimeType, hit.sizeBytes);
        return { attachment, reused: hit };
      }
    }
    if (!inspection.supportedColor) throw new Error('无法安全转换此图片的 HDR 或色彩编码。');
    const key = [inspection.sourceSha256, inspection.sourceSizeBytes, policy.version].join(':');
    const cached = scope?.files.get(key);
    if (cached?.file.exists) {
      validate(policy, cached.attachment.mimeType || '', cached.attachment.size ?? 0);
      return cached;
    }
    const name = outputName(attachment.name, inspection.format === 'jpeg');
    output = createSessionCacheFile(sessionID, name);
    const result = await native.prepare(operation, policy.dimension, output.uri);
    failIfStale(options, scope);
    validate(policy, result.mimeType, result.sizeBytes);
    const preparedFile = output;
    const prepared: PreparedLocal = {
      file: preparedFile,
      attachment: { uri: output.uri, size: result.sizeBytes, mimeType: result.mimeType, name },
      source,
      ...(scope ? {} : { dispose: () => discardSessionCacheFile(preparedFile) }),
    };
    scope?.files.set(key, prepared);
    output = undefined; // the result now owns this file
    return prepared;
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    if (output) discardSessionCacheFile(output);
    native.release(operation);
  }
}
