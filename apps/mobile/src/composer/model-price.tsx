import { formatBillingDisplayCompactAmountFromUSD, resolveCacheWritePricingUSD } from "@deeix/core/billing/billing-display";
import { IMAGE_PRICING_DISPLAY_FIELDS, parseImagePricing } from "@deeix/core/billing/image-pricing";
import { formatRateMultiplier, resolveCurrentSchedulePeriod } from "@deeix/core/billing/schedule-pricing";
import { Text, View } from "react-native";
import { useBillingDisplay } from "../billing/use-billing-display";
import type { MobileSession } from "../session/types";
import type { ComposerModel } from "./composer-contract";
import type { ComposerPalette } from "./composer-theme";

export function ModelPrice({ model, palette, session }: { model: ComposerModel; palette: ComposerPalette; session?: MobileSession }) {
  const price = model.pricing;
  const display = useBillingDisplay(session, Boolean(price && !price.isFree));
  if (!price) return null;
  const money = (n: number) => formatBillingDisplayCompactAmountFromUSD(n, display);
  const blocks: { name: string; rows: [string, string][] }[] = [];
  let protocols: string[] = [];
  try { const parsed: unknown = JSON.parse(model.protocolsJSON); if (Array.isArray(parsed)) protocols = parsed.filter((v) => typeof v === "string"); } catch {}
  const tokenRates = (p: Pick<typeof price, "inputUSDPerMTokens" | "outputUSDPerMTokens" | "cacheReadUSDPerMTokens" | "cacheWriteUSDPerMTokens">): [string, string][] => {
    const rows: [string, string][] = [["输入", money(p.inputUSDPerMTokens)], ["输出", money(p.outputUSDPerMTokens)], ["缓存读取", money(p.cacheReadUSDPerMTokens)]];
    if (protocols.includes("anthropic_messages")) {
      for (const ttl of ["5m", "1h"] as const) rows.push([ttl === "5m" ? "5 分钟缓存写入" : "1 小时缓存写入", money(resolveCacheWritePricingUSD(protocols, p.cacheWriteUSDPerMTokens, price, ttl))]);
    } else rows.push(["缓存写入", money(p.cacheWriteUSDPerMTokens)]);
    return rows;
  };
  const imageLabels = { textInput: "文本输入", textOutput: "文本输出", imageInput: "图片输入", imageOutput: "图片输出", cachedTextInput: "文本缓存读取", cachedImageInput: "图片缓存读取" };
  const image = parseImagePricing(price.imagePricingJSON);
  if (price.isFree) blocks.push({ name: "免费", rows: [] });
  else if (price.mode === "call" || price.mode === "duration") {
    blocks.push({ name: "", rows: [price.mode === "call" ? ["每次调用", money(price.callUSDPerCall)] : ["每秒", money(price.durationUSDPerSecond)]] });
  } else if (price.mode === "tiered") {
    for (const tier of price.tiers ?? []) blocks.push({ name: `${tier.fromTokens.toLocaleString()} – ${tier.upToTokens?.toLocaleString() ?? "∞"} tokens · 每百万 tokens`, rows: tokenRates(tier) });
  } else if (image) {
    blocks.push({ name: "每百万 tokens", rows: IMAGE_PRICING_DISPLAY_FIELDS.flatMap(([key, label]): [string, string][] => typeof image[key] === "number" ? [[imageLabels[label], money(image[key])]] : []) });
  } else blocks.push({ name: "每百万 tokens", rows: tokenRates(price) });
  if (!price.isFree && price.schedulePeriods?.length) {
    const active = resolveCurrentSchedulePeriod(price.schedulePeriods, price.scheduleUTCOffsetMinutes);
    blocks.push({ name: "分时倍率", rows: price.schedulePeriods.map((p) => [`${p.name} ${p.weekdays.map((d) => "日一二三四五六"[d]).join("")} ${p.start}–${p.end}`, (p === active ? "当前 " : "") + formatRateMultiplier(p.ratePercent)]) });
  }
  return <View style={{ paddingHorizontal: 8, paddingBottom: 7, gap: 9 }}>
    {blocks.map((block, i) => <View key={i} style={{ gap: 4 }}>
      {block.name ? <Text style={{ color: palette.muted, fontSize: 12 }}>{block.name}</Text> : null}
      {block.rows.map(([name, value]) => <View key={name} style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ color: palette.ink, fontSize: 13, flexShrink: 1 }}>{name}</Text><Text style={{ color: palette.ink, fontSize: 13, fontVariant: ["tabular-nums"] }}>{value}</Text>
      </View>)}
    </View>)}
  </View>;
}
