import type { ChatFilePolicyResponse, FileObjectResponse, NativeToolDefinitionResponse } from "@deeix/api-contract";
import * as SecureStore from "expo-secure-store";
import {
  ArrowUp, AudioLines, BookOpen, Camera, CirclePlus, FileText, Images, Keyboard as KeyboardIcon,
  Mic, Paperclip, Square, Sparkles, Wrench, X,
} from "lucide-react-native";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator, BackHandler, Image, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  type GestureResponderEvent,
} from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import { CameraComposer, pickFileAttachments, pickImageAttachments, useVoiceComposer } from "../media";
import { disposePreparedAttachments } from "../pictures/prepare-attachment";
import { CommandMenu } from "./command-menu";
import { composerAttachmentScope, composerRequest, prepareComposerAttachment, uploadComposerAttachment, type AttachmentPreparation } from "./composer-api";
import { useComposerCommands, type CommandTab, type ComposerCommand } from "./composer-commands";
import type { ChatComposerProps, ComposerAttachment, ComposerGenerationSettings, ComposerModel, ComposerSavedFile, ComposerSendInput, ControlSelections, ControlValue } from "./composer-contract";
import { modelNativeTools, selectedControls, toggleTool, type ComposerTool } from "./composer-model";
import { useComposerPalette, type ComposerPalette as Palette } from "./composer-theme";
import { followDraftEdit, replaceDraftRange, resolveComposerTrigger, type DraftSelection } from "./draft-selection";
import { ModelControls, type ModelPanel, type PinPreferences } from "./model-controls";

export type { ChatComposerHandle, ChatComposerProps, ComposerAttachment, ComposerGenerationSettings, ComposerModel, ComposerSavedFile, ComposerSendInput } from "./composer-contract";

const placeholder = "发消息或按住说话";
const emptyModels: ComposerModel[] = [];
const emptyOptions: Record<string, unknown> = {};
const emptyControls: ControlSelections = {};
const emptyTools: NativeToolDefinitionResponse[] = [];
const defaultPrompt = "请解答图片中的题目，给出解题步骤。";
const pinSetting = "chat.model_control_placements";

interface DraftAttachment {
  key: string;
  name: string;
  mimeType?: string;
  local?: ComposerAttachment;
  saved?: ComposerSavedFile;
}
type PendingAttachmentUpload = {
  key: string;
  controller: AbortController;
  promise: Promise<ComposerSavedFile>;
};
interface ComposerPreferences {
  recent: string[];
  pins: PinPreferences;
  controls: Record<string, ControlSelections>;
}
const emptyPreferences: ComposerPreferences = { recent: [], pins: {}, controls: {} };
type DraftExtras = { attachments: DraftAttachment[]; commands: ComposerCommand[] };

function parsePinPlacements(raw: string | undefined): PinPreferences {
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, placement]) => placement === "toolbar" || placement === "menu"));
  } catch { return {}; }
}

function preferenceKey(origin: string, account: string) {
  let hash = 2166136261;
  for (const part of `${origin}|${account}`) hash = Math.imul(hash ^ part.charCodeAt(0), 16777619);
  return `deeix.composer.v1.${(hash >>> 0).toString(16)}`;
}

function useComposerPreferences(origin: string, account: string) {
  const key = preferenceKey(origin, account);
  const [state, setState] = useState({ key: "", data: emptyPreferences });
  type Update = (current: ComposerPreferences) => ComposerPreferences;
  const latest = useRef<{ key: string; data: ComposerPreferences; pending: Update[] | null }>({ key: "", data: emptyPreferences, pending: [] });
  const pendingWrite = useRef(Promise.resolve());
  function store(data: ComposerPreferences) {
    pendingWrite.current = pendingWrite.current.catch(() => {}).then(() => SecureStore.setItemAsync(key, JSON.stringify(data))).catch(() => {});
  }
  useEffect(() => {
    const current: typeof latest.current = { key, data: emptyPreferences, pending: [] };
    latest.current = current;
    void pendingWrite.current.then(() => SecureStore.getItemAsync(key)).catch(() => null).then((result) => {
      if (latest.current !== current) return;
      let data = emptyPreferences;
      try {
        const saved = result ? JSON.parse(result) as Partial<ComposerPreferences> | null : emptyPreferences;
        data = {
          recent: Array.isArray(saved?.recent) ? saved.recent.filter((entry) => typeof entry === "string") : [],
          pins: parsePinPlacements(JSON.stringify(saved?.pins)),
          controls: saved?.controls && typeof saved.controls === "object" ? saved.controls : {},
        };
      } catch {}
      const pending = current.pending;
      current.pending = null;
      current.data = pending?.reduce((previous, update) => update(previous), data) ?? data;
      setState({ key, data: current.data });
      if (pending?.length) store(current.data);
    });
  }, [key]);
  const change = (update: Update) => {
    const current = latest.current;
    if (current.key !== key) return;
    const data = update(current.data);
    current.data = data;
    setState({ key, data });
    if (current.pending) current.pending.push(update);
    else store(data);
  };
  return [state.key === key ? state.data : emptyPreferences, change] as const;
}

function savedReference(file: FileObjectResponse): ComposerSavedFile {
  return {
    fileID: file.fileID,
    fileName: file.fileName || "文件",
    mimeType: file.detectedMIME || file.mimeType,
    sizeBytes: file.sizeBytes,
  };
}

function attachedFile(file: ComposerSavedFile): DraftAttachment {
  return { key: `file:${file.fileID}`, name: file.fileName, mimeType: file.mimeType, saved: file };
}

function fileStamp(files: readonly ComposerSavedFile[]) {
  return JSON.stringify(files.map(({ fileID, fileName, mimeType, sizeBytes }) => [fileID, fileName, mimeType, sizeBytes]));
}

function savedFiles(attachments: DraftAttachment[]) {
  return [...new Map(attachments.flatMap((entry) => entry.saved ? [[entry.saved.fileID, entry.saved] as const] : [])).values()];
}

function withLocalAttachments(current: DraftAttachment[], files: ComposerAttachment[]) {
  const next = new Map(current.map((entry) => [entry.key, entry]));
  for (const file of files) {
    const key = `local:${file.uri}:${file.name}`;
    if (!next.has(key)) next.set(key, { key, name: file.name, mimeType: file.mimeType, local: file });
  }
  return [...next.values()];
}

function selectionLabel(key: string) {
  return ({ skill: "取消技能", tool: "取消工具", knowledge: "取消知识库" }[key.split(":")[0]] || "移除");
}

export function ChatComposer({
  ref, value, onChangeText, onSend, disabled = false, busy = false, onStop, models = emptyModels, modelId, onModelChange,
  params, onParamsChange, origin, fetcher, temporary = false, conversationKey = "", accountKey = "", sessionID = "",
  preserveDrafts = true, savedDraftFiles, onSavedDraftFilesChange,
}: ChatComposerProps) {
  const palette = useComposerPalette();
  const request = useMemo<typeof fetch>(() => fetcher ?? ((url, init) => fetch(new URL(String(url), origin).href, init)), [fetcher, origin]);
  const input = useRef<TextInput>(null);
  const [editing, setEditing] = useState(false);
  const [voiceMode, setVoiceMode] = useState(false);
  const [voiceCancel, setVoiceCancel] = useState(false);
  const [inputHeight, setInputHeight] = useState(24);
  const [selection, setSelection] = useState<DraftSelection>(() => ({ start: value.length, end: value.length }));
  const [forcedSelection, setForcedSelection] = useState<DraftSelection>();
  const [dismissed, setDismissed] = useState("");
  const [browseKind, setBrowseKind] = useState<"@" | "/">();
  const [commandTab, setCommandTab] = useState<CommandTab>("all");
  const [commandPage, setCommandPage] = useState(1);
  const [modelPanel, setModelPanel] = useState<ModelPanel>(null);
  const [attachmentTray, setAttachmentTray] = useState(false);
  const [cameraMode, setCameraMode] = useState<"camera" | "problem">();
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [restoredFilesScope, setRestoredFilesScope] = useState("");
  const [selectionChips, setSelectionChips] = useState<ComposerCommand[]>([]);
  const [notice, setNotice] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [eagerKey, setEagerKey] = useState<string>();
  const [eagerRevision, bumpEagerRevision] = useState(0);
  const [catalog, setCatalog] = useState(emptyTools);
  const [filePolicy, setFilePolicy] = useState<ChatFilePolicyResponse>();
  const [toolLimit, setToolLimit] = useState(32);
  const [preferences, setPreferences] = useComposerPreferences(origin, accountKey);
  const [localOptions, setLocalOptions] = useState<Record<string, Record<string, unknown>>>({});
  const voice = useVoiceComposer({ origin, request });
  const valueRef = useRef(value);
  const selectionRef = useRef(selection);
  const lifecycle = useRef(0);
  const voiceRef = useRef(voice);
  const keepDrafts = useRef(preserveDrafts);
  const uploadController = useRef<AbortController | null>(null);
  const eagerUpload = useRef<PendingAttachmentUpload | null>(null);
  const completedUploads = useRef(new Map<string, ComposerSavedFile>());
  const failedEagerUploads = useRef(new Set<string>());
  const pinRevision = useRef(0);
  const pendingPinWrites = useRef(Promise.resolve());
  const pinsRef = useRef(preferences.pins);
  const scopeKey = JSON.stringify([origin, accountKey, sessionID, conversationKey, temporary]);
  const preparationScope = composerAttachmentScope(sessionID, conversationKey, temporary);
  const savedDrafts = useRef(new Map<string, DraftExtras>());
  const currentExtras = useRef({ scopeKey, attachments, commands: selectionChips });
  if (currentExtras.current.scopeKey === scopeKey) currentExtras.current = { scopeKey, attachments, commands: selectionChips };
  valueRef.current = value;
  selectionRef.current = selection;
  voiceRef.current = voice;
  keepDrafts.current = preserveDrafts;
  pinsRef.current = preferences.pins;
  const model = models.find((entry) => entry.platformModelName === modelId) ?? models[0];
  const activeID = model?.platformModelName ?? "";
  const selections = useMemo(() => selectedControls(model?.controls ?? [], preferences.controls[activeID] ?? emptyControls),
    [activeID, model?.controls, preferences.controls]);
  const options = params ?? localOptions[activeID] ?? emptyOptions;
  const activeTools = useMemo(() => modelNativeTools(model, catalog), [model, catalog]);
  const currentTrigger = resolveComposerTrigger(value, selection);
  const triggerKey = currentTrigger ? `${currentTrigger.kind}:${currentTrigger.start}:${currentTrigger.end}:${currentTrigger.query}` : "";
  const trigger = editing && !modelPanel && !attachmentTray && dismissed !== triggerKey ? currentTrigger : null;
  const commandKind = trigger?.kind ?? (editing ? browseKind : undefined);
  const knowledgeEnabled = filePolicy?.ragAvailable !== false;
  const activeCommandTab = !knowledgeEnabled && commandTab === "knowledge" ? "all" : commandTab;
  const results = useComposerCommands(commandKind, trigger?.query ?? "", activeCommandTab, commandPage, origin, accountKey, request, temporary, knowledgeEnabled, models);
  const voiceActive = voice.status !== "idle";
  const preserveFiles = preserveDrafts && !temporary && savedDraftFiles !== undefined && restoredFilesScope === scopeKey;
  const persistence = useRef({ enabled: preserveFiles, update: onSavedDraftFilesChange });
  persistence.current = { enabled: preserveFiles, update: onSavedDraftFilesChange };
  const composing = editing || value.length > 0;
  const canSend = value.trim().length > 0 || attachments.length > 0;

  useEffect(() => {
    lifecycle.current++;
    uploadController.current = null;
    eagerUpload.current = null;
    completedUploads.current.clear();
    failedEagerUploads.current.clear();
    setEagerKey(undefined);
    const cached = !temporary && keepDrafts.current ? savedDrafts.current.get(scopeKey) : undefined;
    const restored = { scopeKey, attachments: cached?.attachments ?? [], commands: cached?.commands ?? [] };
    currentExtras.current = restored;
    setAttachments(restored.attachments);
    setSelectionChips(restored.commands);
    setNotice(undefined);
    setSubmitting(false);
    setModelPanel(null);
    setAttachmentTray(false);
    setBrowseKind(undefined);
    setCameraMode(undefined);
    setEditing(false);
    setForcedSelection(undefined);
    setSelection({ start: valueRef.current.length, end: valueRef.current.length });
    return () => {
      const extras = currentExtras.current;
      if (!temporary && keepDrafts.current && extras.scopeKey === scopeKey) {
        const cache = savedDrafts.current;
        cache.delete(scopeKey);
        if (extras.attachments.length || extras.commands.length) cache.set(scopeKey, extras);
        if (cache.size > 20) {
          const oldest = cache.keys().next().value;
          if (oldest) cache.delete(oldest);
        }
      }
      lifecycle.current++;
      uploadController.current?.abort();
      eagerUpload.current?.controller.abort();
      voiceRef.current.cancel();
      if (releaseSelectionTimer.current) clearTimeout(releaseSelectionTimer.current);
      if (temporary && preparationScope) disposePreparedAttachments(preparationScope);
    };
  }, [preparationScope, scopeKey, temporary]);

  useEffect(() => () => { if (sessionID) disposePreparedAttachments(sessionID); }, [sessionID]);

  useEffect(() => {
    if (!preserveDrafts || temporary || !savedDraftFiles || restoredFilesScope === scopeKey) return;
    const extras = currentExtras.current;
    if (extras.scopeKey !== scopeKey) return;
    const known = new Set(extras.attachments.flatMap((entry) => entry.saved ? [entry.saved.fileID] : []));
    const restored = savedDraftFiles.filter((file) => !known.has(file.fileID)).map(attachedFile);
    const attachments = [...extras.attachments, ...restored];
    currentExtras.current = { ...extras, attachments };
    setAttachments(attachments);
    setRestoredFilesScope(scopeKey);
    const files = savedFiles(attachments);
    if (fileStamp(files) !== fileStamp(savedDraftFiles)) onSavedDraftFilesChange?.(files);
  }, [onSavedDraftFilesChange, preserveDrafts, restoredFilesScope, savedDraftFiles, scopeKey, temporary]);

  useEffect(() => {
    if (!preserveDrafts) {
      savedDrafts.current.clear();
      setRestoredFilesScope("");
    }
  }, [preserveDrafts]);

  useEffect(() => {
    if (!preserveFiles) eagerUpload.current?.controller.abort();
  }, [preserveFiles]);

  useEffect(() => {
    if (!preserveFiles || disabled || voiceActive || busy || uploadController.current || eagerUpload.current) return;
    if (filePolicy?.maxMessageFiles && attachments.length > filePolicy.maxMessageFiles) return;
    const pending = attachments.find((entry) => entry.local && !entry.saved && !failedEagerUploads.current.has(entry.key));
    if (!pending) return;
    const controller = new AbortController();
    const generation = lifecycle.current;
    const current = () => generation === lifecycle.current && !controller.signal.aborted;
    const preparation = { preparationScope, current, temporary: false, policy: filePolicy };
    const promise = uploadDraftAttachment(pending, controller.signal, preparation);
    const transfer = { key: pending.key, controller, promise };
    eagerUpload.current = transfer;
    setEagerKey(pending.key);
    void promise.catch((error: unknown) => {
      if (!current()) return;
      failedEagerUploads.current.add(pending.key);
      const message = error instanceof Error ? error.message : "上传失败";
      setNotice(`${message}，发送时可重试`);
    }).finally(() => {
      if (eagerUpload.current !== transfer) return;
      eagerUpload.current = null;
      setEagerKey(undefined);
      bumpEagerRevision((revision) => revision + 1);
    });
  }, [attachments, busy, disabled, eagerRevision, filePolicy, preparationScope, preserveFiles, submitting, voiceActive]);

  useEffect(() => {
    const controller = new AbortController();
    setCatalog(emptyTools);
    setToolLimit(32);
    setFilePolicy(undefined);
    const init = { signal: controller.signal };
    void composerRequest<{ nativeTools?: NativeToolDefinitionResponse[] }>(origin, request, "/api/v1/settings/model-option-policy", init)
      .then((policy) => { if (!controller.signal.aborted) setCatalog(policy.nativeTools ?? emptyTools); }, () => {});
    void composerRequest<{ maxSelectedToolsPerMessage?: number }>(origin, request, "/api/v1/settings/mcp-policy", init)
      .then((policy) => {
        if (controller.signal.aborted) return;
        const limit = Number(policy.maxSelectedToolsPerMessage);
        setToolLimit(Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 128) : 32);
      }, () => {});
    void composerRequest<ChatFilePolicyResponse>(origin, request, "/api/v1/runtime/chat-file-policy", init)
      .then((policy) => { if (!controller.signal.aborted) setFilePolicy(policy); }, () => {});
    return () => controller.abort();
  }, [accountKey, request, origin]);

  useEffect(() => {
    const controller = new AbortController();
    const revision = ++pinRevision.current;
    void composerRequest<{ settings?: Record<string, string> }>(origin, request, "/api/v1/user/settings", { signal: controller.signal })
      .then(({ settings }) => {
        if (controller.signal.aborted || revision !== pinRevision.current) return;
        const pins = parsePinPlacements(settings?.[pinSetting]);
        pinsRef.current = pins;
        setPreferences((current) => ({ ...current, pins }));
      }, () => {});
    return () => { controller.abort(); ++pinRevision.current; };
  }, [accountKey, origin, request]);

  useEffect(() => { setCommandTab("all"); setCommandPage(1); }, [commandKind]);
  useEffect(() => { setCommandPage(1); }, [trigger?.query]);
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (modelPanel) { setModelPanel(null); return true; }
      if (attachmentTray) { setAttachmentTray(false); return true; }
      if (commandKind) { closeCommands(); return true; }
      return false;
    });
    return () => subscription.remove();
  }, [modelPanel, attachmentTray, commandKind, triggerKey]);

  const focusPending = useRef(false);
  const releaseSelectionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!editing || !focusPending.current) return;
    input.current?.focus();
    focusPending.current = false;
  }, [editing]);
  useImperativeHandle(ref, () => ({
    attachAndFocus(attachment) {
      addAttachments([attachment]);
      focusInput();
    },
    hasPendingContent: () => attachments.length > 0 || selectionChips.length > 0 || voiceActive,
    generationSettings,
  }));

  function setDraft(next: string, caret: number, focus: boolean) {
    const range = { start: caret, end: caret };
    valueRef.current = next;
    selectionRef.current = range;
    onChangeText(next);
    setSelection(range);
    setForcedSelection(range);
    if (releaseSelectionTimer.current) clearTimeout(releaseSelectionTimer.current);
    const generation = lifecycle.current;
    releaseSelectionTimer.current = setTimeout(() => { if (generation === lifecycle.current) setForcedSelection(undefined); }, 55);
    if (focus) focusInput();
  }

  function focusInput() {
    setVoiceMode(false);
    setAttachmentTray(false);
    setModelPanel(null);
    if (input.current) input.current.focus();
    else { focusPending.current = true; setEditing(true); }
  }

  function onDraftChange(next: string) {
    const caret = followDraftEdit(valueRef.current, next, selectionRef.current);
    valueRef.current = next;
    selectionRef.current = caret;
    setSelection(caret);
    setForcedSelection(undefined);
    setNotice(undefined);
    setDismissed("");
    setBrowseKind(undefined);
    onChangeText(next);
  }

  function closeCommands() {
    setBrowseKind(undefined);
    setDismissed(triggerKey);
  }

  function chooseModel(id: string) {
    onModelChange?.(id);
    setPreferences((current) => ({ ...current, recent: [id, ...current.recent.filter((item) => item !== id)].slice(0, 8) }));
  }

  function chooseControl(id: string, value: ControlValue | null) {
    setPreferences((current) => {
      const next = { ...current.controls[activeID] };
      if (value === null) delete next[id]; else next[id] = value;
      return { ...current, controls: { ...current.controls, [activeID]: next } };
    });
  }

  function chooseOptions(option: Record<string, unknown>) {
    if (onParamsChange) onParamsChange(option);
    else setLocalOptions((current) => ({ ...current, [activeID]: option }));
  }

  function choosePin(id: string, placement: "toolbar" | "menu") {
    const controls = model?.controls ?? [];
    const defaults = controls.find((control) => control.id === id)?.placement ?? "menu";
    const pins = { ...pinsRef.current };
    if (defaults === placement) delete pins[id]; else pins[id] = placement;
    const visible = new Set([...controls.map((control) => control.id), ...activeTools.map((tool) => tool.id)]);
    const toolbar = Object.keys(pins).filter((key) => pins[key] === "toolbar");
    const staleOverrides = toolbar.filter((key) => !visible.has(key));
    for (const key of staleOverrides.slice(0, Math.max(0, toolbar.length - 6))) delete pins[key];
    pinsRef.current = pins;
    setPreferences((current) => ({ ...current, pins }));
    const revision = ++pinRevision.current;
    pendingPinWrites.current = pendingPinWrites.current.then(async () => {
      if (revision !== pinRevision.current) return;
      try {
        await composerRequest(origin, request, "/api/v1/user/settings", {
          method: "PATCH", body: JSON.stringify({ settings: { [pinSetting]: JSON.stringify(pins) } }),
          headers: { "Content-Type": "application/json" },
        });
      } catch {
        if (revision === pinRevision.current) setNotice("固定参数暂时无法同步到账号");
      }
    });
  }

  function chooseCommand(command: ComposerCommand) {
    const multiSelect = command.kind === "tool" || command.kind === "knowledge" || command.kind === "skill";
    if (multiSelect) {
      const selected = selectionChips.some((entry) => entry.key === command.key);
      const limit = command.kind === "knowledge" ? 8 : toolLimit;
      if (!selected && selectionChips.filter((entry) => entry.kind === command.kind).length >= limit) {
        setNotice(`最多可选择 ${limit} 项`);
        return;
      }
      setSelectionChips((current) => selected ? current.filter((entry) => entry.key !== command.key) : [...current, command]);
      if (trigger) setBrowseKind(trigger.kind);
    } else {
      setBrowseKind(undefined);
      if (command.kind === "model") chooseModel(command.item.platformModelName);
      if (command.kind === "file") {
        const attachment = attachedFile(savedReference(command.item));
        updateAttachments((current) => current.some((entry) => entry.key === attachment.key || entry.saved?.fileID === command.item.fileID) ? current : [...current, attachment]);
      }
    }
    if (trigger || command.kind === "prompt") {
      const span = trigger ?? selectionRef.current;
      const result = replaceDraftRange(valueRef.current, span, command.kind === "prompt" ? command.item.content : "");
      setDraft(result.text, result.caret, true);
    }
  }

  function updateAttachments(change: (previous: DraftAttachment[]) => DraftAttachment[]) {
    const extras = currentExtras.current;
    if (extras.scopeKey !== scopeKey) return;
    const next = change(extras.attachments);
    if (next === extras.attachments) return;
    currentExtras.current = { ...extras, attachments: next };
    setAttachments(next);
    const { enabled, update } = persistence.current;
    if (enabled && update) {
      const previousFiles = savedFiles(extras.attachments);
      const nextFiles = savedFiles(next);
      if (fileStamp(previousFiles) !== fileStamp(nextFiles)) update(nextFiles);
    }
  }

  function addAttachments(files: ComposerAttachment[]) {
    if (!files.length) return;
    updateAttachments((current) => withLocalAttachments(current, files));
    setAttachmentTray(false);
    setNotice(undefined);
  }

  function removeAttachment(key: string) {
    if (eagerUpload.current?.key === key) eagerUpload.current.controller.abort();
    completedUploads.current.delete(key);
    failedEagerUploads.current.delete(key);
    updateAttachments((current) => current.filter((entry) => entry.key !== key));
  }

  async function selectAttachments(pick: () => Promise<ComposerAttachment[]>) {
    const generation = lifecycle.current;
    try {
      const files = await pick();
      if (generation === lifecycle.current) addAttachments(files);
    } catch (error) {
      if (generation === lifecycle.current) setNotice(error instanceof Error ? error.message : "无法读取附件");
    }
  }

  function generationSettings(): ComposerGenerationSettings {
    const selectedToolIDs = selectionChips.flatMap((entry) => entry.kind === "tool" ? [entry.item.id] : []);
    const knowledgeBaseIDs = selectionChips.flatMap((entry) => entry.kind === "knowledge" ? [entry.item.publicID] : []);
    const skillIDs = selectionChips.flatMap((entry) => entry.kind === "skill" ? [entry.item.id] : []);
    return {
      controls: selections,
      options: Object.keys(options).length ? options : undefined,
      selectedToolIDs: selectedToolIDs.length ? selectedToolIDs : undefined,
      knowledgeBaseIDs: knowledgeBaseIDs.length ? knowledgeBaseIDs : undefined,
      skillIDs: skillIDs.length ? skillIDs : undefined,
    };
  }

  async function uploadDraftAttachment(entry: DraftAttachment, signal: AbortSignal, preparation: AttachmentPreparation) {
    const saved = entry.saved ?? completedUploads.current.get(entry.key);
    if (saved) return saved;
    if (!entry.local) throw new Error("无法读取附件");
    const file = savedReference(await uploadComposerAttachment(origin, request, entry.local, signal, preparation));
    if (preparation.current()) {
      completedUploads.current.set(entry.key, file);
      failedEagerUploads.current.delete(entry.key);
      updateAttachments((current) => current.map((item) => item.key === entry.key ? { ...item, saved: file } : item));
    }
    return file;
  }

  async function send(draft = valueRef.current, outgoing = attachments) {
    if ((!draft.trim() && !outgoing.length) || uploadController.current || busy || disabled || voiceActive) return;
    const maxFiles = temporary ? filePolicy?.temporaryChatMaxAttachments : filePolicy?.maxMessageFiles;
    if (maxFiles !== undefined && maxFiles > 0 && outgoing.length > maxFiles) {
      setNotice(`每条消息最多可添加 ${maxFiles} 个附件`);
      return;
    }
    const controller = new AbortController();
    const generation = lifecycle.current;
    const included = new Set(outgoing.map((item) => item.key));
    const isCurrent = () => generation === lifecycle.current && !controller.signal.aborted;
    const preparation: AttachmentPreparation = { preparationScope, current: isCurrent, temporary, policy: filePolicy };
    uploadController.current = controller;
    setSubmitting(true);
    setNotice(undefined);
    try {
      const local: ComposerAttachment[] = [];
      const saved = new Map<string, ComposerSavedFile>();
      await eagerUpload.current?.promise.catch(() => undefined);
      for (const attachment of outgoing) {
        if (controller.signal.aborted) return;
        if (attachment.saved) saved.set(attachment.saved.fileID, attachment.saved);
        else if (attachment.local && temporary) {
          const prepared = await prepareComposerAttachment(origin, request, attachment.local, controller.signal, preparation);
          local.push(prepared.attachment);
        }
        else if (attachment.local) {
          const file = await uploadDraftAttachment(attachment, controller.signal, preparation);
          saved.set(file.fileID, file);
        }
      }
      if (!isCurrent()) return;
      const limit = filePolicy?.temporaryChatRequestMaxBytes;
      if (temporary && limit && limit > 0 && local.reduce((bytes, item) => bytes + (item.size ?? 0), 0) > limit) {
        throw new Error("附件总大小超出临时对话限制");
      }
      const input: ComposerSendInput = {
        ...generationSettings(),
        text: draft,
        modelId: activeID || modelId,
        attachments: local,
        attachmentDetails: [...saved.values()].map((file) => ({
          ...file,
          fileKind: file.mimeType?.startsWith("image/") ? "image" : "file",
        })),
        fileIDs: [...saved.keys()],
      };
      const accepted = await onSend(input);
      if (accepted === false || generation !== lifecycle.current) return;
      if (valueRef.current === draft) setDraft("", 0, false);
      for (const key of included) completedUploads.current.delete(key);
      updateAttachments((current) => current.filter((entry) => !included.has(entry.key)));
      setCommandTab("all");
      closeCommands();
    } catch (error) {
      if (!controller.signal.aborted && generation === lifecycle.current) setNotice(error instanceof Error ? error.message : "发送失败");
    } finally {
      if (uploadController.current === controller) { uploadController.current = null; setSubmitting(false); }
    }
  }

  function openCamera(mode: "camera" | "problem") {
    focusPending.current = false;
    Keyboard.dismiss();
    setModelPanel(null);
    setAttachmentTray(false);
    setCameraMode(mode);
  }

  function switchVoiceMode() {
    if (voiceMode) { focusInput(); return; }
    setVoiceMode(true);
    setEditing(false);
    setAttachmentTray(false);
    Keyboard.dismiss();
  }

  const voiceStartSelection = useRef<{ generation: number; text: string; range: DraftSelection } | null>(null);
  function startVoice() {
    setNotice(undefined);
    setVoiceCancel(false);
    setModelPanel(null);
    setAttachmentTray(false);
    voiceStartSelection.current = { generation: lifecycle.current, text: valueRef.current, range: selectionRef.current };
    void voice.start().catch(() => {});
  }

  function endVoice(cancel: boolean) {
    const session = voiceStartSelection.current;
    voiceStartSelection.current = null;
    setVoiceCancel(false);
    if (cancel) { voice.cancel(); return; }
    void voice.finish().then((transcript) => {
      if (!transcript || !session || session.generation !== lifecycle.current) return;
      const source = valueRef.current;
      const range = source === session.text ? session.range : { start: source.length, end: source.length };
      const result = replaceDraftRange(source, range, transcript);
      setDraft(result.text, result.caret, false);
      setVoiceMode(false);
    });
  }

  const selectKeys = new Set(selectionChips.map((command) => command.key));
  for (const entry of attachments) if (entry.saved) selectKeys.add(`file:${entry.saved.fileID}`);
  if (activeID) selectKeys.add(`model:${activeID}`);
  const showTextInput = composing && !voiceMode;
  const effectiveNotice = notice || voice.error;

  return (
    <View style={styles.wrap}>
      {voice.status === "recording" ? <VoiceHalo tint={voiceCancel ? palette.cancel : palette.active} /> : null}
      {commandKind ? <CommandMenu origin={origin} palette={palette} kind={commandKind} temporary={temporary} knowledgeEnabled={knowledgeEnabled}
        results={results} tab={activeCommandTab} selected={selectKeys} onTab={(tab) => { setCommandTab(tab); setCommandPage(1); }}
        onSelect={chooseCommand} onClose={closeCommands} onMore={() => setCommandPage((page) => page + 1)} /> : null}
      <ModelControls model={model} models={models} recent={preferences.recent} pins={preferences.pins} selections={selections}
        tools={activeTools} options={options} panel={modelPanel} palette={palette} origin={origin}
        onPanel={(panel) => { if (panel && panel.kind !== "advanced" && panel.kind !== "control") Keyboard.dismiss(); setModelPanel(panel); closeCommands(); setAttachmentTray(false); }}
        onSelect={chooseModel} onControl={chooseControl} onTool={(tool: ComposerTool) => chooseOptions(toggleTool(options, tool, activeTools))}
        onPin={choosePin}
        onOptions={chooseOptions} />
      <View style={[styles.card, { borderColor: voiceActive ? (voiceCancel ? palette.cancel : palette.active) : palette.edge, backgroundColor: palette.surface, shadowColor: palette.ink }]}>
        {attachments.length || selectionChips.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={styles.chips}>
            {attachments.map((attachment) => (
              <View key={attachment.key} style={[styles.attachment, { backgroundColor: palette.chip }]}>
                {attachment.local && attachment.mimeType?.startsWith("image/") ?
                  <Image source={{ uri: attachment.local.uri }} style={styles.thumbnail} /> : <FileText size={15} color={palette.quiet} strokeWidth={1.8} />}
                <Text numberOfLines={1} style={[styles.attachmentName, { color: palette.ink }]}>{attachment.name}</Text>
                {eagerKey === attachment.key ? <ActivityIndicator accessibilityLabel="正在上传附件" size="small" color={palette.active} /> : null}
                <Pressable accessibilityRole="button" accessibilityLabel={`移除附件 ${attachment.name}`} disabled={submitting}
                  onPress={() => removeAttachment(attachment.key)} style={styles.remove}>
                  <X size={14} color={palette.quiet} />
                </Pressable>
              </View>
            ))}
            {selectionChips.map((command) => {
              const Icon = command.kind === "skill" ? Sparkles : command.kind === "tool" ? Wrench : BookOpen;
              return (
                <View key={command.key} style={[styles.attachment, { backgroundColor: palette.activeFill }]}>
                  <Icon size={15} color={palette.active} strokeWidth={1.8} />
                  <Text numberOfLines={1} style={[styles.attachmentName, { color: palette.active }]}>{command.label}</Text>
                  <Pressable accessibilityRole="button" accessibilityLabel={`${selectionLabel(command.key)} ${command.label}`}
                    onPress={() => setSelectionChips((current) => current.filter((entry) => entry.key !== command.key))} style={styles.remove}>
                    <X size={14} color={palette.active} />
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>
        ) : null}
        <View style={styles.inputRow}>
          <ComposerIcon label="相机" disabled={disabled || submitting || voiceActive} onPress={() => openCamera("camera")}>
            <Camera size={26} color={palette.ink} strokeWidth={2.15} />
          </ComposerIcon>
          {showTextInput ? (
            <TextInput ref={input} editable={!disabled} multiline value={value} placeholder={placeholder} placeholderTextColor={palette.muted}
              accessibilityLabel={placeholder} autoCapitalize="none" underlineColorAndroid="transparent"
              selection={forcedSelection} onChangeText={onDraftChange}
              onKeyPress={(event) => { if (event.nativeEvent.key === "Escape") closeCommands(); }}
              onFocus={() => { setEditing(true); setModelPanel(null); setAttachmentTray(false); }}
              onBlur={() => { setEditing(false); setBrowseKind(undefined); }}
              onSelectionChange={(event) => {
                const next = event.nativeEvent.selection;
                if (forcedSelection && (next.start !== forcedSelection.start || next.end !== forcedSelection.end)) return;
                selectionRef.current = next;
                setSelection(next);
              }}
              onContentSizeChange={(event) => setInputHeight(Math.min(103, Math.max(24, event.nativeEvent.contentSize.height)))}
              style={[styles.textInput, { color: palette.ink, height: inputHeight }]} />
          ) : (
            <VoiceSurface label={voice.status === "transcribing" ? "正在转写" : voiceActive
              ? voiceCancel ? "松开取消" : voice.status === "preparing" ? "正在启动录音" : voice.atLimit ? "达到录音时限 · 松开转写" : "松开转写 · 上滑取消"
              : voiceMode ? "按住说话" : placeholder}
              disabled={disabled || submitting || busy || voice.status === "transcribing"} active={voiceActive}
              accent={voiceCancel ? palette.cancel : palette.active} color={voiceMode ? palette.ink : palette.muted}
              onTap={voiceMode ? undefined : focusInput} onStart={startVoice} onEnd={endVoice} onCancelChange={setVoiceCancel} />
          )}
          {busy && onStop ? (
            <ComposerIcon label="停止生成" onPress={onStop} primary={palette}><Square size={14} fill={palette.inverse} color={palette.inverse} /></ComposerIcon>
          ) : shouldShowActivity(submitting, voice.status) ? (
            <View accessibilityLabel={submitting ? "正在发送" : "正在转写"} style={styles.icon}><ActivityIndicator color={palette.active} /></View>
          ) : canSend && !voiceActive && !voiceMode ? (
            <ComposerIcon label="发送" disabled={disabled || busy} onPress={() => void send()} primary={palette}>
              <ArrowUp size={20} strokeWidth={2.25} color={palette.inverse} />
            </ComposerIcon>
          ) : (
            <ComposerIcon label={voiceMode ? "切换到键盘" : "切换到按住说话"} disabled={disabled || voiceActive} onPress={switchVoiceMode}>
              {voiceMode ? <KeyboardIcon size={25} color={palette.ink} strokeWidth={1.9} /> : (
                <View style={[styles.voiceRing, { borderColor: palette.ink }]}><AudioLines size={15} color={palette.ink} strokeWidth={2} /></View>
              )}
            </ComposerIcon>
          )}
          <ComposerIcon label={attachmentTray ? "关闭附件面板" : "添加附件"} expanded={attachmentTray} disabled={disabled || submitting || voiceActive}
            onPress={() => { closeCommands(); setModelPanel(null); setAttachmentTray(!attachmentTray); Keyboard.dismiss(); }}>
            <CirclePlus size={26} strokeWidth={2.1} color={palette.ink} style={attachmentTray ? styles.rotated : undefined} />
          </ComposerIcon>
        </View>
      </View>
      {attachmentTray ? (
        <View style={[styles.tray, { borderColor: palette.line }]}>
          <TrayItem icon={<Camera size={18} strokeWidth={1.7} color={palette.ink} />} label="相机" palette={palette} onPress={() => openCamera("camera")} />
          <TrayItem icon={<Images size={18} strokeWidth={1.7} color={palette.ink} />} label="相册" palette={palette} onPress={() => void selectAttachments(pickImageAttachments)} />
          <TrayItem icon={<Paperclip size={18} strokeWidth={1.7} color={palette.ink} />} label="文件" palette={palette} onPress={() => void selectAttachments(pickFileAttachments)} />
        </View>
      ) : null}
      {effectiveNotice ? <Text accessibilityRole="alert" style={[styles.notice, { color: palette.danger }]}>{effectiveNotice}</Text> : null}
      {cameraMode ? <CameraComposer visible mode={cameraMode} onClose={() => setCameraMode(undefined)} onSubmit={(files, mode) => {
        setCameraMode(undefined);
        addAttachments(files);
        if (mode === "problem" && files.length) {
          const current = valueRef.current;
          const prompt = current.includes(defaultPrompt) ? current : current.trim() ? `${current}\n\n${defaultPrompt}` : defaultPrompt;
          setDraft(prompt, prompt.length, false);
          void send(prompt, currentExtras.current.attachments);
        }
      }} /> : null}
    </View>
  );
}

function VoiceHalo({ tint }: { tint: string }) {
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.voiceHalo}>
      <Svg width="100%" height="100%" viewBox="0 0 600 180" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id="voice-halo" cx="50%" cy="108%" r="85%">
            <Stop offset="0%" stopColor={tint} stopOpacity={0.55} />
            <Stop offset="54%" stopColor={tint} stopOpacity={0.22} />
            <Stop offset="100%" stopColor={tint} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x={0} y={0} width={600} height={180} fill="url(#voice-halo)" />
      </Svg>
    </View>
  );
}

function shouldShowActivity(submitting: boolean, status: string) {
  return submitting || status === "transcribing";
}

function ComposerIcon({ label, onPress, children, disabled, expanded, primary }: {
  label: string; onPress: () => void; children: ReactNode; disabled?: boolean; expanded?: boolean; primary?: Palette;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, expanded }} disabled={disabled}
      onPress={onPress} style={({ pressed }) => [styles.icon, disabled && styles.disabled, pressed && styles.pressed]}>
      {primary ? <View style={[styles.primaryIcon, { backgroundColor: primary.ink }]}>{children}</View> : children}
    </Pressable>
  );
}

function TrayItem({ icon, label, palette, onPress }: { icon: ReactNode; label: string; palette: Palette; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.trayItem, { backgroundColor: palette.chip }, pressed && styles.pressed]}>
      {icon}<Text style={[styles.trayText, { color: palette.ink }]}>{label}</Text>
    </Pressable>
  );
}

function VoiceSurface({ label, color, accent, disabled, active, onTap, onStart, onEnd, onCancelChange }: {
  label: string; color: string; accent: string; disabled: boolean; active: boolean;
  onTap?: () => void; onStart: () => void; onEnd: (cancel: boolean) => void; onCancelChange: (canceled: boolean) => void;
}) {
  const track = useRef<{ x: number; y: number; began: boolean; canceled: boolean; moved: boolean } | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timeout.current) clearTimeout(timeout.current); }, []);
  const onDown = (event: GestureResponderEvent) => {
    const { pageX, pageY } = event.nativeEvent;
    const frame = { x: pageX, y: pageY, began: false, canceled: false, moved: false };
    track.current = frame;
    timeout.current = setTimeout(() => {
      if (track.current !== frame || frame.moved) return;
      frame.began = true;
      onStart();
    }, onTap ? 260 : 110);
  };
  const onUp = (terminated: boolean) => {
    if (timeout.current) clearTimeout(timeout.current);
    timeout.current = null;
    const frame = track.current;
    track.current = null;
    if (frame?.began) onEnd(terminated || frame.canceled);
    else if (!terminated && !frame?.moved) onTap?.();
  };
  return (
    <View accessibilityRole="button" accessibilityLabel={label} accessible accessibilityState={{ disabled }}
      accessibilityHint={onTap ? "轻点输入，按住开始录音" : "按住开始录音，上滑取消"}
      accessibilityActions={[{ name: "activate" }, { name: "longpress", label: active ? "结束录音" : "开始录音" }]}
      onAccessibilityAction={(event) => {
        if (disabled) return;
        if (active) onEnd(false);
        else if (event.nativeEvent.actionName === "activate" && onTap) onTap();
        else onStart();
      }}
      onStartShouldSetResponder={() => !disabled} onResponderGrant={onDown}
      onResponderMove={(event) => {
        const frame = track.current;
        if (!frame) return;
        const y = event.nativeEvent.pageY - frame.y;
        const x = event.nativeEvent.pageX - frame.x;
        if (!frame.began && Math.max(Math.abs(y), Math.abs(x)) > 12) frame.moved = true;
        if (frame.began && (y <= -60) !== frame.canceled) {
          frame.canceled = y <= -60;
          onCancelChange(frame.canceled);
        }
      }}
      onResponderRelease={() => onUp(false)} onResponderTerminate={() => onUp(true)}
      onResponderTerminationRequest={() => !track.current?.began}
      style={[styles.voiceSurface, !onTap && styles.centeredVoice]}>
      {active ? <Mic size={16} strokeWidth={1.7} color={accent} /> : null}
      <Text numberOfLines={1} style={[styles.holdText, { color: active ? accent : color }, !onTap && styles.holdBold]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: "100%", maxWidth: 720, alignSelf: "center", paddingHorizontal: 12, paddingBottom: 7, zIndex: 4 },
  card: { borderWidth: 1, borderRadius: 15, shadowOpacity: 0.08, shadowRadius: 4, shadowOffset: { width: 0, height: 2 }, elevation: 2 },
  inputRow: { flexDirection: "row", alignItems: "center", minHeight: 47, gap: 1, paddingHorizontal: 3 },
  icon: { width: 40, height: 44, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  primaryIcon: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  voiceRing: { width: 25, height: 25, borderWidth: 2, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  voiceHalo: { position: "absolute", bottom: 0, left: 0, right: 0, height: 180 },
  rotated: { transform: [{ rotate: "45deg" }] },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.62 },
  textInput: { flex: 1, flexBasis: 0, minWidth: 0, paddingHorizontal: 2, paddingVertical: 0, fontSize: 15, lineHeight: 22, includeFontPadding: false, textAlignVertical: "center" },
  voiceSurface: { alignSelf: "stretch", flex: 1, flexBasis: 0, minWidth: 0, flexDirection: "row", gap: 5, alignItems: "center", paddingHorizontal: 2 },
  centeredVoice: { justifyContent: "center" },
  holdText: { flexShrink: 1, fontSize: 15, includeFontPadding: false, textAlignVertical: "center" },
  holdBold: { fontWeight: "600", fontSize: 14 },
  chips: { paddingTop: 7, paddingHorizontal: 6, gap: 5, alignItems: "center" },
  attachment: { borderRadius: 7, minHeight: 30, minWidth: 56, paddingLeft: 5, flexDirection: "row", gap: 4, alignItems: "center" },
  thumbnail: { width: 24, height: 24, borderRadius: 4 },
  attachmentName: { fontSize: 12, maxWidth: 122, includeFontPadding: false },
  remove: { width: 28, minHeight: 32, justifyContent: "center", alignItems: "center" },
  tray: { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 10, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, maxWidth: 480 },
  trayItem: { flex: 1, minHeight: 44, borderRadius: 10, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 7 },
  trayText: { fontSize: 13, includeFontPadding: false },
  notice: { fontSize: 12, paddingTop: 5, paddingHorizontal: 4, includeFontPadding: false },
});
