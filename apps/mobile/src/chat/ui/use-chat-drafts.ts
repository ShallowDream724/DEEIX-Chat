import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { ComposerSavedFile } from '../../composer/composer-contract';
import type { MobileSession } from '../../session/types';
import { requestData } from './chat-web-api';

export const newDraftKey = 'new';
export const conversationDraftKey = (id: string) => `conversation:${id}`;

type Draft = { text: string; files: ComposerSavedFile[]; updatedAt: number };
type Entries = Record<string, Draft>;
type Snapshot = { sequence: number; preserve: boolean; entries: Entries };
type PendingChange = (entries: Entries) => Entries;
type Store = Snapshot & {
  directory?: Directory;
  ready: boolean;
  remotePreserve?: boolean;
  dirty: boolean;
  clearOlder: boolean;
  touched: Set<string>;
  pending: PendingChange[];
  timer?: ReturnType<typeof setTimeout>;
};

const draftSetting = 'chat.preserve_conversation_drafts';
const maxAge = 30 * 24 * 60 * 60 * 1000;
const maxEntries = 50;
const maxPayload = 1_500_000;
const savedSlots = ['drafts-a.json', 'drafts-b.json'];
const emptyDraft: Draft = { text: '', files: [], updatedAt: 0 };
const emptySnapshot: Snapshot = { sequence: 0, preserve: true, entries: {} };

const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const validKey = (key: string) => key === newDraftKey || key.startsWith('conversation:');

function sanitizeFiles(value: unknown): ComposerSavedFile[] {
  if (!Array.isArray(value)) return [];
  const unique = new Map<string, ComposerSavedFile>();
  for (const file of value) {
    if (!object(file) || typeof file.fileID !== 'string' || !file.fileID || typeof file.fileName !== 'string') continue;
    unique.set(file.fileID, {
      fileID: file.fileID, fileName: file.fileName,
      mimeType: typeof file.mimeType === 'string' ? file.mimeType : undefined,
      sizeBytes: typeof file.sizeBytes === 'number' && Number.isFinite(file.sizeBytes) ? file.sizeBytes : undefined,
    });
    if (unique.size >= 100) break;
  }
  return [...unique.values()];
}

function readSlot(directory: Directory, name: string): Snapshot | undefined {
  try {
    const file = new File(directory, name);
    if (!file.exists || (file.size ?? 0) > maxPayload * 4) return;
    const parsed: unknown = JSON.parse(file.textSync());
    if (!object(parsed) || typeof parsed.sequence !== 'number' || !Number.isSafeInteger(parsed.sequence) || parsed.sequence < 0 || typeof parsed.preserve !== 'boolean' || !object(parsed.entries)) return;
    const entries: Entries = {};
    const expiresBefore = Date.now() - maxAge;
    if (parsed.preserve) for (const [key, entry] of Object.entries(parsed.entries)) {
      if (!validKey(key) || !object(entry) || typeof entry.updatedAt !== 'number' || !Number.isFinite(entry.updatedAt) || entry.updatedAt < expiresBefore) continue;
      const text = typeof entry.text === 'string' ? entry.text : '';
      const files = sanitizeFiles(entry.files);
      if (text || files.length) entries[key] = { text, files, updatedAt: entry.updatedAt };
    }
    return { sequence: parsed.sequence, preserve: parsed.preserve, entries };
  } catch { return undefined; }
}

function loadSnapshot(directory: Directory): Snapshot {
  const first = readSlot(directory, savedSlots[0]);
  const second = readSlot(directory, savedSlots[1]);
  if (!first) return second ?? emptySnapshot;
  return second && second.sequence > first.sequence ? second : first;
}

function boundedEntries(entries: Entries): Entries {
  const expiresBefore = Date.now() - maxAge;
  return Object.fromEntries(Object.entries(entries).filter(([, entry]) => entry.updatedAt >= expiresBefore)
    .sort(([, left], [, right]) => right.updatedAt - left.updatedAt).slice(0, maxEntries));
}

function writeSnapshot(store: Store) {
  clearTimeout(store.timer);
  store.timer = undefined;
  const directory = store.directory;
  if (!store.ready || !store.dirty || !directory) return;
  const sequence = store.sequence + 1;
  const slot = sequence % savedSlots.length;
  const entries: Entries = {};
  let size = 96;
  if (store.preserve) for (const [key, entry] of Object.entries(boundedEntries(store.entries))) {
    const length = JSON.stringify([key, entry]).length;
    if (size + length > maxPayload) continue;
    size += length;
    entries[key] = entry;
  }
  try {
    directory.create({ intermediates: true, idempotent: true });
    // Keep the last complete generation if the process is killed during a write.
    new File(directory, savedSlots[slot]).write(JSON.stringify({ sequence, preserve: store.preserve, entries } satisfies Snapshot));
    store.sequence = sequence;
    store.dirty = false;
    if (store.clearOlder) {
      const older = new File(directory, savedSlots[1 - slot]);
      if (older.exists) older.delete();
      store.clearOlder = false;
    }
  } catch { /* The current foreground draft remains editable if storage is unavailable. */ }
}

function changeEntry(entries: Entries, key: string, update: (previous: Draft) => Draft): Entries {
  const previous = entries[key] ?? emptyDraft;
  const next = update(previous);
  if (previous === next) return entries;
  const copy = { ...entries };
  if (next.text || next.files.length) copy[key] = { ...next, updatedAt: Date.now() };
  else delete copy[key];
  return boundedEntries(copy);
}

function sameFiles(left: ComposerSavedFile[], right: ComposerSavedFile[]) {
  return left.length === right.length && left.every((file, index) => {
    const other = right[index];
    return file.fileID === other.fileID && file.fileName === other.fileName && file.mimeType === other.mimeType && file.sizeBytes === other.sizeBytes;
  });
}

export function useChatDrafts(session: MobileSession, active: boolean) {
  const origin = session.origin;
  const user = session.user.publicID || String(session.user.id);
  const request = session.request;
  const identity = JSON.stringify([origin, user]);
  const current = useRef<Store>({ ...emptySnapshot, ready: false, dirty: false, clearOlder: false, touched: new Set(), pending: [] });
  const [view, setView] = useState(() => ({ entries: current.current.entries, preserve: true, ready: false }));
  const publish = useCallback((store: Store) => setView({ entries: store.entries, preserve: store.preserve, ready: store.ready }), []);

  useEffect(() => {
    const store: Store = { ...emptySnapshot, ready: false, dirty: false, clearOlder: false, touched: new Set(), pending: [] };
    current.current = store;
    publish(store);
    let mounted = true;
    void digestStringAsync(CryptoDigestAlgorithm.SHA256, identity).then((digest) => {
      if (!mounted) return;
      store.directory = new Directory(Paths.document, 'chat-drafts-v1', digest);
      const snapshot = loadSnapshot(store.directory);
      store.sequence = snapshot.sequence;
      store.preserve = store.remotePreserve ?? snapshot.preserve;
      store.entries = store.pending.reduce((entries, change) => change(entries), store.preserve ? snapshot.entries : {});
      store.dirty = store.preserve !== snapshot.preserve || store.preserve && store.pending.length > 0;
      store.clearOlder = store.clearOlder || !store.preserve;
      store.pending = [];
    }).catch(() => {}).finally(() => {
      if (!mounted) return;
      store.ready = true;
      publish(store);
      writeSnapshot(store);
    });
    return () => { mounted = false; writeSnapshot(store); };
  }, [identity, publish]);

  useEffect(() => {
    if (!active) { writeSnapshot(current.current); return; }
    let pending: AbortController | undefined;
    const refresh = () => {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      const store = current.current;
      void requestData<{ settings?: Record<string, string> }>(request, '/api/v1/user/settings', { signal: controller.signal }).then((data) => {
        if (controller.signal.aborted || store !== current.current) return;
        const preserve = data?.settings?.[draftSetting] !== 'false';
        store.remotePreserve = preserve;
        if (store.preserve === preserve) return;
        store.preserve = preserve;
        store.dirty = true;
        if (!preserve) {
          store.entries = Object.fromEntries(Object.entries(store.entries).filter(([key]) => store.touched.has(key)));
          store.clearOlder = true;
        }
        publish(store);
        writeSnapshot(store);
      }, () => undefined);
    };
    refresh();
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
      else writeSnapshot(current.current);
    });
    return () => { pending?.abort(); listener.remove(); };
  }, [active, identity, publish, request]);

  const apply = useCallback((key: string, change: PendingChange, immediately = false, clearOlder = false) => {
    if (!validKey(key)) return;
    const store = current.current;
    const entries = change(store.entries);
    if (entries === store.entries && store.ready) return;
    store.touched.add(key);
    store.entries = entries;
    if (!store.ready) store.pending.push(change);
    publish(store);
    if (!store.preserve) return;
    store.dirty = true;
    store.clearOlder ||= clearOlder;
    if (immediately) writeSnapshot(store);
    else {
      clearTimeout(store.timer);
      store.timer = setTimeout(() => writeSnapshot(store), 250);
    }
  }, [publish]);

  const setText = useCallback((key: string, text: string) => {
    apply(key, (entries) => changeEntry(entries, key, (entry) => entry.text === text ? entry : { ...entry, text }), !text, !text);
  }, [apply]);
  const setFiles = useCallback((key: string, files: ComposerSavedFile[]) => {
    const kept = sanitizeFiles(files);
    apply(key, (entries) => changeEntry(entries, key, (entry) => sameFiles(entry.files, kept) ? entry : { ...entry, files: kept }), true, true);
  }, [apply]);
  const move = useCallback((from: string, to: string) => {
    if (from === to) return;
    apply(to, (entries) => {
      const outgoing = entries[from];
      if (!outgoing) return entries;
      const copy = { ...entries };
      delete copy[from];
      copy[to] = outgoing;
      return copy;
    }, true, true);
  }, [apply]);
  const discard = useCallback((key: string) => apply(key, (entries) => changeEntry(entries, key, () => emptyDraft), true, true), [apply]);
  const consume = useCallback((key: string, text: string, fileIDs: string[]) => {
    const sent = new Set(fileIDs);
    apply(key, (entries) => changeEntry(entries, key, (entry) => ({
      ...entry, text: entry.text === text ? '' : entry.text, files: entry.files.filter((file) => !sent.has(file.fileID)),
    })), true, true);
  }, [apply]);
  const flush = useCallback(() => writeSnapshot(current.current), []);

  return { ...view, setText, setFiles, move, discard, consume, flush };
}
