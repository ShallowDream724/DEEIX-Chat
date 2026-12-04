import type { ChatFilePolicyResponse, FileObjectResponse, NativeToolDefinitionResponse } from "@deeix/api-contract";
import * as SecureStore from "expo-secure-store";
import {
  ArrowUp, BookOpen, FileText, Images, Maximize2, Minimize2,
  Paperclip, Square, Sparkles, Wrench, X,
} from "lucide-react-native";
import { useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator, BackHandler, Image, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions,
} from "react-native";
import { CameraComposer, pickFileAttachments, pickImageAttachments, useVoiceComposer } from "../media";
import { deleteCapture } from "../media/attachments";
import { disposePreparedAttachments } from "../pictures/prepare-attachment";
import { cameraFollowUpContext } from "../question-answers/question-context";
import { solveCameraQuestions } from "../question-answers/solve-questions";
import { WindowKeyboardInsetActive } from "../system/window-keyboard";
import type { CameraFollowUpInput, CameraSubmitDetails, CameraVisionOptions } from "../vision/camera-vision-api";
import { CommandMenu } from "./command-menu";
import { InputGlyph } from "./input-glyph";
import { ComposerAttachmentButton } from "./composer-attachment-button";
import { draftLayout } from "./draft-layout";
import { composerAttachmentScope, composerRequest, prepareComposerAttachment, uploadComposerAttachment, type AttachmentPreparation } from "./composer-api";
import { useComposerCommands, type CommandTab, type ComposerCommand } from "./composer-commands";
import type { ChatComposerProps, ComposerAttachment, ComposerGenerationSettings, ComposerModel, ComposerPictureFollowUp, ComposerSavedFile, ComposerSendInput, ControlSelections, ControlValue } from "./composer-contract";
import { ComposerKeyboardScope, hasNativeComposerKeyboard } from "./composer-keyboard";
import { modelNativeTools, selectedControls, toggleTool, type ComposerTool } from "./composer-model";
import { useComposerPalette, type ComposerPalette as Palette } from "./composer-theme";
import { followDraftEdit, replaceDraftRange, resolveComposerTrigger, type DraftSelection } from "./draft-selection";
import { ModelControls, type ModelPanel, type PinPreferences } from "./model-controls";
import { VoiceHoldOverlay, VoiceSurface, voiceHoldTint } from "./voice-hold-overlay";
import { useComposerSpeechActions } from "./use-composer-speech-actions";
import { useVoicePreview } from "./use-voice-preview";
import { SpeechDraftInput } from "./speech-draft-input";

export type { ChatComposerHandle, ChatComposerProps, ComposerAttachment, ComposerGenerationSettings, ComposerModel, ComposerSavedFile, ComposerSendInput } from "./composer-contract";

const placeholder = "发消息或按住说话";
const inputIconWidth = 40;
const inputTapHeight = 44;
const inputRowGap = 1;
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
  pendingUpload?: Promise<ComposerSavedFile>;
  cancelPendingUpload?: () => void;
  releaseLocal?: () => void;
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

function withLocalAttachments(
  current: DraftAttachment[], files: ComposerAttachment[], transfers?: CameraSubmitDetails, ownedFiles?: ReadonlySet<ComposerAttachment>,
) {
  const next = new Map(current.map((entry) => [entry.key, entry]));
  const attached = new Set(current.flatMap((entry) => entry.saved ? [entry.saved.fileID] : []));
  for (const [index, file] of files.entries()) {
    const key = `local:${file.uri}:${file.name}`;
    const previous = next.get(key);
    const saved = transfers?.uploaded?.[index] ?? previous?.saved;
    const transferred = transfers?.pendingUploads?.[index];
    const pendingUpload = saved ? undefined : transferred ?? previous?.pendingUpload;
    if (saved && !previous?.saved && attached.has(saved.fileID)) continue;
    if (saved) attached.add(saved.fileID);
    if (!previous || saved !== previous.saved || pendingUpload !== previous.pendingUpload) {
      const cancelUpload = transfers?.cancelUpload;
      const cancelPendingUpload = pendingUpload && (transferred && cancelUpload
        ? () => cancelUpload(file) : previous?.cancelPendingUpload);
      const releaseLocal = previous?.releaseLocal ?? (ownedFiles?.has(file) ? () => deleteCapture(file.uri) : undefined);
      next.set(key, { key, name: file.name, mimeType: file.mimeType, local: file, saved, pendingUpload, cancelPendingUpload, releaseLocal });
    }
  }
  return [...next.values()];
}

function disposeDraftAttachments(attachments: DraftAttachment[]) {
  for (const entry of attachments) {
    entry.cancelPendingUpload?.();
    entry.releaseLocal?.();
  }
}

function selectionLabel(key: string) {
  return ({ skill: "取消技能", tool: "取消工具", knowledge: "取消知识库" }[key.split(":")[0]] || "移除");
}

export function ChatComposer({
  ref, value, onChangeText, onSend, disabled = false, busy = false, onStop, models = emptyModels, modelId, onModelChange,
  params, onParamsChange, origin, fetcher, temporary = false, conversationKey = "", accountKey = "", sessionID = "", session,
  preserveDrafts = true, restoreDraftOnFailure = true, reuseModelOptions = true, sendShortcut = "enter", heightPreference, billingEnabled = true,
  savedDraftFiles, onSavedDraftFilesChange, voiceEnabled = true, onDictationChange, viewport, expanded = false, onExpandedChange,
}: ChatComposerProps) {
  const palette = useComposerPalette();
  const request = useMemo<typeof fetch>(() => fetcher ?? ((url, init) => fetch(new URL(String(url), origin).href, init)), [fetcher, origin]);
  const input = useRef<TextInput>(null);
  const [editing, setEditing] = useState(false);
  const [voiceSelected, setVoiceMode] = useState(false);
  const voiceMode = !expanded && voiceEnabled && voiceSelected && !value.length;
  const dimensions = useWindowDimensions();
  const [contentHeight, setContentHeight] = useState(0);
  const { maximum, expandAfter } = draftLayout(viewport?.width ?? dimensions.width,
    viewport?.height ?? dimensions.height, dimensions.fontScale, heightPreference);
  const minimumHeight = heightPreference === "loose" ? 48 : Platform.OS === "android" ? inputTapHeight : 24;
  const draftTools = value.length > 0 || expanded;
  const showExpand = !!onExpandedChange && (expanded || (value.length > 0 && contentHeight > expandAfter + 0.5));
  const [selection, setSelection] = useState<DraftSelection>(() => ({ start: value.length, end: value.length }));
  const [forcedSelection, setForcedSelection] = useState<DraftSelection>();
  const forcedSelectionRef = useRef<DraftSelection>(undefined);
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
  const voice = useVoiceComposer({ origin, request }, voiceEnabled, sessionID || accountKey, session);
  const valueRef = useRef(value);
  const selectionRef = useRef(selection);
  const lifecycle = useRef(0);
  const keepDrafts = useRef(preserveDrafts);
  const uploadController = useRef<AbortController | null>(null);
  const eagerUpload = useRef<PendingAttachmentUpload | null>(null);
  const completedUploads = useRef(new Map<string, ComposerSavedFile>());
  const failedEagerUploads = useRef(new Set<string>());
  const pinRevision = useRef(0);
  const pendingPinWrites = useRef(Promise.resolve());
  const pinsRef = useRef(preferences.pins);
  const scopeKey = JSON.stringify([origin, accountKey, sessionID, conversationKey, temporary]);
  const submitWithEnter = sendShortcut === "enter";
  const preparationScope = composerAttachmentScope(sessionID, conversationKey, temporary);
  const savedDrafts = useRef(new Map<string, DraftExtras>());
  const currentExtras = useRef({ scopeKey, attachments, commands: selectionChips });
  if (currentExtras.current.scopeKey === scopeKey) currentExtras.current = { scopeKey, attachments, commands: selectionChips };
  valueRef.current = value;
  selectionRef.current = selection;
  keepDrafts.current = preserveDrafts;
  pinsRef.current = preferences.pins;
  const model = models.find((entry) => entry.platformModelName === modelId) ?? models[0];
  const activeID = model?.platformModelName ?? "";
  const controlScope = JSON.stringify([scopeKey, activeID]);
  const persistControls = reuseModelOptions && !temporary;
  const [localControls, setLocalControls] = useState<{ scope: string; values: ControlSelections }>();
  const savedControls = (persistControls ? preferences.controls[activeID] : localControls?.scope === controlScope ? localControls.values : undefined) ?? emptyControls;
  const selections = useMemo(() => selectedControls(model?.controls ?? [], savedControls), [model?.controls, savedControls]);
  const options = params ?? localOptions[activeID] ?? emptyOptions;
  const activeTools = useMemo(() => modelNativeTools(model, catalog), [model, catalog]);
  const currentTrigger = resolveComposerTrigger(value, selection);
  const triggerKey = currentTrigger ? `${currentTrigger.kind}:${currentTrigger.start}:${currentTrigger.end}:${currentTrigger.query}` : "";
  const trigger = editing && !modelPanel && !attachmentTray && dismissed !== triggerKey ? currentTrigger : null;
  const commandKind = trigger?.kind ?? (editing ? browseKind : undefined);
  const knowledgeEnabled = filePolicy?.ragAvailable !== false;
  const activeCommandTab = !knowledgeEnabled && commandTab === "knowledge" ? "all" : commandTab;
  const results = useComposerCommands(commandKind, trigger?.query ?? "", activeCommandTab, commandPage, origin, accountKey, request, temporary, knowledgeEnabled, models);
  const speech = useComposerSpeechActions({
    scope: scopeKey, enabled: voiceEnabled, draft: value, voice,
    canStart: () => !disabled && !busy && !submitting && !uploadController.current,
    insertion: () => ({ base: valueRef.current, range: selectionRef.current }),
    keyboard: () => ({ fieldFocused: Boolean(input.current?.isFocused()), keyboardVisible: Keyboard.isVisible() }),
    started: (mode) => {
      setNotice(undefined);
      setModelPanel(null);
      setAttachmentTray(false);
      if (mode === "hold") Keyboard.dismiss();
      else setVoiceMode(false);
    },
    commit: (text, range, focus) => { setVoiceMode(false); applyDraft(text, range, focus); },
    send: (text, current) => send(text, [], current), notice: setNotice,
  });
  const voiceAttempt = speech.owner;
  const voiceHeld = speech.mode === "hold" && !speech.attempt?.released;
  const dictating = speech.mode === "dictate";
  useLayoutEffect(() => {
    if (!dictating) return;
    onDictationChange?.(true);
    return () => onDictationChange?.(false);
  }, [dictating, onDictationChange]);
  const voiceActive = !speech.finishingDictation && (Boolean(speech.mode) || voice.status !== "idle");
  const preserveFiles = preserveDrafts && !temporary && savedDraftFiles !== undefined && restoredFilesScope === scopeKey;
  const persistence = useRef({ enabled: preserveFiles, update: onSavedDraftFilesChange });
  persistence.current = { enabled: preserveFiles, update: onSavedDraftFilesChange };
  const canSend = value.trim().length > 0 || attachments.length > 0;
  const followUpFromCamera = useRef(continueCameraQuestion);
  followUpFromCamera.current = continueCameraQuestion;
  const bankUserId = session?.user.publicID;
  const bankOwner = useMemo(() => bankUserId ? { origin, userId: bankUserId } : undefined, [origin, bankUserId, sessionID]);
  const cameraOptions = useMemo<CameraVisionOptions>(() => ({
    origin,
    request,
    preparation: { preparationScope, current: () => currentExtras.current.scopeKey === scopeKey, temporary, policy: filePolicy },
    bankOwner,
    onSolve: session ? (capture, signal) => solveCameraQuestions(capture, {
      session, request, modelID: activeID || modelId || "", model, policy: filePolicy,
      controls: selections, options: Object.keys(options).length ? options : undefined,
    }, signal) : undefined,
    onFollowUp: (input) => followUpFromCamera.current(input),
  }), [activeID, bankOwner, filePolicy, model, modelId, options, origin, preparationScope, request, scopeKey, selections, session, temporary]);

  useEffect(() => {
    lifecycle.current++;
    uploadController.current = null;
    eagerUpload.current = null;
    completedUploads.current.clear();
    failedEagerUploads.current.clear();
    setEagerKey(undefined);
    const cached = !temporary && keepDrafts.current ? savedDrafts.current.get(scopeKey) : undefined;
    if (cached) savedDrafts.current.delete(scopeKey);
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
    releaseDraftSelection();
    setSelection({ start: valueRef.current.length, end: valueRef.current.length });
    return () => {
      const extras = currentExtras.current;
      if (!temporary && keepDrafts.current && extras.scopeKey === scopeKey) {
        const cache = savedDrafts.current;
        cache.delete(scopeKey);
        if (extras.attachments.length || extras.commands.length) cache.set(scopeKey, extras);
        if (cache.size > 20) {
          const oldest = cache.keys().next().value;
          const dropped = oldest ? cache.get(oldest) : undefined;
          if (oldest && dropped) {
            disposeDraftAttachments(dropped.attachments);
            cache.delete(oldest);
          }
        }
      } else if (extras.scopeKey === scopeKey) {
        disposeDraftAttachments(extras.attachments);
      }
      lifecycle.current++;
      uploadController.current?.abort();
      eagerUpload.current?.controller.abort();
      if (releaseSelectionTimer.current) clearTimeout(releaseSelectionTimer.current);
      if (temporary && preparationScope) disposePreparedAttachments(preparationScope);
    };
  }, [preparationScope, scopeKey, temporary]);

  useEffect(() => () => {
    if (sessionID) disposePreparedAttachments(sessionID);
    disposeDraftAttachments(currentExtras.current.attachments);
    for (const { attachments } of savedDrafts.current.values()) disposeDraftAttachments(attachments);
    savedDrafts.current.clear();
  }, [sessionID]);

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
      for (const { attachments } of savedDrafts.current.values()) disposeDraftAttachments(attachments);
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
      if (speech.discard()) return true;
      if (modelPanel) { setModelPanel(null); return true; }
      if (attachmentTray) { setAttachmentTray(false); return true; }
      if (commandKind) { closeCommands(); return true; }
      if (expanded) { onExpandedChange?.(false); return true; }
      return false;
    });
    return () => subscription.remove();
  }, [modelPanel, attachmentTray, commandKind, triggerKey, expanded, onExpandedChange]);

  const focusPending = useRef(false);
  const releaseSelectionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = Keyboard.addListener("keyboardDidHide", () => {
      // Android Back may leave a focused editor with no IME. Reset that stale
      // focus so the next tap opens the keyboard on both empty and filled drafts.
      if (voiceAttempt.current?.mode !== "dictate" || voiceAttempt.current.released) input.current?.blur();
    });
    return () => subscription.remove();
  }, []);
  useLayoutEffect(() => {
    if (voiceMode || !focusPending.current) return;
    focusPending.current = false;
    if (!disabled) input.current?.focus();
  }, [disabled, voiceMode]);
  useImperativeHandle(ref, () => ({
    sendPictureFollowUp,
    draftPictureFollowUp,
    reuseMediaFile(file, nextModel, replace) {
      if (temporary || busy || disabled || uploadController.current || voiceActive) return false;
      const attachment = attachedFile(file);
      updateAttachments((current) => replace ? [attachment]
        : current.some((entry) => entry.saved?.fileID === file.fileID) ? current : [...current, attachment]);
      if (nextModel !== activeID) chooseModel(nextModel);
      focusInput();
      return true;
    },
    hasPendingContent: () => attachments.length > 0 || selectionChips.length > 0 || voiceActive,
    cancelVoice: speech.cancel,
    stopDictation: speech.stopDictation,
    generationSettings,
  }));

  function setDraft(next: string, caret: number, focus: boolean) {
    if (next !== valueRef.current) speech.cancelFinishingDictation();
    applyDraft(next, { start: caret, end: caret }, focus);
  }

  function releaseDraftSelection() {
    forcedSelectionRef.current = undefined;
    setForcedSelection(undefined);
    if (releaseSelectionTimer.current) clearTimeout(releaseSelectionTimer.current);
  }

  function applyDraft(next: string, range: DraftSelection, focus: boolean) {
    const changed = next !== valueRef.current;
    valueRef.current = next;
    selectionRef.current = range;
    if (changed) onChangeText(next);
    setSelection(range);
    forcedSelectionRef.current = range;
    setForcedSelection(range);
    if (releaseSelectionTimer.current) clearTimeout(releaseSelectionTimer.current);
    const generation = lifecycle.current;
    releaseSelectionTimer.current = setTimeout(() => { if (generation === lifecycle.current) releaseDraftSelection(); }, 55);
    if (focus) focusInput();
  }

  function focusInput() {
    if (disabled) return;
    setVoiceMode(false);
    setAttachmentTray(false);
    setModelPanel(null);
    if (input.current) input.current.focus();
    else focusPending.current = true;
  }

  function onDraftChange(next: string) {
    if (next === valueRef.current) return;
    const attempt = voiceAttempt.current;
    // A callback from the editor's previous render can arrive as dictation starts.
    if (attempt?.mode === "dictate" && !attempt.released) return;
    speech.cancelFinishingDictation();
    const caret = followDraftEdit(valueRef.current, next, selectionRef.current);
    valueRef.current = next;
    selectionRef.current = caret;
    setSelection(caret);
    releaseDraftSelection();
    setNotice(undefined);
    setDismissed("");
    setBrowseKind(undefined);
    onChangeText(next);
  }

  function canFollowUpFromPicture(scope: string) {
    return scope === conversationKey && currentExtras.current.scopeKey === scopeKey
      && !disabled && !busy && !uploadController.current && !isVoiceBusy();
  }

  function sendPictureFollowUp({ text, file }: ComposerPictureFollowUp, scope: string, current: () => boolean) {
    if (!canFollowUpFromPicture(scope) || !text.trim() || (temporary && "fileID" in file)) return Promise.resolve(false);
    const attachment = "fileID" in file ? attachedFile(file) : withLocalAttachments([], [file])[0];
    return send(text.trim(), [attachment], undefined, current);
  }

  function draftPictureFollowUp({ text, file }: ComposerPictureFollowUp, scope: string) {
    if (!canFollowUpFromPicture(scope) || (temporary && "fileID" in file)) return undefined;
    if ("fileID" in file) {
      updateAttachments((current) => current.some((entry) => entry.saved?.fileID === file.fileID) ? current : [...current, attachedFile(file)]);
    } else {
      addAttachments([file], undefined, temporary ? undefined : new Set([file]));
    }
    const prompt = text.trim();
    if (prompt) {
      const current = valueRef.current;
      const next = current ? `${current}\n\n${prompt}` : prompt;
      setDraft(next, next.length, false);
    }
    const generation = lifecycle.current;
    return () => { if (generation === lifecycle.current) focusInput(); };
  }

  function closeCommands() {
    setBrowseKind(undefined);
    setDismissed(triggerKey);
  }

  function submitFromKeyboard(text?: string) {
    if (voiceMode || currentExtras.current.scopeKey !== scopeKey || speech.stopDictation("keyboard")) return;
    void send(text?.trim());
  }

  function chooseModel(id: string) {
    onModelChange?.(id);
    setPreferences((current) => ({ ...current, recent: [id, ...current.recent.filter((item) => item !== id)].slice(0, 8) }));
  }

  function chooseControl(id: string, value: ControlValue | null) {
    if (!persistControls) {
      const next = { ...savedControls };
      if (value === null) delete next[id]; else next[id] = value;
      setLocalControls({ scope: controlScope, values: next });
      return;
    }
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
    const keys = new Set(next.map((entry) => entry.key));
    disposeDraftAttachments(extras.attachments.filter((entry) => !keys.has(entry.key)));
    currentExtras.current = { ...extras, attachments: next };
    setAttachments(next);
    const { enabled, update } = persistence.current;
    if (enabled && update) {
      const previousFiles = savedFiles(extras.attachments);
      const nextFiles = savedFiles(next);
      if (fileStamp(previousFiles) !== fileStamp(nextFiles)) update(nextFiles);
    }
  }

  function addAttachments(files: ComposerAttachment[], transfers?: CameraSubmitDetails, ownedFiles?: ReadonlySet<ComposerAttachment>) {
    if (!files.length) return;
    for (const pending of transfers?.pendingUploads ?? []) void pending?.catch(() => undefined);
    updateAttachments((current) => withLocalAttachments(current, files, temporary ? undefined : transfers, ownedFiles));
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

  async function uploadDraftAttachment(entry: DraftAttachment, signal: AbortSignal, preparation: AttachmentPreparation, trackDraft = true) {
    const saved = entry.saved ?? completedUploads.current.get(entry.key);
    if (saved) return saved;
    if (!entry.local) throw new Error("无法读取附件");
    const pending = await entry.pendingUpload?.catch(() => undefined);
    if (!preparation.current()) throw new Error("附件上传已取消");
    const file = pending ?? savedReference(await uploadComposerAttachment(origin, request, entry.local, signal, preparation));
    if (trackDraft && preparation.current()) {
      completedUploads.current.set(entry.key, file);
      failedEagerUploads.current.delete(entry.key);
      updateAttachments((current) => current.map((item) => item.key === entry.key ? {
        ...item, saved: file, pendingUpload: undefined, cancelPendingUpload: undefined,
      } : item));
    }
    return file;
  }

  async function send(draft = valueRef.current, outgoing = attachments, voiceCurrent?: () => boolean, pictureCurrent?: () => boolean) {
    if ((!draft.trim() && !outgoing.length) || uploadController.current || busy || disabled
      || (voiceCurrent ? !voiceCurrent() : isVoiceBusy())) return false;
    const maxFiles = temporary ? filePolicy?.temporaryChatMaxAttachments : filePolicy?.maxMessageFiles;
    if (maxFiles !== undefined && maxFiles > 0 && outgoing.length > maxFiles) {
      if (pictureCurrent) throw new Error(`每条消息最多可添加 ${maxFiles} 个附件`);
      setNotice(`每条消息最多可添加 ${maxFiles} 个附件`);
      return false;
    }
    if (!voiceCurrent && !pictureCurrent) speech.cancelFinishingDictation();
    const originalDraft = valueRef.current;
    const controller = new AbortController();
    const generation = lifecycle.current;
    const included = new Set(outgoing.map((item) => item.key));
    const isCurrent = () => generation === lifecycle.current && !controller.signal.aborted
      && (voiceCurrent?.() ?? true) && (pictureCurrent?.() ?? true);
    const preparation: AttachmentPreparation = { preparationScope, current: isCurrent, temporary, policy: filePolicy };
    uploadController.current = controller;
    setSubmitting(true);
    if (!pictureCurrent) setNotice(undefined);
    try {
      const local: ComposerAttachment[] = [];
      const saved = new Map<string, ComposerSavedFile>();
      if (!voiceCurrent && !pictureCurrent) await eagerUpload.current?.promise.catch(() => undefined);
      for (const attachment of outgoing) {
        if (!isCurrent()) return false;
        if (attachment.saved) saved.set(attachment.saved.fileID, attachment.saved);
        else if (attachment.local && temporary) {
          const prepared = await prepareComposerAttachment(origin, request, attachment.local, controller.signal, preparation);
          local.push(prepared.attachment);
        }
        else if (attachment.local) {
          const file = await uploadDraftAttachment(attachment, controller.signal, preparation, !pictureCurrent);
          saved.set(file.fileID, file);
        }
      }
      if (!isCurrent()) return false;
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
        keepDraft: Boolean(voiceCurrent || pictureCurrent),
      };
      // A send resolves only when the reply finishes, so clear the composer as soon as the message
      // leaves and put it back if the run fails.
      const typed = !voiceCurrent && !pictureCurrent;
      const cleared = typed && valueRef.current === originalDraft && originalDraft.trim() === draft.trim();
      if (cleared) {
        setDraft("", 0, false);
        onExpandedChange?.(false);
      }
      if (typed) updateAttachments((current) => current.filter((entry) => !included.has(entry.key)));
      const accepted = await onSend(input);
      if (!isCurrent() || !typed) return accepted !== false;
      if (accepted === false && restoreDraftOnFailure) {
        if (cleared && !valueRef.current) setDraft(originalDraft, originalDraft.length, false);
        updateAttachments((current) => [...outgoing.filter((entry) => included.has(entry.key) && !current.some((item) => item.key === entry.key)), ...current]);
        return false;
      }
      for (const key of included) completedUploads.current.delete(key);
      setCommandTab("all");
      closeCommands();
      return accepted !== false;
    } catch (error) {
      if (pictureCurrent && isCurrent()) throw error;
      if (isCurrent()) setNotice(error instanceof Error ? error.message : "发送失败");
      return false;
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

  function toggleAttachments() {
    closeCommands();
    setModelPanel(null);
    setAttachmentTray(!attachmentTray);
    Keyboard.dismiss();
  }

  function continueCameraQuestion(input: CameraFollowUpInput) {
    if (currentExtras.current.scopeKey !== scopeKey || !input.pages.length || !input.prompt.trim()) return false;
    const context = cameraFollowUpContext(input);
    const current = valueRef.current;
    const next = current.trim() ? `${current}\n\n${context}` : context;
    const figures = input.relatedAttachments ?? [];
    addAttachments([...input.pages.map(({ attachment }) => attachment), ...figures], {
      uploaded: input.pages.map(({ uploaded }) => uploaded),
    }, new Set(figures));
    setVoiceMode(false);
    setDraft(next, next.length, false);
    setCameraMode(undefined);
    return true;
  }

  function switchVoiceMode() {
    if (voiceMode) { focusInput(); return; }
    focusPending.current = false;
    setVoiceMode(true);
    setEditing(false);
    setAttachmentTray(false);
    Keyboard.dismiss();
  }

  function isVoiceBusy() {
    const attempt = voiceAttempt.current;
    return attempt ? !attempt.releasedDraft : voiceActive;
  }

  const selectKeys = new Set(selectionChips.map((command) => command.key));
  for (const entry of attachments) if (entry.saved) selectKeys.add(`file:${entry.saved.fileID}`);
  if (activeID) selectKeys.add(`model:${activeID}`);
  const blockingTranscription = voice.status === "transcribing" && !speech.finishingDictation;
  const voiceDisabled = !voiceEnabled || disabled || submitting || busy || blockingTranscription;
  const showVoiceSurface = !expanded && !dictating && (speech.mode === "hold" || voiceMode || (!value && !voiceDisabled));
  const showVoiceLabel = showVoiceSurface && (speech.mode === "hold" || voiceMode || !editing);
  const voiceTint = voiceHoldTint(dictating ? "send" : speech.action, palette);
  const releaseLabel = speech.action === "cancel" ? "松手取消" : speech.action === "edit" ? "松手编辑文字" : "松手发送";
  const voicePrompt = voice.atLimit ? `已到录音时限，${releaseLabel}` : voice.inputEnded ? `录音已结束，${releaseLabel}` : releaseLabel;
  const voiceLabel = speech.mode === "hold" && voice.status === "recording" ? voicePrompt
    : speech.mode === "hold" && voice.status === "transcribing" ? "正在转写"
    : voiceHeld ? "正在启动录音" : voiceMode ? "按住说话" : voiceDisabled ? "发消息" : placeholder;
  const showVoiceHold = voice.status === "recording" && voiceHeld;
  const showHoldPreview = speech.mode === "hold" && (showVoiceHold || voice.status === "transcribing");
  const ExpandIcon = expanded ? Minimize2 : Maximize2;
  // In a multi-line draft the expand control sits on the first text line and the send button keeps
  // equal right and bottom insets, so both stay anchored to the text instead of floating in the column.
  const multilineDraft = draftTools && !expanded && contentHeight > minimumHeight;
  const expandButton = showExpand && <Pressable accessibilityRole="button" accessibilityLabel={expanded ? "收起输入框" : "展开输入框"}
    accessibilityState={{ expanded }} hitSlop={expanded ? undefined : { top: 10, bottom: 10 }} onPress={() => { closeCommands(); setModelPanel(null); setAttachmentTray(false); onExpandedChange?.(!expanded); }}
    style={({ pressed }) => [styles.expandButton, expanded && styles.collapseButton, pressed && styles.pressed]}>
    <ExpandIcon size={expanded ? 20 : 17} strokeWidth={1.9} color={palette.quiet} />
  </Pressable>;
  let inputAction: ReactNode;
  if (busy && onStop) {
    inputAction = <ComposerIcon label="停止生成" onPress={onStop} primary={palette} tight={multilineDraft}><Square size={14} fill={palette.inverse} color={palette.inverse} /></ComposerIcon>;
  } else if (submitting || blockingTranscription) {
    inputAction = <View accessibilityLabel={submitting ? "正在发送" : "正在转写"} style={styles.icon}><ActivityIndicator color={palette.active} /></View>;
  } else if (draftTools || (canSend && !voiceMode)) {
    inputAction = <ComposerIcon label="发送" disabled={!canSend || disabled || busy || voiceActive} onPress={() => void send()} primary={palette} pill tight={multilineDraft}>
      <ArrowUp size={20} strokeWidth={2.25} color={palette.inverse} />
    </ComposerIcon>;
  } else {
    inputAction = <ComposerIcon label={voiceMode ? "切换到键盘" : "切换到按住说话"} disabled={!voiceEnabled || disabled || voiceActive} onPress={switchVoiceMode}>
      <InputGlyph kind={voiceMode ? "keyboard" : "voice"} color={palette.ink} />
    </ComposerIcon>;
  }

  return (
    <View style={[styles.wrap, expanded && styles.expandedWrap, expanded && { backgroundColor: palette.surface }]}>
      {commandKind ? <CommandMenu origin={origin} palette={palette} kind={commandKind} temporary={temporary} knowledgeEnabled={knowledgeEnabled}
        results={results} tab={activeCommandTab} selected={selectKeys} onTab={(tab) => { setCommandTab(tab); setCommandPage(1); }}
        onSelect={chooseCommand} onClose={closeCommands} onMore={() => setCommandPage((page) => page + 1)} /> : null}
      {!notice && voice.error ? <Text accessibilityRole="alert" style={[styles.notice, { color: palette.danger }]}>{voice.error}</Text> : null}
      <View style={expanded && styles.expandedBody}>
      <ModelControls model={model} models={models} recent={preferences.recent} pins={preferences.pins} selections={selections}
        showDraftTools={draftTools} onPhotoQuestion={() => openCamera("problem")} onOpenAttachments={toggleAttachments}
        draftToolsDisabled={disabled || submitting || voiceActive} attachmentTrayExpanded={attachmentTray}
        dictation={voiceEnabled && (value.length > 0 || dictating) ? {
          active: dictating, listening: voice.status === "recording", meter: voice.meter,
          finishing: speech.finishingDictation && voice.status === "transcribing",
          disabled: !dictating && (voiceActive || voiceDisabled),
          onPrepare: voice.prepare,
          onPress: () => { if (dictating) speech.stopDictation(); else speech.begin("dictate"); },
        } : undefined}
        tools={activeTools} options={options} panel={modelPanel} palette={palette} origin={origin} session={session} billingEnabled={billingEnabled}
        onPanel={(panel) => { if (panel && panel.kind !== "advanced" && panel.kind !== "control") Keyboard.dismiss(); setModelPanel(panel); closeCommands(); setAttachmentTray(false); }}
        onSelect={chooseModel} onControl={chooseControl} onTool={(tool: ComposerTool) => chooseOptions(toggleTool(options, tool, activeTools))}
        onPin={choosePin}
        onOptions={chooseOptions} />
      <View style={[styles.card, showVoiceHold && styles.cardBehindVoice, expanded && styles.expandedCard, { borderColor: voiceActive ? voiceTint : palette.edge, backgroundColor: palette.surface, shadowColor: palette.ink }]}>
        {expanded && <View style={styles.expandedHeader}>{expandButton}</View>}
        {attachments.length || selectionChips.length ? (
          <ScrollView horizontal style={styles.chipScroll} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={styles.chips}>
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
        <View style={[styles.inputRow, draftTools && styles.draftRow, multilineDraft && styles.multilineRow, expanded && styles.expandedRow]}>
          {!draftTools && <ComposerIcon label="相机" disabled={disabled || submitting || voiceActive} onPress={() => openCamera("camera")}>
            <InputGlyph kind="camera" color={palette.ink} />
          </ComposerIcon>}
          <ComposerKeyboardScope key={scopeKey} style={styles.draftField} expanded={expanded} submitWithEnter={submitWithEnter}
            onKeyboardSubmit={({ nativeEvent }) => submitFromKeyboard(nativeEvent.text)}>
            {!voiceMode ? (
              <SpeechDraftInput field={input} editable={!disabled} multiline value={value}
                recording={dictating ? speech.attempt : null} tint={voiceTint}
                placeholder={expanded ? "发消息" : undefined} placeholderTextColor={palette.muted}
                disableFullscreenUI
                onContentSizeChange={(event) => setContentHeight(event.nativeEvent.contentSize.height)}
                takeOver={speech.takeOverDictation}
                accessibilityLabel="发消息" accessibilityElementsHidden={showVoiceLabel}
                importantForAccessibility={showVoiceLabel ? "no" : "auto"} autoCapitalize="none" underlineColorAndroid="transparent"
                submitBehavior={submitWithEnter ? "submit" : "newline"} returnKeyType={submitWithEnter ? "send" : "default"}
                onSubmitEditing={submitWithEnter && !hasNativeComposerKeyboard ? () => submitFromKeyboard() : undefined}
                selection={forcedSelection} onChangeText={onDraftChange}
                onPressIn={releaseDraftSelection}
                onKeyPress={(event) => { if (event.nativeEvent.key === "Escape") closeCommands(); }}
                onFocus={() => { setEditing(true); setModelPanel(null); setAttachmentTray(false); }}
                onBlur={() => { setEditing(false); setBrowseKind(undefined); }}
                onSelectionChange={(event) => {
                  const next = event.nativeEvent.selection;
                  const selected = forcedSelectionRef.current;
                  if (selected && (next.start !== selected.start || next.end !== selected.end)) return;
                  selectionRef.current = next;
                  setSelection(next);
                }}
                style={[styles.textInput, { color: palette.ink }, expanded ? styles.expandedInput : { minHeight: minimumHeight, maxHeight: maximum }]} />
            ) : null}
            <VoiceSurface label={voiceLabel} held={voiceHeld} handlesTouch={showVoiceSurface} accessible={showVoiceLabel}
              showLabel={showVoiceLabel || (!expanded && !dictating && !value)}
              centerInset={voiceMode ? inputIconWidth + inputRowGap : undefined} disabled={voiceDisabled}
              color={voiceActive ? voice.status === "recording" ? "transparent" : voiceTint : voiceMode ? palette.ink : palette.muted}
              onTap={voiceMode ? undefined : focusInput} onPrepare={voice.prepare} onStart={() => speech.begin("hold")} onEnd={speech.finish} onActionChange={speech.setAction} />
          </ComposerKeyboardScope>
          {!expanded && (draftTools ? <View style={styles.draftActions}>
            <View style={styles.actionColumn}>
              {expandButton}
              {inputAction}
            </View>
          </View> : inputAction)}
          {!draftTools && <ComposerAttachmentButton expanded={attachmentTray} disabled={disabled || submitting || voiceActive}
            color={palette.ink} onPress={toggleAttachments} />}
        </View>
        {expanded && <View style={styles.expandedFooter}>{inputAction}</View>}
      </View>
      </View>
      {attachmentTray ? (
        <View style={[styles.tray, { borderColor: palette.line }]}>
          <TrayItem icon={<InputGlyph kind="camera" size={19} color={palette.ink} />} label="相机" palette={palette} onPress={() => openCamera("camera")} />
          <TrayItem icon={<Images size={18} strokeWidth={1.7} color={palette.ink} />} label="相册" palette={palette} onPress={() => void selectAttachments(pickImageAttachments)} />
          <TrayItem icon={<Paperclip size={18} strokeWidth={1.7} color={palette.ink} />} label="文件" palette={palette} onPress={() => void selectAttachments(pickFileAttachments)} />
        </View>
      ) : null}
      {notice ? <Text accessibilityRole="alert" style={[styles.notice, { color: palette.danger }]}>{notice}</Text> : null}
      {showHoldPreview && speech.attempt ? <HoldFeedback segment={speech.attempt.id} tint={voiceTint} label={voicePrompt} palette={palette}
        action={speech.action} holding={showVoiceHold} live={!voice.inputEnded} meter={voice.meter}
        transcript={speech.attempt.lastSnapshot} /> : null}
      {cameraMode ? <CameraComposer visible mode={cameraMode} onClose={() => setCameraMode(undefined)} options={cameraOptions} onSubmit={(files, mode, details) => {
        if (currentExtras.current.scopeKey !== scopeKey) return;
        setCameraMode(undefined);
        addAttachments(files, details);
        const prompt = details?.prompt?.trim() || (mode === "problem" ? defaultPrompt : "");
        if (!files.length || !prompt) return;
        const current = valueRef.current;
        const next = current.includes(prompt) ? current : current.trim() ? `${current}\n\n${prompt}` : prompt;
        setVoiceMode(false);
        setDraft(next, next.length, false);
        if (mode === "problem") void send(next, currentExtras.current.attachments);
      }} /> : null}
    </View>
  );
}

function HoldFeedback({ segment, transcript, ...overlay }: Parameters<typeof VoiceHoldOverlay>[0] & { segment: number }) {
  const keyboardInsetActive = useContext(WindowKeyboardInsetActive);
  const preview = useVoicePreview({ segmentKey: segment, active: true, snapshot: transcript ?? "", immediate: !overlay.holding });
  if (keyboardInsetActive) return null;
  return <VoiceHoldOverlay {...overlay} transcript={preview} />;
}

function ComposerIcon({ label, onPress, children, disabled, pill, primary, tight }: {
  label: string; onPress: () => void; children: ReactNode; disabled?: boolean; pill?: boolean; primary?: Palette; tight?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} hitSlop={tight ? 4 : undefined}
      onPress={onPress} style={({ pressed }) => [styles.icon, pill && styles.sendTarget, tight && styles.tightTarget, disabled && styles.disabled, pressed && styles.pressed]}>
      {primary ? <View style={[styles.primaryIcon, pill && styles.sendPill, { backgroundColor: primary.ink }]}>{children}</View> : children}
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

const styles = StyleSheet.create({
  wrap: { width: "100%", maxWidth: 720, alignSelf: "center", paddingHorizontal: 12, paddingBottom: 7, zIndex: 4 },
  expandedWrap: { flex: 1, maxWidth: "100%", paddingHorizontal: 12, borderTopLeftRadius: 18, borderTopRightRadius: 18, overflow: "hidden" },
  expandedBody: { flex: 1, minHeight: 0, flexDirection: "column-reverse" },
  card: { borderWidth: 1, borderRadius: 15, shadowOpacity: 0.08, shadowRadius: 4, shadowOffset: { width: 0, height: 2 }, elevation: 2 },
  cardBehindVoice: { elevation: 0, shadowOpacity: 0 },
  expandedCard: { flex: 1, minHeight: 0, borderWidth: 0, shadowOpacity: 0, elevation: 0 },
  inputRow: { flexDirection: "row", alignItems: "center", minHeight: 47, gap: inputRowGap, paddingHorizontal: 3 },
  draftRow: { paddingLeft: 11, paddingRight: 5 },
  multilineRow: { paddingVertical: 4 },
  expandedRow: { flex: 1, minHeight: 0, paddingLeft: 10, paddingRight: 10 },
  expandedHeader: { minHeight: 52, paddingTop: 5, justifyContent: "flex-end", alignItems: "flex-end" },
  expandedFooter: { alignItems: "flex-end" },
  collapseButton: { height: 44 },
  draftActions: { width: 46, flexShrink: 0, alignSelf: "stretch" },
  actionColumn: { ...StyleSheet.absoluteFill, alignItems: "flex-end", justifyContent: "flex-end" },
  expandButton: { width: 44, height: 22, flexShrink: 1, marginBottom: "auto", alignItems: "center", justifyContent: "center" },
  icon: { width: inputIconWidth, height: inputTapHeight, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  primaryIcon: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  sendTarget: { width: 46, flexShrink: 1 },
  tightTarget: { height: 36 },
  sendPill: { width: 40, height: 28 },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.62 },
  draftField: { alignSelf: "stretch", flex: 1, flexBasis: 0, minWidth: 0, justifyContent: "center" },
  textInput: { paddingHorizontal: 2, paddingVertical: 0, fontSize: 15, lineHeight: 22, includeFontPadding: false, textAlignVertical: "center" },
  expandedInput: { flex: 1, textAlignVertical: "top", paddingTop: 4 },
  chipScroll: { flexGrow: 0 },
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
