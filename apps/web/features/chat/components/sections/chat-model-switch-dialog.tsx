"use client";

import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { resolveModelOptionLabel } from "@/entities/model";

export function ChatModelSwitchDialog({ request, onDismiss, onConfirm, onNewConversation }: {
  request: { model: string; continuing?: boolean } | null;
  onDismiss: () => void;
  onConfirm: () => void;
  onNewConversation?: () => void;
}) {
  const t = useTranslations("chat.modelSwitch");
  const trigger = React.useRef<HTMLElement | null>(null);
  const displayed = React.useRef(request);
  if (request) displayed.current = request;
  const model = resolveModelOptionLabel(displayed.current?.model ?? "");

  return (
    <Dialog open={Boolean(request)} onOpenChange={(open) => { if (!open) onDismiss(); }}>
      <DialogContent
        className="gap-5 sm:max-w-[420px]"
        data-screenshot-exclude="true"
        onOpenAutoFocus={() => {
          trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={(event) => {
          if (!trigger.current?.isConnected) return;
          event.preventDefault();
          trigger.current.focus({ preventScroll: true });
        }}
      >
        <DialogHeader className="pr-7">
          <DialogTitle className="text-base [overflow-wrap:anywhere]">{t("title", { model })}</DialogTitle>
          <DialogDescription className="text-sm leading-6 [overflow-wrap:anywhere]">{t("description", { model })}</DialogDescription>
        </DialogHeader>
        <DialogClose asChild>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t("close")} className="absolute right-3 top-3 text-muted-foreground">
            <X />
          </Button>
        </DialogClose>
        <DialogFooter className="flex-wrap">
          {onNewConversation ? <Button variant="outline" size="sm" onClick={onNewConversation}>{t("newConversation")}</Button> : null}
          <Button size="sm" onClick={onConfirm}>{t(displayed.current?.continuing ? "continueAnyway" : "sendAnyway")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
