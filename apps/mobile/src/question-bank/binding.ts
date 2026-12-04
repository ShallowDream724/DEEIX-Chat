import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { clearCacheFile } from '../chat/ui/cache-file';

export type BankOwner = { origin: string; userId: string };
type Binding = { token: string; revision: string };

const bindingWrites = new Map<string, Promise<unknown>>();
const MAX_CONFIG_SIZE = 32 * 1024;

export class QuestionBankImportError extends Error { }

export class QuestionBankBindingRequired extends Error {
  constructor(expired = false) {
    super(expired ? '移动云盘登录已过期，请重新登录。' : '请先登录移动云盘题库。');
  }
}

export function isQuestionBankBindingRequired(error: unknown): boolean {
  return error instanceof QuestionBankBindingRequired;
}

async function bindingKey(owner: BankOwner) {
  if (!owner.origin || !owner.userId) throw new Error('请先登录 DEEIX。');
  const identity = JSON.stringify([owner.origin, owner.userId]);
  return `deeix.mobile.question-bank.${await digestStringAsync(CryptoDigestAlgorithm.SHA256, identity)}`;
}

function decode(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw.replace(/^\ufeff/, ''));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* A malformed file does not contain a usable binding. */ }
  return {};
}

function serialWrite(key: string, write: () => Promise<unknown>) {
  const pending = (bindingWrites.get(key) ?? Promise.resolve()).catch(() => undefined).then(write);
  bindingWrites.set(key, pending);
  return pending.finally(() => { if (bindingWrites.get(key) === pending) bindingWrites.delete(key); });
}

async function readBinding(key: string): Promise<Binding | null> {
  const value = decode(await SecureStore.getItemAsync(key));
  return typeof value.token === 'string' && typeof value.revision === 'string'
    ? { token: value.token, revision: value.revision }
    : null;
}

export async function getQuestionBankBinding(owner: BankOwner) {
  const key = await bindingKey(owner);
  await bindingWrites.get(key)?.catch(() => undefined);
  return readBinding(key);
}

export async function hasQuestionBankBinding(owner: BankOwner) {
  return Boolean(await getQuestionBankBinding(owner));
}

export async function clearQuestionBankBinding(owner: BankOwner, revision?: string) {
  const key = await bindingKey(owner);
  await serialWrite(key, async () => {
    if (!revision || (await readBinding(key))?.revision === revision) await SecureStore.deleteItemAsync(key);
  });
}

export const questionBankLoginURL = 'https://yun.139.com/archive-book-h5/';

async function saveToken(owner: BankOwner, value: unknown, message: string) {
  const token = typeof value === 'string' ? value.trim() : '';
  if (!token || token.length > 8192 || !/^[\x20-\x7e]+$/.test(token)) throw new QuestionBankImportError(message);
  const key = await bindingKey(owner);
  await serialWrite(key, () => SecureStore.setItemAsync(key, JSON.stringify({ token, revision: randomUUID() })));
}

/** Stores the token the cloud's own sign-in page issued inside the app login sheet. */
export async function saveQuestionBankLogin(owner: BankOwner, token: string) {
  await saveToken(owner, token, '移动云盘没有返回可用的登录信息，请重新登录。');
}

export async function importQuestionBankConfig(owner: BankOwner, raw: string) {
  if (raw.length > MAX_CONFIG_SIZE) throw new QuestionBankImportError('授权配置过大，请重新导出。');
  // Desktop proxy exports can end the outer object with a trailing comma.
  const value = decode(raw.trim().replace(/,\s*}\s*$/, '}'));
  await saveToken(owner, value.token, '请使用题库导出助手生成的完整 JSON 配置。');
}

export async function importQuestionBankBinding(owner: BankOwner) {
  const selection = await getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
  if (selection.canceled) return false;

  const file = new File(selection.assets[0].uri);
  try {
    if (file.size <= 0 || file.size > MAX_CONFIG_SIZE) throw new QuestionBankImportError('请选择题库导出助手生成的 JSON 文件。');
    await importQuestionBankConfig(owner, await file.text());
    return true;
  } finally {
    clearCacheFile(file);
  }
}
