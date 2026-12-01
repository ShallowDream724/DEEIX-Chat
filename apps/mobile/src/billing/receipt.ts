import {
	billingTooltipLines,
	formatBillingCost,
	nanousdToUSD,
	type BillingMessage,
	type BillingMetaLabels,
} from "@deeix/core/billing/receipt";
import type { BillingDisplayOptions } from "@deeix/core/billing/billing-display";

const usd: BillingDisplayOptions = { currency: "USD" };
const labels: BillingMetaLabels = {
	image: {
		model: "图像模型",
		tool: "图像工具",
		textInput: "文本输入",
		textOutput: "文本输出",
		imageInput: "图片输入",
		imageOutput: "图片输出",
		cachedTextInput: "文本缓存读取",
		cachedImageInput: "图片缓存读取",
	},
	display: {
		cacheWrite: "缓存写入",
		cacheWrite5m: "5 分钟缓存写入",
		cacheWrite1h: "1 小时缓存写入",
		cacheWrite5m1h: "缓存写入",
		claudeCacheWriteMixedNote: (m) => "缓存写入按相应时长计价，倍率 " + m,
		claudeCacheWriteNote: (t, m) =>
			(t === "5m" ? "5 分钟" : "1 小时") + "缓存写入倍率 " + m,
		claudeFastModeNote: (m) => "快速模式倍率 " + m,
		openaiServiceTierNote: (tier, m) => tier + " 服务倍率 " + m,
		scheduleRateNote: (period, m) => period + " 时段倍率 " + m,
		cacheWritePricingLabel: "缓存写入",
		cacheWritePricingNote: "按缓存时长计价",
	},
	input: "输入",
	output: "输出",
	cacheRead: "缓存读取",
	rateNote: "计费倍率",
	cacheNote: "缓存计费",
	total: "合计",
	freeModelNoBilling: "免费",
	perCall: "按次计费",
	perSecond: "按时长计费",
	callUnit: "次",
	secondUnit: "秒",
	tieredRange: (from, to) =>
		to ? from + " 至 " + to + " tokens" : from + " tokens 以上",
};

export function mobileReceipt(
	message: BillingMessage,
	display: BillingDisplayOptions = usd,
) {
	return billingTooltipLines(message, labels, display);
}

export function mobileCost(
	nanousd: number,
	display: BillingDisplayOptions = usd,
) {
	return formatBillingCost(nanousdToUSD(nanousd), display);
}
