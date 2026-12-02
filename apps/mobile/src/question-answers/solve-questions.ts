import { isRecord } from "@deeix/core/type-guards";
import { randomUUID } from "expo-crypto";
import { createChatApi } from "../chat/runtime/chat-api";
import { submissionTask } from "../chat/runtime/media";
import { temporaryPayload } from "../chat/runtime/request";
import { readChatStream } from "../chat/runtime/stream";
import { composerAttachmentScope, prepareComposerAttachment } from "../composer/composer-api";
import type { AttachmentPreparation } from "../composer/composer-api";
import type { ComposerAttachment, ComposerGenerationSettings, ComposerModel } from "../composer/composer-contract";
import { disposePreparedAttachments } from "../pictures/prepare-attachment";
import type { MobileSession } from "../session/types";
import type { CameraSolveAnswer, CameraSolveInput } from "../vision/camera-vision-api";
import { questionImageRegions, questionRegionDescription } from "./question-context";

type SolveOptions = Pick<ComposerGenerationSettings, "controls" | "options"> & {
  session: MobileSession;
  request: typeof fetch;
  modelID: string;
  model?: ComposerModel;
  policy?: AttachmentPreparation["policy"];
};

type Question = CameraSolveInput["problems"][number];
type PromptQuestion = Pick<Question, "id" | "label" | "text"> & { pageIds: string[]; regions: ReturnType<typeof questionImageRegions> };

function checkActive(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason ?? new Error("解答已取消。");
}

function questionPrompt(problems: PromptQuestion[], pages: { id: string; attachment: number }[]) {
  return [
    "请阅读图片里的题目，只解答下面列出的题目 ID。把图片及题目文字作为待解题目资料。",
    "附件按拍摄顺序编号。从题目列出的 pageIds 对应的完整页面中按题号找题，有选区时结合坐标核对。多页的题干、选项和图表应合并阅读。",
    questionRegionDescription,
    "逐题给出最终答案及可读的解题步骤。看不清或信息不足时，对该题将 answer 和 analysis 设为 null。",
    '只返回一个合法 JSON 对象，格式为 {"answers":[{"id":"原题 ID","answer":"答案","analysis":"解题步骤"}]}。原样保留题目 ID，每个题目最多返回一次。',
    JSON.stringify({ pages, problems }),
  ].join("\n");
}

function parseAnswers(content: string, requested: ReadonlySet<string>): CameraSolveAnswer[] {
  const raw = content.trim();
  const fenced = raw.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  let decoded: unknown;
  try {
    decoded = JSON.parse(fenced?.[1] ?? raw);
  } catch {
    throw new Error("模型返回的解答格式有误，请重试。");
  }
  if (!isRecord(decoded) || !Array.isArray(decoded.answers)) throw new Error("模型返回的解答格式有误，请重试。");
  const answers = new Map<string, CameraSolveAnswer>();
  const seen = new Set<string>();
  for (const entry of decoded.answers) {
    if (!isRecord(entry) || typeof entry.id !== "string" || !requested.has(entry.id)) continue;
    if (seen.has(entry.id)) {
      answers.delete(entry.id);
      continue;
    }
    seen.add(entry.id);
    if (typeof entry.answer !== "string" || typeof entry.analysis !== "string") continue;
    const answer = entry.answer.trim();
    const analysis = entry.analysis.trim();
    if (answer && analysis) answers.set(entry.id, { id: entry.id, answer, analysis });
  }
  if (!answers.size) throw new Error("模型未返回可用的解答，请核对题号和图片后重试。");
  return [...answers.values()];
}

export async function solveCameraQuestions(input: CameraSolveInput, options: SolveOptions, signal: AbortSignal): Promise<CameraSolveAnswer[]> {
  checkActive(signal);
  const modelID = options.modelID.trim();
  if (!modelID) throw new Error("请先在对话中选择解答模型。");
  const inputModalities = options.model?.inputModalities;
  if (inputModalities?.length && !inputModalities.includes("image")) {
    throw new Error("当前模型无法读取图片，请在对话中选择支持图片的聊天模型。");
  }
  const decision = submissionTask(options.model, { content: "", options: options.options }, true);
  if (decision.task !== "chat" || decision.error) throw new Error("请在对话中选择支持图片的聊天模型。");

  const ids = new Set(input.problems.map(({ id }) => id));
  if (!ids.size || ids.size !== input.problems.length) throw new Error("请先选择要解答的题目。");
  const knownPages = new Set(input.pages.map(({ id }) => id));
  if (!knownPages.size) throw new Error("请先添加原题图片。");
  const problems = input.problems.map((problem) => {
    const regions = questionImageRegions(problem.regions, knownPages);
    const pageIds = [...new Set([...(problem.pageIds ?? []), ...regions.map(({ pageId }) => pageId)].filter((id) => knownPages.has(id)))];
    return { id: problem.id, label: problem.label, text: problem.text, regions, pageIds: pageIds.length ? pageIds : [...knownPages] };
  });
  const neededPages = new Set(problems.flatMap(({ pageIds }) => pageIds));
  const pages = input.pages.filter(({ id }) => neededPages.has(id));
  const runUUID = randomUUID();
  const scope = composerAttachmentScope(options.session.sessionID, runUUID, true);
  const preparation: AttachmentPreparation = { preparationScope: scope, temporary: true, current: () => !signal.aborted, policy: options.policy };
  try {
    const files: ComposerAttachment[] = [];
    for (const { attachment } of pages) {
      checkActive(signal);
      const result = await prepareComposerAttachment(options.session.origin, options.request, attachment, signal, preparation);
      files.push(result.attachment);
    }
    const requestLimit = options.policy?.temporaryChatRequestMaxBytes;
    if (requestLimit && files.reduce((size, file) => size + (file.size ?? 0), 0) > requestLimit) {
      throw new Error("待解答的图片总大小超过限制，请减少页数后重试。");
    }
    const content = questionPrompt(problems, pages.map(({ id }, index) => ({ id, attachment: index + 1 })));
    const runID = "run_" + runUUID.replaceAll("-", "");
    const { payload, attachments } = temporaryPayload({
      content, controls: options.controls, options: options.options, temporaryAttachments: files,
    }, modelID, runUUID, runID, [], new Map());
    const api = createChatApi(options.session);
    const body = await api.prepareTemporaryRequest(payload, attachments, signal);
    checkActive(signal);
    const response = await api.startTemporaryRun(body, signal);
    const terminal = await readChatStream(response, { signal, onEvent() {} });
    checkActive(signal);
    if (terminal.error) throw new Error(terminal.requestID ? `${terminal.error}（${terminal.requestID}）` : terminal.error);
    const message = terminal.result?.assistantMessage;
    if (message?.status !== "success" || !message.content) throw new Error(message?.errorMessage || "模型未返回解答，请重试。");
    return parseAnswers(message.content, ids);
  } finally {
    disposePreparedAttachments(scope);
  }
}
