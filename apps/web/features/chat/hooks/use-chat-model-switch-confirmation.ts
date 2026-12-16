"use client";

import * as React from "react";
import type { PendingAttachment } from "@/features/chat/types/chat-runtime";

type ModelSwitchSubmission = {
  historyModel?: string | (() => string | undefined | Promise<string | undefined>);
  model: string;
  continuing?: boolean;
  draft?: { text: string; attachments: PendingAttachment[] };
  isCurrent?: () => boolean;
};

export type ConfirmChatModelSwitch = (submission: ModelSwitchSubmission) => boolean | Promise<boolean>;

type PendingModelSwitch = Omit<ModelSwitchSubmission, "historyModel"> & { historyModel: string; finish: (approved: boolean) => void };

export function useChatModelSwitchConfirmation(scope: string, model: string, hasManualModelSelection: () => boolean) {
  const [request, setRequest] = React.useState<PendingModelSwitch | null>(null);
  const pending = React.useRef<PendingModelSwitch | null>(null);
  const lookup = React.useRef<symbol | null>(null);
  const approvedHistoryModels = React.useRef(new Set<string>());
  const context = React.useMemo(() => ({ scope, model }), [scope, model]);
  const activeContext = React.useRef<typeof context | null>(context);
  const finish = React.useCallback((approved: boolean) => {
    const current = pending.current;
    if (!current) return null;
    pending.current = null;
    if (current.isCurrent?.() === false) approved = false;
    if (approved && current.historyModel) approvedHistoryModels.current.add(current.historyModel);
    setRequest(null);
    current.finish(approved);
    return current;
  }, []);

  React.useLayoutEffect(() => {
    activeContext.current = context;
    approvedHistoryModels.current.clear();
    setRequest(null);
    return () => {
      activeContext.current = null;
      lookup.current = null;
      pending.current?.finish(false);
      pending.current = null;
    };
  }, [context]);

  const confirmModelSwitch = React.useCallback<ConfirmChatModelSwitch>((submission) => {
    const isCurrent = () => activeContext.current === context && submission.isCurrent?.() !== false;
    if (!isCurrent() || pending.current || lookup.current) return false;
    if (!hasManualModelSelection() || submission.model !== model) return true;
    const confirm = (historyModel: string | undefined) => {
      if (!isCurrent()) return false;
      if (!historyModel || historyModel === model || approvedHistoryModels.current.has(historyModel)) return true;
      return new Promise<boolean>((resolve) => {
        const next = { ...submission, historyModel, finish: resolve };
        pending.current = next;
        setRequest(next);
      });
    };
    const historyModel = typeof submission.historyModel === "function" ? submission.historyModel() : submission.historyModel;
    if (typeof historyModel === "string" || historyModel === undefined) return confirm(historyModel);
    const id = Symbol();
    lookup.current = id;
    return historyModel.then((result) => {
      if (lookup.current !== id) return false;
      lookup.current = null;
      return confirm(result);
    });
  }, [context, hasManualModelSelection, model]);

  return { request, confirmModelSwitch, finishModelSwitch: finish };
}
