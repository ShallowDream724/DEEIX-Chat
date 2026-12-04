"use client";

import { useTranslations } from "next-intl";

export function MessageEditConflict({ content }: { content: string }) {
  const t = useTranslations("chat.messages");
  return (
    <div role="alert" className="mt-2 space-y-1 text-sm">
      <p className="text-destructive">{t("editConflict")}</p>
      <div className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2">
        {content || t("editConflictEmpty")}
      </div>
    </div>
  );
}
