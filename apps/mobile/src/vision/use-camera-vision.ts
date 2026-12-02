import { randomUUID } from 'expo-crypto';
import { useEffect, useRef, useState } from 'react';
import { uploadComposerAttachment } from '../composer/composer-api';
import type { ComposerSavedFile } from '../composer/composer-contract';
import type { ChatLocalAttachment } from '../media/attachments';
import { hasQuestionBankBinding, isQuestionBankBindingRequired, searchQuestionBank } from '../question-bank';
import type { BankOwner } from '../question-bank/binding';
import type { QuestionBankTiming } from '../question-bank/client';
import { composeQuestionCrop, isQuestionCropAvailable, proposePageRegions, type QuestionCropResult } from '../question-crop';
import { detectedProblemId, mergeDetection, orderedRegions, overlap, questionVersion, type CameraProblem, type QuestionRegion } from './camera-problems';
import {
  CAMERA_ANALYSIS_BYTES_PER_PAGE, fromVisionBox, getCameraVisionCapabilities, inspectCameraPages, toCropBox, WHOLE_PAGE_BOX,
  type CameraAnalysis, type CameraSolveAnswer, type CameraSolveInput, type CameraSuggestion, type CameraSubmitDetails, type CameraVisionOptions,
} from './camera-vision-api';

type Upload = { controller: AbortController; ready?: ComposerSavedFile; pending?: Promise<ComposerSavedFile>; transferred?: boolean };
type PageWork = {
  controller: AbortController;
  preparation?: Promise<ChatLocalAttachment>;
  crop?: QuestionCropResult;
  upload: Upload;
};

type InspectionJob = { page: CameraPage; entry: PageWork; config: CameraVisionOptions };

export type CameraPage = {
  id: string;
  attachment: ChatLocalAttachment;
  preview?: { uri: string; width: number; height: number };
  suggestions?: CameraSuggestion[];
  inspection?: InspectionState;
};

type BankCandidates = Awaited<ReturnType<typeof searchQuestionBank>>;
type BankResult = { version: string; timing?: QuestionBankTiming & { cropMs: number; elapsedMs: number } } & (
  { kind: 'loading' } | { kind: 'answer'; candidates: BankCandidates } |
  { kind: 'empty' } | { kind: 'error'; message: string }
);
type ModelResult = { version: string } & (
  { kind: 'loading' } | { kind: 'answer'; answer: CameraSolveAnswer } | { kind: 'error'; message: string }
);
type QuestionResults = { bank?: BankResult; model?: ModelResult };
type InspectionState = 'loading' | 'ready' | 'disabled' | 'error' | 'timeout';

const INSPECTION_TIMEOUT_MS = 25_000;
const UPLOAD_TIMEOUT_MS = 35_000;

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

export function bankQuestionVersion(problem: CameraProblem) {
  if (!problem.regions.length) return undefined;
  // Local and cloud labels can differ for the same crop.
  return JSON.stringify(problem.regions.map((region) => [region.pageId, ...toCropBox(region)]));
}

export function useCameraVision(questionMode: boolean, options?: CameraVisionOptions) {
  const [pages, setPages] = useState<CameraPage[]>([]);
  const [problems, setProblems] = useState<CameraProblem[]>([]);
  const [results, setResults] = useState<Record<string, QuestionResults>>({});
  const [busySolving, setBusySolving] = useState(false);
  const [bankBindingRequired, setBankBindingRequired] = useState(false);
  // Page selection and the answer tabs can remount the binding panel within one worksheet.
  const [promptedBankOwners] = useState(() => new WeakSet<BankOwner>());
  const [questionBankEnabled, setQuestionBankEnabled] = useState(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const live = useRef(true);
  const pagesRef = useRef(pages);
  const problemsRef = useRef(problems);
  const resultsRef = useRef(results);
  const bankCache = useRef(new Map<string, BankResult>());
  const modelCache = useRef(new Map<string, ModelResult>());
  const work = useRef(new Map<string, PageWork>());
  const capabilities = useRef<{ controller: AbortController; result: ReturnType<typeof getCameraVisionCapabilities> } | null>(null);
  const recognized = useRef(new Map<string, CameraAnalysis['questions']>());
  const proposals = useRef(new Map<string, CameraProblem[]>());
  const inspectionQueue = useRef<InspectionJob[]>([]);
  const activeInspections = useRef(0);
  const bankWork = useRef(new Map<string, AbortController>());
  const solveWork = useRef<{ controller: AbortController; pages: ReadonlySet<string>; problems: Map<string, string> } | null>(null);

  useEffect(() => {
    live.current = true;
    loadCapabilities();
    return () => stop();
  }, []);

  function loadCapabilities() {
    if (capabilities.current) return capabilities.current.result;
    const config = optionsRef.current;
    if (!config) return undefined;
    const controller = new AbortController();
    const result = getCameraVisionCapabilities(config, controller.signal);
    capabilities.current = { controller, result };
    void result.then((flags) => {
      if (live.current && !controller.signal.aborted && capabilities.current?.controller === controller) {
        setQuestionBankEnabled(flags.questionBankEnabled === true);
      }
    }).catch(() => {
      if (capabilities.current?.controller === controller) capabilities.current = null;
    });
    return result;
  }

  function discardPage(id: string) {
    const entry = work.current.get(id);
    if (!entry) return;
    work.current.delete(id);
    entry.controller.abort();
    if (!entry.upload.transferred) entry.upload.controller.abort();
    entry.crop?.dispose();
    recognized.current.delete(id);
    proposals.current.delete(id);
    inspectionQueue.current = inspectionQueue.current.filter((job) => job.page.id !== id);
  }

  function stop() {
    live.current = false;
    capabilities.current?.controller.abort();
    capabilities.current = null;
    solveWork.current?.controller.abort();
    bankWork.current.forEach((controller) => controller.abort());
    for (const id of work.current.keys()) discardPage(id);
  }

  function publishPages(next: CameraPage[]) {
    pagesRef.current = next;
    setPages(next);
  }

  function updatePage(id: string, update: Partial<CameraPage>) {
    if (!live.current || !work.current.has(id)) return;
    publishPages(pagesRef.current.map((page) => page.id === id ? { ...page, ...update } : page));
  }

  function publishResults(next: Record<string, QuestionResults>) {
    resultsRef.current = next;
    setResults(next);
  }

  function updateBankResult(version: string, bank?: BankResult) {
    const next = { ...resultsRef.current };
    for (const problem of problemsRef.current) {
      if (bankQuestionVersion(problem) === version) next[problem.id] = { ...next[problem.id], bank };
    }
    publishResults(next);
  }

  function resultKey(id: string, version: string) { return JSON.stringify([id, version]); }

  function remember<T>(cache: Map<string, T>, key: string, value: T) {
    cache.set(key, value);
    if (cache.size > 100) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  function updateProblems(next: CameraProblem[]) {
    const nextResults: Record<string, QuestionResults> = {};
    const bankVersions = new Set(next.map(bankQuestionVersion));
    const previousBank = new Map<string, BankResult>();
    for (const { bank } of Object.values(resultsRef.current)) if (bank) previousBank.set(bank.version, bank);
    for (const [version, controller] of bankWork.current) {
      if (!bankVersions.has(version)) {
        controller.abort();
        bankWork.current.delete(version);
      }
    }
    for (const problem of next) {
      const { id } = problem;
      const bankVersion = bankQuestionVersion(problem);
      if (!bankVersion && !problem.pageWithoutFrame) continue;
      const version = questionVersion(problem);
      const previous = resultsRef.current[id];
      nextResults[id] = {
        bank: bankVersion ? previousBank.get(bankVersion) ?? bankCache.current.get(bankVersion) : undefined,
        model: previous?.model?.version === version ? previous.model : modelCache.current.get(resultKey(id, version)),
      };
    }
    problemsRef.current = next;
    setProblems(next);
    publishResults(nextResults);
  }

  function startUpload(page: CameraPage, entry: PageWork) {
    const config = optionsRef.current;
    if (!config || config.preparation?.temporary) return;
    const fallbackName = page.attachment.name;
    const controller = entry.upload.controller;
    const deadline = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
    const pending = uploadComposerAttachment(config.origin, config.request, page.attachment, controller.signal, config.preparation)
      .then((file): ComposerSavedFile => {
        if (controller.signal.aborted) throw new Error('附件上传已取消');
        const saved = { fileID: file.fileID, fileName: file.fileName || fallbackName, mimeType: file.detectedMIME || file.mimeType, sizeBytes: file.sizeBytes };
        entry.upload.ready = saved;
        return saved;
      }).finally(() => clearTimeout(deadline));
    entry.upload.pending = pending;
    void pending.catch(() => {
      if (entry.upload.pending === pending) entry.upload.pending = undefined;
    });
  }

  function startPreparation(page: CameraPage, entry: PageWork) {
    const { signal } = entry.controller;
    const result = composeQuestionCrop([{ uri: page.attachment.uri, regions: [WHOLE_PAGE_BOX] }], {
      signal, maxBytes: CAMERA_ANALYSIS_BYTES_PER_PAGE,
    }).then((crop) => {
      if (!live.current || work.current.get(page.id) !== entry) {
        crop.dispose();
        throw new Error('照片已移除');
      }
      entry.crop = crop;
      updatePage(page.id, { preview: { uri: crop.uri, width: crop.width, height: crop.height } });
      return crop;
    });
    entry.preparation = result;
    void result.catch(() => {});
  }

  async function inspect(page: CameraPage, entry: PageWork, config: CameraVisionOptions) {
    const controller = entry.controller;
    const { signal } = controller;
    const timeout = setTimeout(() => {
      if (signal.aborted) return;
      controller.abort();
      if (questionMode) {
        updatePage(page.id, { inspection: 'timeout' });
        refreshDetected();
      }
    }, INSPECTION_TIMEOUT_MS);
    try {
      const limits = await loadCapabilities();
      if (signal.aborted) return;
      if (!(questionMode ? limits?.questionsEnabled : limits?.suggestionsEnabled)) {
        if (questionMode) updatePage(page.id, { inspection: 'disabled' });
        return;
      }
      const attachment = await (entry.preparation ?? page.attachment);
      if (signal.aborted) return;
      if ((attachment.size ?? 0) > Math.min(limits!.maxPageBytes, limits!.maxTotalBytes)) throw new Error('照片超过识别大小限制');
      const data = await inspectCameraPages(config, questionMode ? 'questions' : 'suggestions', [{ id: page.id, attachment }], signal);
      if (signal.aborted) return;
      if (questionMode) {
        recognized.current.set(page.id, data.questions);
        updatePage(page.id, { inspection: 'ready' });
      } else {
        updatePage(page.id, { suggestions: data.suggestions.filter(({ label, prompt }) => label.trim() && prompt.trim()) });
      }
    } catch {
      if (questionMode && !signal.aborted) updatePage(page.id, { inspection: 'error' });
    } finally {
      clearTimeout(timeout);
      if (questionMode && !signal.aborted) refreshDetected();
    }
  }

  function runInspections() {
    while (live.current && activeInspections.current < 2 && inspectionQueue.current.length) {
      const job = inspectionQueue.current.shift()!;
      if (job.entry.controller.signal.aborted) continue;
      activeInspections.current++;
      void inspect(job.page, job.entry, job.config).finally(() => {
        activeInspections.current--;
        runInspections();
      });
    }
  }

  function refreshDetected() {
    if (!live.current) return;
    const pageOrder = pagesRef.current.map(({ id }) => id);
    const detected = new Map<string, CameraProblem>();
    let priorPageQuestion: string | undefined;
    for (const [pageIndex, page] of pagesRef.current.entries()) {
      let lastQuestion: string | undefined;
      const usedOnPage = new Set<string>();
      const reviewed = problemsRef.current.filter((item) => item.editedPages.has(page.id));
      const recognition = recognized.current.get(page.id) ?? [];
      for (const { id: sourceId, label, printedLabel, continuesPrevious, text, regions } of recognition) {
        const boxes = regions.flatMap((region) => {
          const box = fromVisionBox(region);
          return box?.pageId === page.id ? [box] : [];
        });
        if (!boxes.length) continue;
        const previous = pagesRef.current[pageIndex - 1];
        if (continuesPrevious && !printedLabel && !priorPageQuestion && previous?.inspection === 'loading') continue;
        const standalone = `detected:${page.id}:${sourceId}`;
        const printedKey = printedLabel && detectedProblemId(printedLabel, standalone);
        const key = continuesPrevious && priorPageQuestion ? priorPageQuestion : printedKey ? `${page.id}:${printedKey}` : standalone;
        const matchedLocal = reviewed.find((item) => item.provisional && !usedOnPage.has(item.id) && item.regions.some((region) =>
          boxes.some((box) => overlap(region, box) > 0.72 && overlap(region, box) * Math.min(region.width * region.height, box.width * box.height) >=
            0.35 * Math.max(region.width * region.height, box.width * box.height))));
        const id = matchedLocal?.id ?? (usedOnPage.has(key) && printedLabel && !continuesPrevious ? standalone : key);
        usedOnPage.add(id);
        const known = detected.get(id);
        detected.set(id, {
          id, label: known?.label ?? (printedLabel || label), text: [known?.text, text].filter(Boolean).join('\n') || undefined,
          regions: orderedRegions([...(known?.regions ?? []), ...boxes.map((box, index) => ({ ...box, id: `${page.id}:${sourceId}:${index}` }))], pageOrder),
          editedPages: new Set<string>(),
        });
        lastQuestion = id;
      }
      if (!recognition.length) {
        for (const proposed of proposals.current.get(page.id) ?? []) detected.set(proposed.id, proposed);
      }
      priorPageQuestion = lastQuestion;
    }
    updateProblems(mergeDetection(problemsRef.current, [...detected.values()], pageOrder));
  }

  function startProposals(page: CameraPage, signal: AbortSignal) {
    void proposePageRegions(page.attachment.uri, signal).then((boxes) => {
      if (signal.aborted || !live.current) return;
      const local = boxes.flatMap((box, index) => {
        const region = fromVisionBox({ pageId: page.id, kind: 'stem', box });
        if (!region) return [];
        const id = `local:${page.id}:${index}`;
        return [{ id, label: `候选 ${index + 1}`, provisional: true, regions: [{ ...region, id }], editedPages: new Set<string>() }];
      });
      proposals.current.set(page.id, local);
      refreshDetected();
    }).catch(() => {});
  }

  function addAttachments(attachments: ChatLocalAttachment[], startAt?: number, singleFrame?: Pick<QuestionRegion, 'x' | 'y' | 'width' | 'height'>) {
    const config = optionsRef.current;
    const added: CameraPage[] = attachments.map((attachment) => ({
      id: randomUUID(), attachment, inspection: questionMode ? config ? 'loading' : 'disabled' : undefined,
    }));
    const next = [...pagesRef.current];
    next.splice(startAt ?? next.length, 0, ...added);
    publishPages(next);
    for (const page of added) {
      const controller = new AbortController();
      const entry: PageWork = { controller, upload: { controller: new AbortController() } };
      work.current.set(page.id, entry);
      if (page.attachment.mimeType?.startsWith('video/')) continue;
      if (!questionMode) startUpload(page, entry);
      if (singleFrame) {
        const id = `manual:${page.id}`;
        editPage(page.id, [{ id, label: '1', regions: [{ ...singleFrame, id, pageId: page.id, kind: 'stem' }] }]);
        updatePage(page.id, { inspection: 'ready' });
      } else if (questionMode && isQuestionCropAvailable) startProposals(page, controller.signal);
      if (isQuestionCropAvailable && (questionMode || config)) startPreparation(page, entry);
      if (config && !singleFrame) inspectionQueue.current.push({ page, entry, config });
    }
    runInspections();
  }

  function removePages(ids: string[]) {
    if (ids.some((id) => solveWork.current?.pages.has(id))) cancelSolve();
    for (const id of ids) discardPage(id);
    const next = pagesRef.current.filter((page) => !ids.includes(page.id));
    publishPages(next);
    if (!questionMode) return;
    updateProblems(problemsRef.current.filter((problem) => !problem.pageWithoutFrame || !ids.includes(problem.pageWithoutFrame)).map((problem) => ({
      ...problem, regions: problem.regions.filter((region) => !ids.includes(region.pageId)),
      editedPages: new Set([...problem.editedPages].filter((pageId) => !ids.includes(pageId))),
    })).filter((problem) => problem.regions.length || problem.editedPages.size));
    refreshDetected();
  }

  function editPage(pageId: string, edits: { id: string; label: string; regions: QuestionRegion[] }[]) {
    const pageOrder = pagesRef.current.map(({ id }) => id);
    const next = new Map(problemsRef.current.map((problem) => [problem.id, problem]));
    for (const { id, label, regions } of edits) {
      const old = next.get(id);
      const editedPages = new Set(old?.editedPages);
      editedPages.add(pageId);
      next.set(id, {
        id, label, editedPages,
        pageWithoutFrame: regions.length ? undefined : old?.pageWithoutFrame,
        regions: orderedRegions([...(old?.regions ?? []).filter((region) => region.pageId !== pageId), ...regions], pageOrder),
      });
    }
    if (edits.some(({ id }) => solveWork.current?.problems.has(id))) cancelSolve();
    updateProblems([...next.values()]);
  }

  function freezeProblems(ids: ReadonlySet<string>, snapshotPages?: string[]) {
    const next = problemsRef.current.map((item) => ids.has(item.id) ? {
      ...item, editedPages: new Set([...item.editedPages, ...(snapshotPages ?? item.regions.map(({ pageId }) => pageId))]),
    } : item);
    updateProblems(next);
  }

  function freezeProblem(id: string) {
    freezeProblems(new Set([id]));
  }

  function wholePage(pageId: string) {
    const id = `whole:${pageId}`;
    if (!problemsRef.current.some((item) => item.id === id && item.regions.length)) {
      editPage(pageId, [{ id, label: '整页', regions: [{ id, pageId, x: 0, y: 0, width: 1, height: 1, kind: 'stem' }] }]);
    }
    return id;
  }

  function questionByNumber(pageId: string, number: string) {
    const label = number.trim();
    const id = `number:${pageId}:${detectedProblemId(label, label)}`;
    if (!problemsRef.current.some((item) => item.id === id)) {
      updateProblems([...problemsRef.current, { id, label, pageWithoutFrame: pageId, regions: [], editedPages: new Set([pageId]) }]);
    }
    return id;
  }

  async function lookup(version: string, retry = false) {
    const owner = optionsRef.current?.bankOwner;
    if (!live.current || !questionBankEnabled || bankBindingRequired || !owner || !isQuestionCropAvailable || bankWork.current.has(version)) return;
    const problem = problemsRef.current.find((item) => bankQuestionVersion(item) === version);
    if (!problem || (!retry && resultsRef.current[problem.id]?.bank)) return;
    const lookupStarted = performance.now();
    const controller = new AbortController();
    const { signal } = controller;
    bankWork.current.set(version, controller);
    updateBankResult(version, { version, kind: 'loading' });
    let crop: QuestionCropResult | undefined;
    try {
      const bound = await hasQuestionBankBinding(owner);
      if (signal.aborted) return;
      if (!bound) {
        requireBankBinding();
        return;
      }
      const cropStarted = performance.now();
      const input = pagesRef.current.flatMap((page) => {
        const regions = problem.regions.filter((region) => region.pageId === page.id).map(toCropBox);
        return regions.length ? [{ uri: page.attachment.uri, regions }] : [];
      });
      crop = await composeQuestionCrop(input, { signal });
      const cropMs = Math.round(performance.now() - cropStarted);
      if (signal.aborted) return;
      let stages: QuestionBankTiming | undefined;
      const candidates = await searchQuestionBank(owner, crop.uri, { signal, onTiming: (timing) => { stages = timing; } });
      if (!signal.aborted) {
        const timing = stages && { ...stages, cropMs, elapsedMs: Math.round(performance.now() - lookupStarted) };
        const bank: BankResult = candidates.length ? { version, kind: 'answer', candidates, timing } : { version, kind: 'empty', timing };
        remember(bankCache.current, version, bank);
        updateBankResult(version, bank);
      }
    } catch (error) {
      if (signal.aborted) return;
      if (isQuestionBankBindingRequired(error)) requireBankBinding();
      else updateBankResult(version, { version, kind: 'error', message: errorMessage(error, '题库查询失败') });
    } finally {
      crop?.dispose();
      if (bankWork.current.get(version) === controller) bankWork.current.delete(version);
    }
  }

  function requireBankBinding() {
    bankWork.current.forEach((controller) => controller.abort());
    bankWork.current.clear();
    bankCache.current.clear();
    setBankBindingRequired(true);
    publishResults(Object.fromEntries(Object.entries(resultsRef.current).map(([id, result]) => [id, { model: result.model }])));
  }

  function cancelLookup(version: string) {
    const task = bankWork.current.get(version);
    if (!task) return;
    task.abort();
    bankWork.current.delete(version);
    if (live.current) updateBankResult(version);
  }

  function cancelSolve() {
    const flight = solveWork.current;
    if (!flight) return;
    solveWork.current = null;
    flight.controller.abort();
    const next = { ...resultsRef.current };
    flight.problems.forEach((version, id) => {
      if (next[id]?.model?.kind === 'loading' && next[id].model.version === version) next[id] = { ...next[id], model: undefined };
    });
    publishResults(next);
    setBusySolving(false);
  }

  async function solve(mode: 'selected' | 'page', target: string) {
    const onSolve = optionsRef.current?.onSolve;
    if (!onSolve || solveWork.current) return;
    const matching = problemsRef.current.filter((problem) => (problem.regions.length || problem.pageWithoutFrame) && (mode === 'selected' ? problem.id === target
      : problem.pageWithoutFrame === target || problem.regions.some((region) => region.pageId === target)));
    const needed = matching.filter((problem) => {
      const known = resultsRef.current[problem.id]?.model;
      return known?.kind !== 'answer' || known.version !== questionVersion(problem);
    });
    if (!needed.length) return;
    freezeProblems(new Set(matching.map(({ id }) => id)), pagesRef.current.map(({ id }) => id));
    const controller = new AbortController();
    const { signal } = controller;
    const settled = new Map(needed.map((item) => [item.id, questionVersion(item)]));
    const problemPageIds = (problem: CameraProblem) => problem.pageWithoutFrame ? [problem.pageWithoutFrame] : [...new Set(problem.regions.map(({ pageId }) => pageId))];
    const pageIds = new Set(needed.flatMap(problemPageIds));
    const submittedPages = pagesRef.current.filter((page) => pageIds.has(page.id)).map(({ id, attachment }) => ({ id, attachment }));
    solveWork.current = { controller, pages: pageIds, problems: settled };
    setBusySolving(true);
    const loading = { ...resultsRef.current };
    settled.forEach((version, id) => { loading[id] = { ...loading[id], model: { version, kind: 'loading' } }; });
    publishResults(loading);
    const apply = (answer: Map<string, CameraSolveAnswer>, message?: string) => {
      if (signal.aborted) return;
      const next = { ...resultsRef.current };
      for (const { id } of needed) {
        const problem = problemsRef.current.find((entry) => entry.id === id);
        const version = settled.get(id);
        if (!problem || !version || version !== questionVersion(problem)) continue;
        const item = answer.get(id);
        const model: ModelResult = item ? { version, kind: 'answer', answer: item }
          : { version, kind: 'error', message: message ?? '模型未返回这道题的答案，可单题重试' };
        if (item) remember(modelCache.current, resultKey(id, version), model);
        next[id] = { ...next[id], model };
      }
      publishResults(next);
    };
    try {
      const answer = await onSolve({ pages: submittedPages, problems: needed.map((problem) => ({
        id: problem.id, label: problem.label, text: problem.text, regions: problem.regions, pageIds: problemPageIds(problem),
      })), mode }, signal);
      apply(new Map(answer.map((item) => [item.id, item])));
    } catch (error) {
      apply(new Map(), errorMessage(error, '模型解题失败'));
    } finally {
      if (solveWork.current?.controller === controller) {
        solveWork.current = null;
        if (live.current) setBusySolving(false);
      }
    }
  }

  function submitDetails(prompt?: string): CameraSubmitDetails {
    const transferring = new Map<ChatLocalAttachment, PageWork>();
    const entries = pagesRef.current.map((page) => {
      const entry = work.current.get(page.id);
      if (entry?.upload.pending && !entry.upload.ready) {
        entry.upload.transferred = true;
        transferring.set(page.attachment, entry);
      }
      return entry?.upload;
    });
    return {
      prompt, uploaded: entries.map((entry) => entry?.ready),
      pendingUploads: entries.map((entry) => entry?.ready ? undefined : entry?.pending),
      cancelUpload: (attachment) => transferring.get(attachment)?.upload.controller.abort(),
    };
  }

  function followUpPages(ids: string[]): CameraSolveInput['pages'] {
    const selected = ids.length ? pagesRef.current.filter(({ id }) => ids.includes(id)) : pagesRef.current;
    return selected.map(({ id, attachment }) => ({ id, attachment, uploaded: work.current.get(id)?.upload.ready }));
  }

  return { pages, problems, results, busySolving, questionBankEnabled, bankBindingRequired, promptedBankOwners, addAttachments, removePages, editPage, freezeProblem, wholePage, questionByNumber,
    lookup, cancelLookup, requireBankBinding, resumeBankLookup: () => setBankBindingRequired(false), solve, cancelSolve, submitDetails, followUpPages, stop };
}
