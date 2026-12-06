"use client";

import { ArrowUp, AudioLines, Box, CircleAlert, CornerDownRight, Eye, EyeOff, HatGlasses, LoaderCircle, PencilLine, Square, Trash2, X } from "lucide-react";
import { MediaWaveform } from "@/components/ui/media-waveform";
import { AnimatePresence, motion } from "motion/react";
import { useLocale, useTranslations } from "next-intl";
import * as React from "react";
import { toast } from "sonner";
import type { InputLimitReason } from "@/shared/lib/input-limit";

import { Crop } from "@/components/animate-ui/icons/crop";
import { Link as LinkIcon } from "@/components/animate-ui/icons/link";
import { Pause } from "@/components/animate-ui/icons/pause";
import { Send } from "@/components/animate-ui/icons/send";
import { X as XIcon } from "@/components/animate-ui/icons/x";
import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from "@/components/ui/attachment";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { PlusIcon } from "@/components/ui/plus";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChatKnowledgeBases } from "@/features/chat/components/sections/chat-knowledge-bases";
import { ChatComposerAttachment } from "@/features/chat/components/sections/chat-composer-attachment";
import { ChatMCP } from "@/features/chat/components/sections/chat-mcp";
import { ChatUIComponents } from "@/features/chat/components/sections/chat-ui-components";
import { usesChat01Protocol } from "@/entities/model";
import { ChatModelConfig } from "@/features/chat/components/sections/chat-model-config";
import { imageOptionControls, imageOptionDefaults, isImageOptionVisible } from "@/features/chat/model/image-option-controls";
import { ChatModelPicker } from "@/features/chat/components/sections/chat-model-picker";
import { ChatModelControls } from "@/features/chat/components/sections/chat-model-controls";
import { useChatModelControlPlacements } from "@/features/chat/hooks/use-chat-model-control-placements";
import type { ChatModelControlSelections } from "@/features/chat/model/chat-model-controls";
import {
  applyOptionControlValue,
  inferOptionControls,
  modelControlsFromOptionControls,
  optionControlSelections,
} from "@/features/chat/model/chat-option-controls";
import {
  hasProviderTool,
  type NativeToolVisualOption,
  nativeToolVisualOptionsFromConfigs,
  setProviderToolEnabled,
} from "@/features/chat/model/chat-native-tools";
import { useOptionalAuthSession } from "@/shared/auth/auth-session-context";
import { ChatMentionMenuPortal } from "@/features/chat/components/shared/chat-mention-menu";
import { useChatMentionMenu } from "@/features/chat/hooks/use-chat-mention-menu";
import { MAX_SELECTED_KNOWLEDGE_BASES } from "@/features/chat/hooks/use-chat-knowledge-base-catalog";
import {
  type SpeechInputErrorCode,
  useChatSpeechInput,
} from "@/features/chat/hooks/use-chat-speech-input";
import { speechInputKeyAction } from "@/features/chat/lib/speech-keyboard";
import { useChatPreviewSync } from "@/features/chat/hooks/use-chat-preview-sync";
import { localAttachmentContentLoader, useChatFilePreview } from "@/features/chat/context/chat-file-preview-context";
import { isMediaSubmitTask, resolveChatSubmitDecision } from "@/features/chat/model/chat-task";
import type {
  ChatModelOption,
  PendingAttachment,
  UploadingAttachment,
} from "@/features/chat/types/chat-runtime";
import {
  formatClipboardMarkdownPaste,
  resolveClipboardMarkdownPaste,
} from "@/features/chat/utils/markdown-paste";
import type { SendShortcut } from "@/features/settings";
import { cn } from "@/lib/utils";
import type { ConversationOptions } from "@/shared/api/conversation-types";
import type { FileObjectDTO } from "@/shared/api/file-types";
import type { MCPToolDTO } from "@/shared/api/mcp-types";
import type { SkillSummaryDTO } from "@/shared/api/skills-types";
import type { UIComponentDTO } from "@/shared/api/ui-components-types";
import { StreamdownRender } from "@/shared/components/markdown/streamdown-render";
import { useDialogSnapshot } from "@/shared/hooks/use-dialog-snapshot";
import { useFeaturePolicy } from "@/shared/hooks/use-feature-policy";
import { useScrollFadeFallbackRef } from "@/shared/hooks/use-scroll-fade-fallback-ref";
import type { BillingDisplayCurrency } from "@/entities/billing";
import {
  LazyFilePreviewDialog,
  formatBytes,
} from "@/entities/file";
import { isModelOptionPathFiltered, type ModelControlValue, type ModelOptionPolicy } from "@/entities/model";
import { isSendShortcutEvent } from "@/shared/lib/platform-shortcuts";

const TEMPORARY_NOTICE_TRANSITION = {
  duration: 0.22,
  ease: [0.16, 1, 0.3, 1] as const,
};
const TEMPORARY_MENTION_KINDS = ["model", "knowledge", "tool", "skill", "prompt"] as const;
const CAMERA_MENTION_KINDS = ["file", "knowledge", "tool", "skill", "prompt"] as const;

function revealSpeechCaret(textarea: HTMLTextAreaElement, index: number) {
  if (index === textarea.value.length) { textarea.scrollTop = textarea.scrollHeight; return; }
  if (textarea.scrollHeight <= textarea.clientHeight) return;
  // Native setSelectionRange does not scroll a controlled textarea's middle insertion into view.
  const styles = window.getComputedStyle(textarea);
  const mirror = document.createElement("div");
  for (const key of ["font", "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "padding", "tabSize", "wordBreak", "overflowWrap", "textTransform", "textIndent", "direction"] as const) mirror.style[key] = styles[key];
  Object.assign(mirror.style, { position: "fixed", left: "-10000px", top: "0", visibility: "hidden", pointerEvents: "none", boxSizing: "border-box", width: `${textarea.clientWidth}px`, whiteSpace: "pre-wrap" });
  mirror.textContent = textarea.value.slice(0, index);
  const marker = document.createElement("span"); marker.textContent = textarea.value.slice(index) || "\u200b"; mirror.append(marker);
  document.body.append(mirror);
  try {
    const top = marker.getBoundingClientRect().top - mirror.getBoundingClientRect().top;
    const height = Number.parseFloat(styles.lineHeight) || 24;
    const padding = Number.parseFloat(styles.paddingBottom) || 0;
    if (top < textarea.scrollTop) textarea.scrollTop = top;
    else if (top + height > textarea.scrollTop + textarea.clientHeight - padding) textarea.scrollTop = top + height - textarea.clientHeight + padding;
  } finally { mirror.remove(); }
}

type QueuedComposerMessage = {
  id: string;
  content: string;
  attachmentCount: number;
};

type ChatInputProps = {
  draft: string;
  loading: boolean;
  sending: boolean;
  uploading: boolean;
  isConversationMode: boolean;
  fileMode?: "auto" | "full_context" | "rag";
  ragAvailable: boolean | null;
  ragAvailabilityReason: string;
  sendShortcut?: SendShortcut;
  inputHeight?: "compact" | "standard" | "loose";
  attachments: PendingAttachment[];
  nativeBadgeFileIDs?: ReadonlySet<string>;
  inputIssues?: readonly InputLimitReason[];
  processingAttachments?: boolean;
  uploadingAttachments: UploadingAttachment[];
  modelOptions: ChatModelOption[];
  billingDisplayCurrency: BillingDisplayCurrency;
  billingDisplayUsdToCnyRate: number | null;
  billingEnabled: boolean;
  selectedPlatformModelName: string;
  availableTools: MCPToolDTO[];
  selectedToolIDs: number[];
  selectedSkills: SkillSummaryDTO[];
  selectedKnowledgeBaseIDs: string[];
  defaultToolIDs: number[];
  uiComponents: UIComponentDTO[];
  uiComponentsLoading: boolean;
  selectedUIComponentIDs: number[];
  defaultUIComponentIDs: number[];
  queuedMessages: QueuedComposerMessage[];
  htmlVisualPromptEnabled: boolean;
  maxSelectedTools: number;
  maxSelectedSkills: number;
  toolsLoading: boolean;
  options: ConversationOptions;
  defaultOptions: ConversationOptions;
  modelOptionPolicy: ModelOptionPolicy | null;
  modelLoading: boolean;
  modelDisabled?: boolean;
  modelSelector?: React.ReactNode;
  submissionBlocked?: boolean;
  submissionNotice?: React.ReactNode;
  dropActive?: boolean;
  temporaryMode?: boolean;
  autoFocusKey: string;
  onDraftChange: (value: string) => void;
  onDraftPersist?: (value: string) => void;
  onModelChange: (platformModelName: string) => void;
  onModelCatalogRefresh?: () => void | Promise<void>;
  onSelectedToolsChange: (toolIDs: number[]) => void;
  onSelectedSkillsChange: (skills: SkillSummaryDTO[]) => void;
  onSelectedKnowledgeBasesChange: (ids: string[]) => void;
  onSelectedUIComponentsChange: (ids: number[]) => void;
  onDefaultToolsChange: (toolIDs: number[]) => void | Promise<void>;
  onHTMLVisualPromptChange: (enabled: boolean) => void;
  onOptionsChange: React.Dispatch<React.SetStateAction<ConversationOptions>>;
  // Model control selections of the selected model (remembered per model by the caller).
  controlSelections: ChatModelControlSelections;
  onControlChange: (controlID: string, value: ModelControlValue | null) => void;
  onOptionsReset: (defaults?: ConversationOptions) => void;
  onOptionsDefaultRestore: () => Promise<ConversationOptions | null>;
  onAttachExistingFile: (file: FileObjectDTO) => void | Promise<void>;
  onUploadFiles: (files: File[]) => Promise<PendingAttachment[]>;
  onCaptureScreenshot: () => void | Promise<void>;
  onRemoveAttachment: (fileID: string) => void;
  onSendMessage: (draftOverride?: string) => void | Promise<void>;
  onStopMessage: () => void;
  onDeleteQueuedMessage: (id: string) => void;
  onEditQueuedMessage: (id: string, content: string) => void;
  onGuideQueuedMessage: (id: string) => void;
};

// Plain-text pastes at least this long (UTF-16 code units) become a .txt attachment instead of draft text.
const PASTED_TEXT_TO_FILE_THRESHOLD = 2000;

function clipboardFilesFromPaste(event: React.ClipboardEvent<HTMLTextAreaElement>): File[] {
  const itemFiles = Array.from(event.clipboardData.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  const sourceFiles = itemFiles.length > 0 ? itemFiles : Array.from(event.clipboardData.files ?? []);
  const pastedAt = Date.now();

  return sourceFiles.map((file, index) => {
    if (file.name.trim()) {
      return file;
    }
    const extension = file.type.startsWith("image/") ? ".png" : "";
    const prefix = file.type.startsWith("image/") ? "pasted-image" : "pasted-file";
    return new File([file], `${prefix}-${pastedAt}-${index + 1}${extension}`, {
      type: file.type,
      lastModified: file.lastModified,
    });
  });
}

function ChatInputComponent({
  draft,
  loading,
  sending,
  uploading,
  isConversationMode,
  fileMode,
  ragAvailable,
  ragAvailabilityReason,
  sendShortcut = "enter",
  inputHeight = "standard",
  attachments,
  nativeBadgeFileIDs,
  inputIssues,
  processingAttachments,
  uploadingAttachments,
  modelOptions,
  billingDisplayCurrency,
  billingDisplayUsdToCnyRate,
  billingEnabled,
  selectedPlatformModelName,
  availableTools,
  selectedToolIDs,
  selectedSkills,
  selectedKnowledgeBaseIDs,
  defaultToolIDs,
  uiComponents,
  uiComponentsLoading,
  selectedUIComponentIDs,
  defaultUIComponentIDs,
  queuedMessages,
  htmlVisualPromptEnabled,
  maxSelectedTools,
  maxSelectedSkills,
  toolsLoading,
  options,
  defaultOptions,
  modelOptionPolicy,
  modelLoading,
  modelDisabled = false,
  modelSelector,
  submissionBlocked = false,
  submissionNotice,
  dropActive = false,
  temporaryMode = false,
  autoFocusKey,
  onDraftChange,
  onDraftPersist,
  onModelChange,
  onModelCatalogRefresh,
  onSelectedToolsChange,
  onSelectedSkillsChange,
  onSelectedKnowledgeBasesChange,
  onSelectedUIComponentsChange,
  onDefaultToolsChange,
  onHTMLVisualPromptChange,
  onOptionsChange,
  controlSelections,
  onControlChange,
  onOptionsReset,
  onOptionsDefaultRestore,
  onAttachExistingFile,
  onUploadFiles,
  onCaptureScreenshot,
  onRemoveAttachment,
  onSendMessage,
  onStopMessage,
  onDeleteQueuedMessage,
  onEditQueuedMessage,
  onGuideQueuedMessage,
}: ChatInputProps) {
  const tChat = useTranslations("chat");
  const tComposer = useTranslations("chat.composer");
  const { knowledgeBaseEnabled } = useFeaturePolicy();
  const locale = useLocale();
  const [isVoiceHovered, setIsVoiceHovered] = React.useState(false);
  const [toolsMenuHovered, setToolsMenuHovered] = React.useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = React.useState(false);
  const [editingQueuedMessageID, setEditingQueuedMessageID] = React.useState<string | null>(null);
  const [editingQueuedMessageContent, setEditingQueuedMessageContent] = React.useState("");
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const voiceSelectionMoved = React.useRef(false);
  const pendingVoiceFocus = React.useRef<{ scopeKey: string; draft: string; selectionEnd: number; restoreFocus?: boolean } | null>(null);
  const handleSpeechInputError = React.useCallback((error: SpeechInputErrorCode) => {
    toast.error(tComposer("voiceErrorTitle"), {
      id: "chat-speech-input-error",
      description: tComposer(`voiceErrors.${error}`),
    });
  }, [tComposer]);
  const speechInput = useChatSpeechInput({
    draft,
    scopeKey: autoFocusKey,
    language: locale,
    onDraftChange: (next, selectionEnd) => {
      const textarea = textareaRef.current;
      if (textarea && selectionEnd !== undefined) {
        pendingVoiceFocus.current = { scopeKey: autoFocusKey, draft: next, selectionEnd: selectionEnd ?? next.length };
      }
      onDraftChange(next);
    },
    onDraftPersist,
    onResultCommitted: (result) => {
      if (!voiceSelectionMoved.current) pendingVoiceFocus.current = { ...result, restoreFocus: true };
    },
    onError: handleSpeechInputError,
    placeholder: tComposer("inputPlaceholder"),
  });
  const sendMessageRef = React.useRef(onSendMessage);
  sendMessageRef.current = onSendMessage;
  const sendComposer = () => speechInput.finishAndSend((finalDraft) => sendMessageRef.current(finalDraft));
  const startSpeech = () => {
    voiceSelectionMoved.current = false;
    pendingVoiceFocus.current = null;
    setIsVoiceHovered(false);
    const textarea = textareaRef.current;
    const insertionIndex = textarea?.selectionEnd ?? draft.length;
    textarea?.focus({ preventScroll: true });
    textarea?.setSelectionRange(insertionIndex, insertionIndex);
    void speechInput.start(insertionIndex);
  };
  const interruptSpeechForEditing = (value?: string) => {
    if (!speechInput.active) return;
    voiceSelectionMoved.current = true;
    pendingVoiceFocus.current = null;
    speechInput.interruptForEditing(value);
  };
  const cancelSpeech = () => {
    pendingVoiceFocus.current = null;
    setIsVoiceHovered(false);
    const preserved = speechInput.cancel();
    pendingVoiceFocus.current = { scopeKey: autoFocusKey, draft: preserved, selectionEnd: preserved.length, restoreFocus: true };
  };
  const [hoveredTool, setHoveredTool] = React.useState<"upload" | "screenshot" | null>(null);
  const [ragWarnDismissed, setRagWarnDismissed] = React.useState(false);
  const [previewAttachment, setPreviewAttachment] = React.useState<PendingAttachment | null>(null);
  const [markdownPreview, setMarkdownPreview] = React.useState(false);
  const stablePreviewAttachment = useDialogSnapshot(previewAttachment);
  const previewLocalFile = stablePreviewAttachment?.localFile
    ?? (stablePreviewAttachment?.previewURL?.startsWith("blob:") ? stablePreviewAttachment.previewURL : undefined);
  const openFilePreview = useChatFilePreview();
  const previewLoader = React.useMemo(() => previewLocalFile ? localAttachmentContentLoader(previewLocalFile) : undefined, [previewLocalFile]);
  const openAttachmentPreview = React.useCallback((attachment: PendingAttachment) => {
    const localSource = attachment.localFile ?? (attachment.previewURL?.startsWith("blob:") ? attachment.previewURL : undefined);
    if (openFilePreview) {
      openFilePreview({
        file: attachment,
        loadContent: localSource ? localAttachmentContentLoader(localSource) : undefined,
      });
    } else {
      setPreviewAttachment(attachment);
    }
  }, [openFilePreview]);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const inputGroupRef = React.useRef<HTMLDivElement | null>(null);
  const inputGroupMeasureRef = React.useRef<HTMLDivElement | null>(null);
  const lastAutoFocusKeyRef = React.useRef("");
  const markdownPreviewRef = React.useRef<HTMLDivElement | null>(null);
  const attachmentScrollFadeRef = useScrollFadeFallbackRef<HTMLDivElement>();
  const composingRef = React.useRef(false);
  const compositionEndedAtRef = React.useRef(-Infinity);
  const voiceEnterHeldRef = React.useRef(false);
  // Original text of attachments created from a long paste, keyed by fileID, so it can be put back in the draft.
  const [pastedTexts, setPastedTexts] = React.useState<ReadonlyMap<string, string>>(() => new Map());
  const [inputGroupHeight, setInputGroupHeight] = React.useState<number | null>(null);
  const hasDraftText = draft.trim().length > 0;
  const inputIssueHintID = React.useId();
  const primaryInputIssue = inputIssues?.[0];
  const attachmentIssues = React.useMemo(() => {
    const result = new Map<string, InputLimitReason>();
    for (const issue of inputIssues ?? []) {
      if (issue.fileID && issue.scope !== "history" && !result.has(issue.fileID)) result.set(issue.fileID, issue);
    }
    return result;
  }, [inputIssues]);
  const hasSubmitContent = hasDraftText || attachments.length > 0;
  const waitingForAttachments = Boolean(processingAttachments && !primaryInputIssue);
  const canSend = hasSubmitContent && !loading && !uploading && !waitingForAttachments && !submissionBlocked;
  const submitActionLabel = hasSubmitContent
    ? sending
      ? tComposer("queueMessage")
      : tChat("send")
    : sending
      ? tComposer("pauseGeneration")
      : speechInput.supported
        ? speechInput.active
          ? tComposer("cancelVoiceInput")
          : tComposer("voiceInput")
        : tComposer("voiceUnsupported");
  const showMarkdownPreview = markdownPreview && hasDraftText;
  const inputHeightClassName =
    inputHeight === "compact" ? "max-h-32" : inputHeight === "loose" ? "max-h-64" : "max-h-44";
  const { onPreviewScroll, onSourceScroll } = useChatPreviewSync({
    enabled: showMarkdownPreview,
    previewRef: markdownPreviewRef,
    source: draft,
    textareaRef,
  });

  React.useLayoutEffect(() => {
    const request = pendingVoiceFocus.current;
    if (!request) return;
    if (request.scopeKey !== autoFocusKey) {
      pendingVoiceFocus.current = null;
      return;
    }
    const textarea = textareaRef.current;
    if (!textarea || textarea.value !== request.draft) return;
    pendingVoiceFocus.current = null;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== textarea &&
      (focused.matches("input,textarea,select") || focused.isContentEditable)) return;
    if (!request.restoreFocus && focused !== textarea) return;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(request.selectionEnd, request.selectionEnd);
    revealSpeechCaret(textarea, request.selectionEnd);
  });

  // Only relevant in RAG mode: all document attachments opted out of RAG.
  const docAttachments = attachments.filter((a) => a.fileCategory !== "image");
  const allRagOptOut =
    fileMode === "rag" &&
    docAttachments.length > 0 &&
    docAttachments.every((a) => a.ragOptOut === true);
  const showRagWarn = allRagOptOut && !ragWarnDismissed;

  const closePreviewDialog = React.useCallback((open: boolean) => {
    if (!open) {
      setPreviewAttachment(null);
    }
  }, []);

  React.useEffect(() => {
    if (!hasDraftText) {
      setMarkdownPreview(false);
    }
  }, [hasDraftText]);

  React.useEffect(() => {
    if (loading || lastAutoFocusKeyRef.current === autoFocusKey) {
      return;
    }
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    lastAutoFocusKeyRef.current = autoFocusKey;
    if (window.matchMedia("(pointer: coarse)").matches) {
      return;
    }
    textarea.focus({ preventScroll: true });
    const caretPosition = textarea.value.length;
    textarea.setSelectionRange(caretPosition, caretPosition);
    const frameID = window.requestAnimationFrame(() => {
      if (document.activeElement === textarea) {
        const nextCaretPosition = textarea.value.length;
        textarea.setSelectionRange(nextCaretPosition, nextCaretPosition);
      }
    });
    return () => window.cancelAnimationFrame(frameID);
  }, [autoFocusKey, loading]);

  React.useLayoutEffect(() => {
    const node = inputGroupMeasureRef.current;
    if (!node || typeof ResizeObserver === "undefined") {
      setInputGroupHeight(null);
      return;
    }

    let frameID = 0;
    const measure = () => {
      const inputGroupNode = inputGroupRef.current;
      const inputGroupStyle = inputGroupNode ? window.getComputedStyle(inputGroupNode) : null;
      const borderHeight =
        (Number.parseFloat(inputGroupStyle?.borderTopWidth ?? "") || 0) +
        (Number.parseFloat(inputGroupStyle?.borderBottomWidth ?? "") || 0);
      const contentHeight = node.scrollHeight || node.offsetHeight || node.getBoundingClientRect().height;
      const nextHeight = Math.ceil(contentHeight + borderHeight);
      if (nextHeight <= 0) {
        return;
      }
      setInputGroupHeight((previousHeight) => (previousHeight === nextHeight ? previousHeight : nextHeight));
    };

    measure();
    const scheduleMeasure = () => {
      window.cancelAnimationFrame(frameID);
      frameID = window.requestAnimationFrame(measure);
    };
    const resizeObserver = new ResizeObserver(scheduleMeasure);
    resizeObserver.observe(node);
    window.addEventListener("resize", scheduleMeasure);

    return () => {
      window.cancelAnimationFrame(frameID);
      window.removeEventListener("resize", scheduleMeasure);
      resizeObserver.disconnect();
    };
  }, []);

  const selectedModel = React.useMemo(
    () => modelOptions.find((item) => item.platformModelName === selectedPlatformModelName) ?? null,
    [modelOptions, selectedPlatformModelName],
  );
  const selectedProtocols = React.useMemo(() => selectedModel?.protocols ?? [], [selectedModel]);
  const selectedModelName = selectedModel?.platformModelName || selectedPlatformModelName;
  const submitDecision = resolveChatSubmitDecision(selectedModel, attachments, options);
  const submitTask = submitDecision.task;
  const isMediaMode = isMediaSubmitTask(submitTask);
  // The mode a media model works in is named by the input placeholder and the parameters popover.
  // What blocks sending is said in the same place until there are attachments to point at; after
  // that it moves to a notice above them.
  const blockedDescription = submitDecision.blockedReason
    ? tComposer(`mediaMode.blockedDescriptions.${submitDecision.blockedReason}`)
    : "";
  const blockedNotice = submitDecision.attachmentCount > 0 ? blockedDescription : "";
  const mediaPlaceholder = (blockedNotice ? "" : blockedDescription)
    || (isMediaMode ? tComposer(`mediaMode.placeholders.${submitTask}`) : "");
  const taskOptionConfig = submitTask === "video_extension" ? selectedModel?.videoExtension : null;
  const modelConfigOptions = React.useMemo(() => {
    if (!taskOptionConfig) {
      return options;
    }
    const duration = Number(options.duration);
    return {
      ...options,
      duration: Number.isInteger(duration) && duration >= 2 && duration <= 10 ? duration : 6,
    };
  }, [options, taskOptionConfig]);
  const modelOptionPolicyDisabled = modelOptionPolicy?.mode?.trim() === "disabled";
  // Chat parameters: users pick values on the administrator's model controls; only administrators
  // get the advanced JSON dialog. Media task parameters are plain request options, open to everyone.
  const authSession = useOptionalAuthSession();
  const viewerIsAdmin = authSession?.user?.role === "admin" || authSession?.user?.role === "superadmin";
  const showAdvancedOptions = isMediaMode ? !modelOptionPolicyDisabled : viewerIsAdmin;
  // Parameter dialog (raw JSON), opened from the bottom of the controls popover.
  const [advancedOptionsOpen, setAdvancedOptionsOpen] = React.useState(false);
  // Media tasks have no server-side controls; their option controls are shown as composer controls
  // and write straight into the request options.
  const taskOptionControls = React.useMemo(
    () => taskOptionConfig?.optionControls ?? imageOptionControls(selectedModel?.optionControls ?? [], selectedProtocols, selectedModelName),
    [selectedModel?.optionControls, selectedModelName, selectedProtocols, taskOptionConfig?.optionControls],
  );
  const taskDefaultOptions = React.useMemo(
    () => taskOptionConfig?.defaultOptions ?? imageOptionDefaults(defaultOptions, taskOptionControls),
    [defaultOptions, taskOptionConfig?.defaultOptions, taskOptionControls],
  );
  const mediaControls = React.useMemo(() => {
    if (!isMediaMode || modelOptionPolicyDisabled) return [];
    // Parameters set without an option control (plain defaultOptions) are adjustable too, as they
    // are in the parameter dialog. A task with its own parameter set takes nothing from the rest.
    const inferred = inferOptionControls(
      taskOptionConfig ? [taskDefaultOptions] : [taskDefaultOptions, modelConfigOptions],
      taskOptionControls,
    ).filter((control) =>
      !modelOptionPolicy || selectedProtocols.length === 0 || selectedProtocols.some((protocol) =>
        !isModelOptionPathFiltered({ policy: modelOptionPolicy, protocol, path: control.path })));
    return modelControlsFromOptionControls([...taskOptionControls, ...inferred], taskDefaultOptions)
      .filter((control) => isImageOptionVisible(control.id, modelConfigOptions, selectedProtocols, taskDefaultOptions));
  }, [isMediaMode, modelConfigOptions, modelOptionPolicy, modelOptionPolicyDisabled, selectedProtocols, taskDefaultOptions, taskOptionConfig, taskOptionControls]);
  const mediaControlSelections = React.useMemo(
    () => optionControlSelections(mediaControls, modelConfigOptions),
    [mediaControls, modelConfigOptions],
  );
  const handleMediaControlChange = React.useCallback((controlID: string, value: ModelControlValue | null) => {
    const control = mediaControls.find((item) => item.id === controlID);
    if (control) {
      onOptionsChange((current) => applyOptionControlValue(current, taskDefaultOptions, control, value));
    }
  }, [mediaControls, onOptionsChange, taskDefaultOptions]);
  const mediaParametersLabel = isMediaMode ? tComposer(`mediaMode.parameters.${submitTask}`) : "";
  const { placements: controlPlacements, setPlacements: setControlPlacements } = useChatModelControlPlacements();
  const localToolsDisabled = usesChat01Protocol(selectedProtocols);
  const nativeToolOptions = React.useMemo(
    () => (localToolsDisabled || isMediaMode || !selectedModel
      ? []
      : nativeToolVisualOptionsFromConfigs(
        selectedModel.nativeTools,
        selectedModel.nativeToolKeys,
        modelOptionPolicy?.nativeTools ?? [],
        selectedProtocols,
      )),
    [isMediaMode, localToolsDisabled, modelOptionPolicy?.nativeTools, selectedModel, selectedProtocols],
  );
  const isNativeToolEnabled = React.useCallback(
    (tool: NativeToolVisualOption) => hasProviderTool(options, tool.variants),
    [options],
  );
  const handleNativeToolChange = React.useCallback((tool: NativeToolVisualOption, enabled: boolean) => {
    onOptionsChange((current) => setProviderToolEnabled(current, tool.variants, enabled));
  }, [onOptionsChange]);
  const showMCPToolsButton = availableTools.length > 0 && !isMediaMode && !localToolsDisabled;
  const showHTMLVisualPromptButton = !isMediaMode && !localToolsDisabled;
  const hasComposerAttachments = attachments.length > 0 || uploadingAttachments.length > 0;
  const showSelectedSkills = selectedSkills.length > 0 && !isMediaMode;
  const {
    activeRowKey: mentionActiveRowKey,
    activeTab: mentionActiveTab,
    handleBlur: handleMentionBlur,
    handleChange: handleMentionChange,
    handleFocus: handleMentionFocus,
    handleKeyDown: handleMentionKeyDown,
    handleListScroll: handleMentionListScroll,
    handleSelectionChange: handleMentionSelectionChange,
    menuID: mentionMenuID,
    menuLayout: mentionMenuLayout,
    menuRef: mentionMenuRef,
    menuReady: mentionMenuReady,
    open: showMentionMenu,
    rows: mentionRows,
    select: selectMentionItem,
    selectTab: selectMentionTab,
    showTabBar: showMentionTabBar,
    tabs: mentionTabs,
  } = useChatMentionMenu({
    attachments,
    availableTools,
    // Same gate as the composer's knowledge-base button, plus any RAG outage: the button explains an
    // outage, while @ simply does not offer knowledge bases that cannot be searched.
    knowledgeBasesDisabled: isMediaMode || !knowledgeBaseEnabled || ragAvailable === false,
    maxSelectedKnowledgeBases: MAX_SELECTED_KNOWLEDGE_BASES,
    selectedKnowledgeBaseIDs,
    onSelectedKnowledgeBasesChange,
    onKnowledgeBaseLimitReached: () => {
      toast.error(tComposer("knowledgeBaseLimit", { limit: MAX_SELECTED_KNOWLEDGE_BASES }));
    },
    defaultFileLabel: tComposer("mention.fileFallback"),
    disabled: loading || uploading || modelLoading || modelDisabled,
    draft,
    maxSelectedTools,
    maxSelectedSkills,
    modelOptions,
    selectedSkills,
    selectedPlatformModelName,
    selectedToolIDs,
    anchorRef: inputGroupRef,
    textareaRef,
    toolsDisabled: isMediaMode,
    enabledKinds: modelSelector ? CAMERA_MENTION_KINDS : temporaryMode ? TEMPORARY_MENTION_KINDS : undefined,
    onDraftChange: (value) => { interruptSpeechForEditing(value); onDraftChange(value); },
    onFileSelect: onAttachExistingFile,
    onModelCatalogRefresh,
    onModelChange,
    onSelectedSkillsChange,
    placementAnchor: "container",
    placementPreference: isConversationMode ? "top" : "bottom",
    onSelectedToolsChange,
    onSkillLimitReached: () => {
      toast.error(tComposer("skillLimitTitle"), {
        description: tComposer("skillLimitDescription", { limit: maxSelectedSkills }),
      });
    },
    onToolLimitReached: () => {
      toast.error(tComposer("mcpToolLimitTitle"), {
        description: tComposer("mcpToolLimitDescription", { limit: maxSelectedTools }),
      });
    },
  });
  // Forget pasted texts whose attachment left the composer (removed, sent, or another conversation).
  React.useEffect(() => {
    setPastedTexts((current) => {
      if (current.size === 0) {
        return current;
      }
      const attachedIDs = new Set(attachments.map((item) => item.fileID));
      const next = new Map([...current].filter(([fileID]) => attachedIDs.has(fileID)));
      return next.size === current.size ? current : next;
    });
  }, [attachments]);

  const insertDraftText = React.useCallback(
    (text: string) => {
      const textarea = textareaRef.current;
      const currentValue = textarea?.value ?? "";
      const start = textarea?.selectionStart ?? currentValue.length;
      const end = textarea?.selectionEnd ?? currentValue.length;
      handleMentionChange(`${currentValue.slice(0, start)}${text}${currentValue.slice(end)}`);
      const caretIndex = start + text.length;
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(caretIndex, caretIndex);
      });
    },
    [handleMentionChange],
  );

  const attachPastedText = React.useCallback(
    async (text: string) => {
      const pastedAt = Date.now();
      const file = new File([text], `pasted-text-${pastedAt}.txt`, { type: "text/plain", lastModified: pastedAt });
      const [attached] = await onUploadFiles([file]);
      if (!attached) {
        // Rejected or failed upload: fall back to a regular paste so the text is never lost.
        insertDraftText(text);
        return;
      }
      setPastedTexts((current) => new Map(current).set(attached.fileID, text));
    },
    [insertDraftText, onUploadFiles],
  );

  const restorePastedText = React.useCallback(
    (fileID: string) => {
      const text = pastedTexts.get(fileID);
      if (text === undefined) {
        return;
      }
      insertDraftText(text);
      onRemoveAttachment(fileID);
    },
    [insertDraftText, onRemoveAttachment, pastedTexts],
  );

  const onSelectUploadTool = React.useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const onSelectScreenshotTool = React.useCallback(() => {
    void onCaptureScreenshot();
  }, [onCaptureScreenshot]);

  const finishQueuedMessageEdit = React.useCallback(() => {
    const id = editingQueuedMessageID;
    if (!id) {
      return;
    }
    const message = queuedMessages.find((item) => item.id === id);
    const content = editingQueuedMessageContent.trim();
    if (content.length === 0 && message?.attachmentCount === 0) {
      onDeleteQueuedMessage(id);
    } else {
      onEditQueuedMessage(id, content);
    }
    setEditingQueuedMessageID(null);
    setEditingQueuedMessageContent("");
  }, [editingQueuedMessageContent, editingQueuedMessageID, onDeleteQueuedMessage, onEditQueuedMessage, queuedMessages]);

  return (
    <div className="relative w-full text-left">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="sr-only "
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length > 0) {
            void onUploadFiles(files);
          }
          event.currentTarget.value = "";
        }}
      />

      {queuedMessages.length > 0 ? (
        <div className="relative z-0 mx-4 mb-[-10px] overflow-hidden rounded-t-2xl rounded-b-xl border border-border/30 bg-sidebar-accent/55 px-4 pb-4 pt-2 shadow-none">
          <div className="max-h-24 space-y-0.5 overflow-y-auto pr-1">
            {queuedMessages.map((message) => {
              const editing = editingQueuedMessageID === message.id;
              const label =
                message.content ||
                (message.attachmentCount > 0
                  ? tComposer("queuedAttachmentOnly", { count: message.attachmentCount })
                  : tComposer("queuedEmptyMessage"));
              return (
                <div
                  key={message.id}
                  className="group flex min-h-6 items-center gap-2 rounded-md px-0.5 text-[13px] text-muted-foreground"
                >
                  <CornerDownRight className="size-3 shrink-0 text-muted-foreground/55" strokeWidth={1.8} />
                  {editing ? (
                    <input
                      autoFocus
                      value={editingQueuedMessageContent}
                      className="min-w-0 flex-1 bg-transparent text-[13px] font-medium text-foreground outline-none placeholder:text-muted-foreground"
                      placeholder={tComposer("queuedEditPlaceholder")}
                      onBlur={finishQueuedMessageEdit}
                      onChange={(event) => setEditingQueuedMessageContent(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          setEditingQueuedMessageID(null);
                          setEditingQueuedMessageContent("");
                          return;
                        }
                        if (event.key === "Enter") {
                          event.preventDefault();
                          finishQueuedMessageEdit();
                        }
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center text-left font-medium text-muted-foreground transition-colors hover:text-foreground"
                      aria-label={tComposer("editQueuedMessage")}
                      onClick={() => {
                        setEditingQueuedMessageID(message.id);
                        setEditingQueuedMessageContent(message.content);
                      }}
                    >
                      <span className="min-w-0 truncate">{label}</span>
                      {message.content && message.attachmentCount > 0 ? (
                        <span className="ml-2 shrink-0 text-[11px] font-normal text-muted-foreground/60">
                          {tComposer("queuedAttachmentCount", { count: message.attachmentCount })}
                        </span>
                      ) : null}
                    </button>
                  )}
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background/70 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/35"
                          aria-label={tComposer("guideQueuedMessageTitle")}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => {
                            onGuideQueuedMessage(message.id);
                            if (sending) {
                              onStopMessage();
                            }
                          }}
                        >
                          <CornerDownRight className="size-3.5" strokeWidth={1.7} />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="text-xs">
                        {tComposer("guideQueuedMessageTitle")}
                      </TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background/70 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/35"
                          aria-label={tComposer("editQueuedMessage")}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => {
                            setEditingQueuedMessageID(message.id);
                            setEditingQueuedMessageContent(message.content);
                          }}
                        >
                          <PencilLine className="size-3.5" strokeWidth={1.7} />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="text-xs">
                        {tComposer("editQueuedMessage")}
                      </TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background/70 hover:text-destructive focus-visible:ring-[3px] focus-visible:ring-ring/35"
                          aria-label={tComposer("deleteQueuedMessage")}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => onDeleteQueuedMessage(message.id)}
                        >
                          <Trash2 className="size-3.5" strokeWidth={1.7} />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="text-xs">
                        {tComposer("deleteQueuedMessage")}
                      </TooltipContent>
                    </Tooltip>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <AnimatePresence initial={false}>
        {showMarkdownPreview && inputGroupHeight !== null ? (
          <motion.div
            ref={markdownPreviewRef}
            key="markdown-preview"
            role="region"
            aria-label={tComposer("markdownPreview")}
            className="absolute inset-x-0 z-[60] max-h-[40dvh] min-h-16 overflow-y-auto rounded-xl border-[0.5px] border-border/70 bg-pure/85 px-5 py-4 text-[15px] text-foreground shadow-xs backdrop-blur-xl"
            style={{ bottom: inputGroupHeight + 8 }}
            initial={{ opacity: 0, scale: 0.99, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.99, y: 4 }}
            transition={{ duration: 0.12, ease: "easeOut" }}
            onScroll={onPreviewScroll}
          >
            <StreamdownRender content={draft} variant="user" sourcePositions />
          </motion.div>
        ) : null}
      </AnimatePresence>

      <InputGroup
        ref={inputGroupRef}
        className={cn(
          "relative z-10 flex-col items-stretch overflow-hidden rounded-3xl border-[0.5px] border-border/70 bg-pure shadow-xs transition-[height,border-color,background-color,box-shadow] duration-150 ease-out motion-reduce:transition-none has-[[data-slot=input-group-control]:focus-visible]:border-border has-[[data-slot=input-group-control]:focus-visible]:ring-0",
          inputGroupHeight === null && "h-auto",
          temporaryMode && "border-foreground/15 bg-muted/45 shadow-none",
          dropActive && "border-dashed border-foreground/30 bg-muted/20 shadow-none",
        )}
        style={inputGroupHeight === null ? undefined : { height: inputGroupHeight }}
      >
        <div ref={inputGroupMeasureRef} className="flex w-full flex-col">
          {showSelectedSkills ? (
            <div className="flex w-full max-h-14 flex-wrap items-center justify-start gap-x-3 gap-y-1 overflow-y-auto px-5 pt-3">
              {selectedSkills.map((skill) => (
                <button
                  key={skill.id}
                  type="button"
                  className="group inline-flex h-6 max-w-48 items-center gap-1.5 text-sm font-medium text-primary transition-colors hover:text-primary/85 disabled:opacity-60"
                  disabled={loading || uploading}
                  onClick={() => onSelectedSkillsChange(selectedSkills.filter((item) => item.id !== skill.id))}
                  aria-label={skill.title}
                >
                  <Box className="size-4 shrink-0" strokeWidth={1.7} />
                  <span className="min-w-0 truncate">{skill.trigger || skill.title}</span>
                  <XIcon
                    size={12}
                    strokeWidth={1.7}
                    className="shrink-0 opacity-45 transition-opacity group-hover:opacity-80"
                  />
                </button>
              ))}
            </div>
          ) : null}

          {blockedNotice && !primaryInputIssue ? (
            <div className="flex w-full items-center gap-1.5 px-5 pt-3 text-[11px] leading-4 text-destructive">
              <CircleAlert className="size-3.5 shrink-0" strokeWidth={1.7} />
              <span className="min-w-0">{blockedNotice}</span>
            </div>
          ) : null}

          {hasComposerAttachments ? (
            <div className="w-full space-y-1 px-2.5 pt-1">
              {showRagWarn ? (
                <div className="flex items-center gap-2 rounded-lg border border-amber-200/70 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-700 dark:border-amber-700/40 dark:bg-amber-950/30 dark:text-amber-400">
                  <span className="shrink-0">⚠</span>
                  <span className="flex-1">{tComposer("ragAllDisabled")}</span>
                  <button
                    type="button"
                    className="shrink-0 text-amber-500 hover:text-amber-700 dark:text-amber-500 dark:hover:text-amber-300"
                    onClick={() => setRagWarnDismissed(true)}
                    aria-label={tComposer("closeHint")}
                  >
                    ✕
                  </button>
                </div>
              ) : null}
              <AttachmentGroup
                ref={attachmentScrollFadeRef}
                className="w-full flex-row items-center gap-2 overflow-x-auto scroll-fade-12 scroll-fade-x px-1.5 pb-1 pt-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {attachments.map((item) => (
                  <ChatComposerAttachment
                    key={item.fileID}
                    file={item}
                    nativeReady={Boolean((!temporaryMode && nativeBadgeFileIDs?.has(item.fileID))
                      || (temporaryMode && localToolsDisabled && selectedModel?.inputModalities.includes("attachment")))}
                    issue={attachmentIssues.get(item.fileID)}
                    onPreview={openAttachmentPreview}
                    onRemove={onRemoveAttachment}
                    onRestoreText={pastedTexts.has(item.fileID) ? restorePastedText : undefined}
                  />
                ))}
                {uploadingAttachments.map((item) => (
                  <Attachment
                    key={item.tempID}
                    state="uploading"
                    size="sm"
                    className="h-12 w-[168px] flex-nowrap border-0 bg-muted/35 px-2.5 dark:bg-white/[0.06] sm:w-[228px]"
                    aria-label={tComposer("uploadingAttachment", { name: item.fileName })}
                  >
                    <AttachmentMedia className="size-8 bg-transparent text-muted-foreground">
                      <LoaderCircle className="size-5 animate-spin" strokeWidth={1.8} />
                    </AttachmentMedia>
                    <AttachmentContent className="flex min-w-0 flex-1 flex-col justify-center px-0 py-0">
                      <AttachmentTitle className="text-[12px] leading-4 text-foreground/90" title={item.fileName}>
                        {item.fileName}
                      </AttachmentTitle>
                      <AttachmentDescription className="mt-1 text-[11px] leading-none">
                        {tComposer("uploading")} · {formatBytes(item.sizeBytes)}
                      </AttachmentDescription>
                    </AttachmentContent>
                  </Attachment>
                ))}
              </AttachmentGroup>
              {stablePreviewAttachment ? (
                <LazyFilePreviewDialog
                  file={stablePreviewAttachment}
                  open={previewAttachment !== null}
                  onOpenChange={closePreviewDialog}
                  loadContent={previewLoader}
                />
              ) : null}
            </div>
          ) : null}

          <ChatMentionMenuPortal
            activeRowKey={mentionActiveRowKey}
            activeTab={mentionActiveTab}
            menuID={mentionMenuID}
            menuLayout={mentionMenuLayout}
            menuRef={mentionMenuRef}
            menuReady={mentionMenuReady}
            open={showMentionMenu}
            rows={mentionRows}
            showTabBar={showMentionTabBar}
            tabs={mentionTabs}
            t={tComposer}
            onListScroll={handleMentionListScroll}
            onSelect={selectMentionItem}
            onSelectTab={selectMentionTab}
          />

          {waitingForAttachments ? (
            <div id={inputIssueHintID} role="status" className="flex items-center gap-1.5 px-3 pt-2 text-xs text-muted-foreground">
              <LoaderCircle aria-hidden="true" className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
              <span>{tChat("submit.processingAttachments")}</span>
            </div>
          ) : null}
          {submissionNotice}
          <InputGroupTextarea
            aria-describedby={waitingForAttachments ? inputIssueHintID : undefined}
            ref={textareaRef}
            value={draft}
            disabled={loading}
            placeholder={speechInput.active ? "" : dropActive ? tChat("attachments.dropTitle") : mediaPlaceholder || speechInput.placeholder}
            rows={1}
            aria-controls={showMentionMenu ? mentionMenuID : undefined}
            aria-expanded={showMentionMenu ? true : undefined}
            style={{ fontFamily: "var(--font-chat)", fontWeight: "var(--font-chat-weight)" }}
            className={cn(
              "rounded-3xl min-h-12 overflow-y-auto px-5 text-[15px] leading-6 placeholder:text-muted-foreground placeholder:font-[inherit] placeholder:leading-[inherit]",
              showSelectedSkills || hasComposerAttachments ? "pt-2" : "pt-4",
              inputHeightClassName,
              speechInput.active ? "placeholder:font-normal placeholder:text-muted-foreground" : "",
            )}
            onFocus={handleMentionFocus}
            onBlur={() => { voiceEnterHeldRef.current = false; handleMentionBlur(); }}
            onChange={(event) => { pendingVoiceFocus.current = null; handleMentionChange(event.target.value); }}
            onPointerDown={() => interruptSpeechForEditing()}
            onClick={handleMentionSelectionChange}
            onKeyUp={(event) => { if (event.key === "Enter") voiceEnterHeldRef.current = false; handleMentionSelectionChange(); }}
            onSelect={handleMentionSelectionChange}
            onScroll={onSourceScroll}
            onPaste={(event) => {
              interruptSpeechForEditing();
              const files = clipboardFilesFromPaste(event);
              const markdownPaste = resolveClipboardMarkdownPaste(event.clipboardData);
              if (markdownPaste) {
                event.preventDefault();
                const textarea = event.currentTarget;
                const formatted = formatClipboardMarkdownPaste(
                  textarea.value,
                  textarea.selectionStart,
                  textarea.selectionEnd,
                  markdownPaste,
                );
                handleMentionChange(formatted.value);
                window.requestAnimationFrame(() => {
                  textareaRef.current?.setSelectionRange(formatted.caretIndex, formatted.caretIndex);
                });
              }

              // Media tasks only accept image attachments, and a busy uploader would drop the file:
              // in both cases keep the native paste.
              if (files.length === 0 && !markdownPaste && !isMediaMode && !uploading) {
                const plainText = event.clipboardData.getData("text/plain");
                if (plainText.length >= PASTED_TEXT_TO_FILE_THRESHOLD) {
                  event.preventDefault();
                  void attachPastedText(plainText);
                  return;
                }
              }

              if (files.length > 0) {
                if (!event.clipboardData.getData("text/plain")) {
                  event.preventDefault();
                }
                void onUploadFiles(files);
              }
            }}
            onCompositionStart={() => {
              composingRef.current = true;
              interruptSpeechForEditing();
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              compositionEndedAtRef.current = performance.now();
            }}
            onKeyDown={(event) => {
              const speechAction = speechInputKeyAction(event, composingRef.current);
              if (speechAction === "preserve") return;
              // Some IMEs dispatch the confirming Enter immediately after compositionend.
              if (event.key === "Enter" && performance.now() - compositionEndedAtRef.current < 100) { event.preventDefault(); return; }
              if (event.key === "Enter" && voiceEnterHeldRef.current) {
                if (event.repeat) { event.preventDefault(); return; }
                // A fresh press also recovers when keyup happened outside this window.
                voiceEnterHeldRef.current = false;
              }
              if (speechInput.active) {
                if (speechAction === "stop") {
                  event.preventDefault();
                  voiceEnterHeldRef.current = true;
                  void speechInput.stop();
                  return;
                }
                if (speechAction === "interrupt") interruptSpeechForEditing();
              }
              const shouldSend = isSendShortcutEvent(sendShortcut, event);

              if (handleMentionKeyDown(event)) {
                return;
              }

              if (shouldSend) {
                event.preventDefault();
                if (canSend) {
                  void sendComposer();
                }
              }
            }}
          />

          {speechInput.active ? (
            <div data-speech-controls className="flex w-full items-center gap-2 px-3 pb-2 pt-1" role="group" aria-label={tComposer("voiceInput")} aria-busy={speechInput.status !== "listening"}>
              <InputGroupButton type="button" variant="outline" size="icon-sm" className="relative size-8 shrink-0 rounded-full border-border/50 bg-transparent text-foreground shadow-none before:absolute before:-inset-1 before:content-[''] hover:bg-accent/50" onClick={cancelSpeech} aria-label={tComposer("cancelVoiceInput")}>
                <X aria-hidden className="size-4.5" strokeWidth={1.8} />
              </InputGroupButton>
              <div className="relative flex h-8 min-w-0 flex-1 items-center">
                <MediaWaveform active={speechInput.status === "listening"} className={cn("h-6", speechInput.status !== "listening" && "invisible")} />
                {speechInput.status !== "listening" ? (
                  <span className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground" role="status">
                    <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin" />
                    <span className="sr-only">{speechInput.status === "transcribing" ? tComposer("voiceTranscribing") : tComposer("voiceStartingPlaceholder")}</span>
                  </span>
                ) : speechInput.remainingMS <= 10000 ? (
                  <span className="absolute inset-x-0 -top-2 text-center text-[11px] tabular-nums text-muted-foreground" role="status" aria-live="polite">
                    <span aria-hidden>{Math.ceil(speechInput.remainingMS / 1000)}s</span><span className="sr-only">{tComposer("voiceRemaining", { seconds: Math.ceil(speechInput.remainingMS / 1000) })}</span>
                  </span>
                ) : <span className="sr-only" role="status">{tComposer("voiceRecording")}</span>}
              </div>
              <InputGroupButton type="button" variant="outline" size="icon-sm" className="relative size-8 shrink-0 rounded-full border-border/50 bg-transparent text-foreground shadow-none before:absolute before:-inset-1 before:content-[''] hover:bg-accent/50" disabled={speechInput.status !== "listening"} onClick={() => void speechInput.stop()} aria-label={tComposer("voiceStop")}>
                <Square aria-hidden className="size-2.5" fill="currentColor" strokeWidth={0} />
              </InputGroupButton>
              <InputGroupButton type="button" variant="default" size="icon-sm" className="relative size-8 shrink-0 rounded-full bg-foreground text-background shadow-none before:absolute before:-inset-1 before:content-[''] hover:bg-foreground/90" disabled={speechInput.status === "starting" || loading || uploading || waitingForAttachments || submissionBlocked} onClick={() => void sendComposer()} aria-label={tComposer("voiceSend")}>
                <ArrowUp aria-hidden className="size-4.5" strokeWidth={2} />
              </InputGroupButton>
            </div>
          ) : null}

          {!speechInput.active ? <InputGroupAddon align="block-end" className="items-center justify-between pt-2">
            <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
              <DropdownMenu
                  modal={false}
                  open={toolsMenuOpen}
                  onOpenChange={(open) => {
                    setToolsMenuOpen(open);
                    if (!open) {
                      setToolsMenuHovered(false);
                    }
                  }}
                >
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownMenuTrigger asChild>
                        <InputGroupButton
                          id="chat-tools-menu-trigger"
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="size-7 rounded-md text-muted-foreground hover:text-foreground sm:size-8"
                          disabled={loading || uploading}
                          aria-label={tComposer("openTools")}
                          onMouseEnter={() => setToolsMenuHovered(true)}
                          onMouseLeave={() => setToolsMenuHovered(false)}
                        >
                          <PlusIcon
                            size={20}
                            strokeWidth={1.4}
                            animate={toolsMenuHovered || toolsMenuOpen ? "default" : undefined}
                          />
                        </InputGroupButton>
                      </DropdownMenuTrigger>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="text-xs">
                      {tComposer("openTools")}
                    </TooltipContent>
                  </Tooltip>
                  <DropdownMenuContent side="bottom" align="start" sideOffset={8} className="w-36">
                    <DropdownMenuItem
                      onMouseEnter={() => setHoveredTool("upload")}
                      onMouseLeave={() => setHoveredTool((prev) => (prev === "upload" ? null : prev))}
                      onSelect={(event) => {
                        event.preventDefault();
                        onSelectUploadTool();
                      }}
                    >
                      <LinkIcon size={12} strokeWidth={1.5} animate={hoveredTool === "upload" ? "default" : undefined} />
                      {tComposer("uploadFile")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onMouseEnter={() => setHoveredTool("screenshot")}
                      onMouseLeave={() => setHoveredTool((prev) => (prev === "screenshot" ? null : prev))}
                      onSelect={(event) => {
                        event.preventDefault();
                        onSelectScreenshotTool();
                      }}
                    >
                      <Crop size={12} strokeWidth={1.5} animate={hoveredTool === "screenshot" ? "default" : undefined} />
                      {tComposer("screenshot")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
              </DropdownMenu>


              {showMCPToolsButton ? (
                <ChatMCP
                  availableTools={availableTools}
                  selectedToolIDs={selectedToolIDs}
                  defaultToolIDs={defaultToolIDs}
                  maxSelectedTools={maxSelectedTools}
                  placementPreference={isConversationMode ? "top" : "bottom"}
                  disabled={loading || uploading || toolsLoading}
                  onSelectedToolsChange={onSelectedToolsChange}
                  onDefaultToolsChange={onDefaultToolsChange}
                />
              ) : null}

              {!isMediaMode ? (
                <ChatKnowledgeBases
                  selectedIDs={selectedKnowledgeBaseIDs}
                  placementPreference={isConversationMode ? "top" : "bottom"}
                  disabled={loading || uploading}
                  available={ragAvailable}
                  unavailableReason={ragAvailabilityReason}
                  onChange={onSelectedKnowledgeBasesChange}
                />
              ) : null}

              {!isMediaMode && !localToolsDisabled ? (
                <ChatUIComponents
                  components={uiComponents}
                  selectedIDs={selectedUIComponentIDs}
                  defaultIDs={defaultUIComponentIDs}
                  loading={uiComponentsLoading}
                  placementPreference={isConversationMode ? "top" : "bottom"}
                  disabled={loading || uploading}
                  onChange={onSelectedUIComponentsChange}
                  htmlVisual={showHTMLVisualPromptButton ? { enabled: htmlVisualPromptEnabled, onChange: onHTMLVisualPromptChange } : undefined}
                />
              ) : null}

              {hasDraftText ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <InputGroupButton
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className={cn(
                        "size-7 rounded-md text-muted-foreground hover:text-foreground sm:size-8",
                        showMarkdownPreview && "bg-primary/10 text-primary hover:bg-primary/10 hover:text-primary",
                      )}
                      disabled={speechInput.active}
                      aria-label={showMarkdownPreview ? tComposer("hideMarkdownPreview") : tComposer("previewMarkdown")}
                      aria-pressed={showMarkdownPreview}
                      onClick={() => setMarkdownPreview((visible) => !visible)}
                    >
                      {showMarkdownPreview ? (
                        <EyeOff className="size-4" strokeWidth={1.6} />
                      ) : (
                        <Eye className="size-4" strokeWidth={1.6} />
                      )}
                    </InputGroupButton>
                  </TooltipTrigger>
                  <TooltipContent side="top" className="text-xs">
                    {showMarkdownPreview ? tComposer("hideMarkdownPreview") : tComposer("previewMarkdown")}
                  </TooltipContent>
                </Tooltip>
              ) : null}
            </div>

            <div className="flex min-w-0 flex-1 items-center justify-end gap-1 overflow-hidden sm:gap-1.5">
              {selectedModel && !modelSelector ? (
                <ChatModelControls
                  controls={isMediaMode ? mediaControls : selectedModel.controls}
                  selections={isMediaMode ? mediaControlSelections : controlSelections}
                  nativeTools={nativeToolOptions}
                  isNativeToolEnabled={isNativeToolEnabled}
                  placements={controlPlacements}
                  disabled={loading || uploading || modelLoading}
                  placementPreference={isConversationMode ? "top" : "bottom"}
                  onControlChange={isMediaMode ? handleMediaControlChange : onControlChange}
                  onNativeToolChange={handleNativeToolChange}
                  onPlacementsChange={(next) => void setControlPlacements(next)}
                  advancedOptions={showAdvancedOptions ? { label: tComposer("advancedOptions"), onOpen: () => setAdvancedOptionsOpen(true) } : undefined}
                  labels={isMediaMode ? { title: mediaParametersLabel, more: mediaParametersLabel } : undefined}
                />
              ) : null}
              {showAdvancedOptions && !modelSelector ? (
                <ChatModelConfig
                  open={advancedOptionsOpen}
                  onOpenChange={setAdvancedOptionsOpen}
                  options={modelConfigOptions}
                  defaultOptions={taskDefaultOptions}
                  optionControls={taskOptionControls}
                  lockedOptionPaths={taskOptionConfig ? [] : selectedModel?.lockedOptionPaths ?? []}
                  nativeToolKeys={selectedModel?.nativeToolKeys ?? []}
                  nativeTools={selectedModel?.nativeTools ?? []}
                  modelOptionPolicy={modelOptionPolicy}
                  selectedProtocols={selectedProtocols}
                  selectedModelName={selectedModelName}
                  onOptionsChange={onOptionsChange}
                  onOptionsReset={onOptionsReset}
                  onDefaultOptionsRestore={onOptionsDefaultRestore}
                />
              ) : null}
              {modelSelector ?? <ChatModelPicker
                modelOptions={modelOptions}
                billingDisplayCurrency={billingDisplayCurrency}
                billingDisplayUsdToCnyRate={billingDisplayUsdToCnyRate}
                billingEnabled={billingEnabled}
                selectedPlatformModelName={selectedPlatformModelName}
                loading={modelLoading}
                disabled={modelDisabled}
                onModelCatalogRefresh={onModelCatalogRefresh}
                onModelChange={onModelChange}
                placementPreference={isConversationMode ? "top" : "bottom"}
              />}

              {hasSubmitContent && !speechInput.active ? (
                <Tooltip><TooltipTrigger asChild>
                  <InputGroupButton type="button" variant="ghost" size="icon-sm" className="size-7 shrink-0 rounded-md text-muted-foreground hover:text-foreground sm:size-8" disabled={loading || uploading || !speechInput.supported} onClick={startSpeech} aria-label={tComposer("voiceInput")}>
                    <AudioLines size={20} strokeWidth={1.4} />
                  </InputGroupButton>
                </TooltipTrigger><TooltipContent>{tComposer("voiceInput")}</TooltipContent></Tooltip>
              ) : null}

              {!speechInput.active ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <InputGroupButton
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="size-7 rounded-md text-muted-foreground hover:text-foreground sm:size-8"
                    disabled={loading || uploading || (hasSubmitContent && (waitingForAttachments || submissionBlocked)) || (!sending && !hasSubmitContent && !speechInput.supported)}
                    onClick={hasSubmitContent ? sendComposer : sending ? onStopMessage : startSpeech}
                    onMouseEnter={() => setIsVoiceHovered(true)}
                    onMouseLeave={() => setIsVoiceHovered(false)}
                    aria-label={submitActionLabel}
                    aria-describedby={hasSubmitContent && (primaryInputIssue || waitingForAttachments) ? inputIssueHintID : undefined}
                  >
                    {hasSubmitContent ? (
                      <Send
                        size={20}
                        strokeWidth={1.4}
                        animate={isVoiceHovered ? "default" : undefined}
                      />
                    ) : sending ? (
                      <Pause
                        size={20}
                        strokeWidth={1.4}
                        animate="default-loop"
                      />
                    ) : (
                      <AudioLines
                        size={20}
                        strokeWidth={1.4}
                      />
                    )}
                  </InputGroupButton>
                </TooltipTrigger>
                <TooltipContent side="top" align="end" className="text-xs">
                  {submitActionLabel}
                </TooltipContent>
              </Tooltip>
              ) : null}
            </div>
          </InputGroupAddon> : null}
        </div>
      </InputGroup>

      <AnimatePresence initial={false}>
        {temporaryMode ? (
          <motion.div
            key="temporary-chat-notice"
            role="status"
            className="mx-auto flex w-fit max-w-[calc(100%-1rem)] items-center gap-2 overflow-hidden px-2 text-xs leading-5 text-muted-foreground"
            initial={{ height: 0, marginTop: 0, opacity: 0 }}
            animate={{ height: "auto", marginTop: 8, opacity: 1 }}
            exit={{ height: 0, marginTop: 0, opacity: 0 }}
            transition={TEMPORARY_NOTICE_TRANSITION}
          >
            <HatGlasses aria-hidden className="size-4 shrink-0" strokeWidth={1.7} />
            <span>{tChat("temporary.notice")}</span>
          </motion.div>
        ) : null}
      </AnimatePresence>

    </div>
  );
}

export const ChatInput = React.memo(ChatInputComponent);
ChatInput.displayName = "ChatInput";
