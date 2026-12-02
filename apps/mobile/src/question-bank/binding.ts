import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { openBrowserAsync } from 'expo-web-browser';
import { clearCacheFile } from '../chat/ui/cache-file';

export type BankOwner = { origin: string; userId: string };
type Binding = { token: string; revision: string };

const bindingWrites = new Map<string, Promise<unknown>>();

export class QuestionBankImportError extends Error { }

export class QuestionBankBindingRequired extends Error {
  constructor(expired = false) {
    super(expired ? '移动云盘登录已过期，请重新导入授权文件。' : '请先绑定移动云盘题库。');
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

export async function openQuestionBankLogin() {
  await openBrowserAsync('https://yun.139.com/archive-book-h5/', { createTask: false });
}

export async function importQuestionBankBinding(owner: BankOwner) {
  const key = await bindingKey(owner);
  const selection = await getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
  if (selection.canceled) return false;

  const file = new File(selection.assets[0].uri);
  try {
    if (file.size <= 0 || file.size > 32 * 1024) throw new QuestionBankImportError('请选择移动云盘导出的 JSON 授权文件。');
    // Desktop proxy configs may end the outer object with a trailing comma.
    const value = decode((await file.text()).replace(/,\s*}\s*$/, '}'));
    const token = typeof value.token === 'string' ? value.token.trim() : '';
    if (!token || token.length > 8192 || !/^[\x20-\x7e]+$/.test(token)) {
      throw new QuestionBankImportError('授权文件缺少有效的移动云盘登录凭据。');
    }
    await serialWrite(key, () => SecureStore.setItemAsync(key, JSON.stringify({ token, revision: randomUUID() })));
    return true;
  } finally {
    clearCacheFile(file);
  }
}
