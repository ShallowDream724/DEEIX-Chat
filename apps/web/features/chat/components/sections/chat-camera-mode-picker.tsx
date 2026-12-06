"use client";

import { useTranslations } from "next-intl";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatBillingDisplayUnitPriceFromUSD, type BillingDisplayOptions } from "@/entities/billing";
import type { ChatCameraBinding } from "@/features/chat/model/chat-camera-question";
import type { ChatModelOption } from "@/features/chat/types/chat-runtime";

export function ChatCameraModePicker({ modes, active, models, billingDisplay, onSelect }: {
  modes: ChatCameraBinding[];
  active?: ChatCameraBinding;
  models: ChatModelOption[];
  billingDisplay?: BillingDisplayOptions;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations("chat.cameraQuestion");
  const price = (value: number) => billingDisplay ? formatBillingDisplayUnitPriceFromUSD(value, billingDisplay) : "";
  const range = (values: number[]) => {
    const min = Math.min(...values);
    const max = Math.max(...values);
    return min === max ? price(min) : `${price(min)}–${price(max)}`;
  };

  return <Select value={active?.id ?? ""} onValueChange={onSelect} disabled={modes.length === 0}>
    <SelectTrigger className="h-8 w-auto max-w-36 min-w-0 shrink border-none px-2 text-xs shadow-none" aria-label={t("mode")} title={active?.model}>
      <SelectValue placeholder={t("choose")}>{active ? t(active.id) : undefined}</SelectValue>
    </SelectTrigger>
    <SelectContent align="end">
      {modes.map((mode) => {
        const pricing = mode.pricing === undefined
          ? models.find(({ platformModelName }) => platformModelName === mode.model)?.pricing : mode.pricing;
        let pricingLabel = "";
        if (billingDisplay && pricing) {
          if (pricing.isFree) pricingLabel = t("free");
          else if (pricing.mode === "call") pricingLabel = t("callPrice", { price: price(pricing.callUSDPerCall) });
          else {
            const tiers = pricing.tiers.length ? pricing.tiers : [pricing];
            pricingLabel = t("tokenPrice", {
              input: range(tiers.map(({ inputUSDPerMTokens }) => inputUSDPerMTokens)),
              output: range(tiers.map(({ outputUSDPerMTokens }) => outputUSDPerMTokens)),
            });
          }
        }
        return <SelectItem key={mode.id} value={mode.id} textValue={t(mode.id)}>
          <span className="flex max-w-64 flex-col gap-0.5">
            <span>{t(mode.id)}</span>
            <span className="truncate text-xs text-muted-foreground">{mode.model}</span>
            {pricingLabel && <span className="text-xs text-muted-foreground">{pricingLabel}</span>}
          </span>
        </SelectItem>;
      })}
    </SelectContent>
  </Select>;
}
