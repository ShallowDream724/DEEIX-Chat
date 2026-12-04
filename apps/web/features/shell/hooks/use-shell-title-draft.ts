"use client";

import * as React from "react";
import { currentEditValue } from "@/shared/lib/conversation-edit-conflict";
import type { ConversationDTO } from "@/shared/api/conversation-types";

export function useShellTitleDraft(save: (id: string, title: string, expectedTitle: string) => Promise<ConversationDTO | null>) {
  const [target, setTarget] = React.useState<{ publicID: string; title: string } | null>(null);
  const [value, setValue] = React.useState("");
  const [currentTitle, setCurrentTitle] = React.useState<string>();
  const [pending, setPending] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const saving = React.useRef(false);

  const open = React.useCallback((publicID: string, title: string) => {
    if (saving.current) return;
    setTarget({ publicID, title });
    setValue(title);
    setCurrentTitle(undefined);
    setFailed(false);
  }, []);
  const close = React.useCallback(() => {
    if (!saving.current) setTarget(null);
  }, []);
  const commit = React.useCallback(async (publicID: string) => {
    if (saving.current || target?.publicID !== publicID) return;
    const title = value.trim();
    if (!title || (title === target.title && currentTitle === undefined)) { close(); return; }
    saving.current = true;
    setPending(true);
    setFailed(false);
    try {
      if (await save(publicID, title, currentTitle ?? target.title)) setTarget(null);
      else setFailed(true);
    } catch (error) {
      const current = currentEditValue(error, "title");
      if (current !== undefined) setCurrentTitle(current);
      else setFailed(true);
    } finally {
      saving.current = false;
      setPending(false);
    }
  }, [close, currentTitle, save, target, value]);

  return { target, value, setValue, currentTitle, pending, failed, open, close, commit };
}
