"use client";

import { useTranslations } from "next-intl";

import { MODEL_KINDS } from "@/features/admin/utils/llm-display";
import { parseKindsJSON } from "@/entities/model";
import { cn } from "@/lib/utils";

const KNOWN_MODEL_KINDS: ReadonlySet<string> = new Set(MODEL_KINDS);

export function ModelKindLabels({ kindsJson, className }: { kindsJson?: string | null; className?: string }) {
  const t = useTranslations("adminModels");
  const kinds = parseKindsJSON(kindsJson);
  if (!kinds.length || (kinds.length === 1 && kinds[0] === "chat")) return null;
  const label = kinds.map((kind) => KNOWN_MODEL_KINDS.has(kind) || kind === "embedding" ? t(`kinds.${kind}`) : kind).join(" · ");
  return <span className={cn("block truncate text-[11px] leading-4 text-muted-foreground", className)} title={label}>{label}</span>;
}
