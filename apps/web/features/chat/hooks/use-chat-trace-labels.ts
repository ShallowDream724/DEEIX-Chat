"use client";

import { useTranslations } from "next-intl";
import * as React from "react";

export type ProcessTraceLabels = {
  fileBadges: {
    exclusionReasons: Record<string, string>;
    budgetDetails: (dimension: string, actual: number, limit: number) => string;
    directRead: string;
    budget: string;
    retrieval: string;
    fullContext: string;
    native: string;
    unsupported: string;
    skipped: string;
    file: string;
    descriptions: {
      directRead: string;
      budget: string;
      retrieval: string;
      fullContext: string;
      native: string;
      unsupported: string;
      skipped: string;
      file: string;
    };
  };
  rag: {
    sourceFallback: (fileID: string) => string;
    imageMatch: string;
    chunksShort: (count: number, scorePercent: number) => string;
    chunksTotal: (count: number) => string;
    retrievalSources: string;
    matchedContents: (count: number) => string;
    matchSummary: (count: number, sharePercent: number, scorePercent: number) => string;
    summary: (count: number) => string;
    completed: (fileCount: number, chunkCount: number) => string;
    incompleteWithFullText: string;
    incompleteNoFullText: string;
    emptyWithFullText: string;
    emptyNoFullText: string;
    lowScoreWithFullText: string;
    lowScoreNoFullText: string;
    skippedFallback: string;
  };
  fileContext: {
    includedSummary: (count: number) => string;
    includedDetail: (count: number) => string;
    skipped: (count: number) => string;
    ready: (counts: string) => string;
    separator: string;
  };
  tool: {
    status: {
      calling: string;
      completed: string;
      reused: string;
      failed: string;
      incomplete: string;
    };
    names: {
      webSearch: string;
      webRead: string;
      codeInterpreter: string;
      imageGeneration: string;
      shell: string;
      generic: string;
      activity: string;
    };
    progress: (name: "webSearch" | "webRead" | "codeInterpreter" | "imageGeneration" | "shell", state: "active" | "done") => string;
    detail: {
      nameLabel: string;
      request: string;
      response: string;
      error: string;
      argumentsTitle: string;
      resultTitle: string;
      queries: string;
      siteCount: (count: number) => string;
      moreSites: (count: number) => string;
      lessSites: string;
      pageContent: string;
      prompt: string;
      targetModel: string;
      wrap: string;
      unwrap: string;
      expandText: string;
      collapseText: string;
      copy: string;
      copied: string;
      copyFailed: string;
      sourceFallback: (index: number) => string;
      generatedImageAlt: (index: number) => string;
      sourceCount: (count: number) => string;
      groundingSupportCount: (count: number) => string;
      exitCode: (code: number) => string;
    };
  };
  think: {
    rowActive: string;
    rowDone: string;
    duration: (seconds: string) => string;
  };
  run: {
    titleActive: string;
    titleDone: string;
    toolCalls: (count: number) => string;
    thinkRounds: (count: number) => string;
    duration: (duration: string) => string;
    labelSeparator: string;
    detailLoading: string;
    detailFailed: string;
    detailRetry: string;
  };
  promptTrace: {
    modes: {
      stateful: string;
      fullRetry: string;
      full: string;
    };
    reasons: {
      missingStoredFingerprint: string;
      missingCurrentFingerprint: string;
      fingerprintMismatch: string;
      previousRejected: string;
    };
    sentSummary: (mode: string, sent: number, full: number, tokens: number) => string;
    savedHistory: (messages: number, tokens: number) => string;
    cacheableBlocks: (count: number) => string;
    historicalEvidence: (count: number) => string;
    dynamicSources: (count: number) => string;
    listSeparator: string;
    extraSummary: (items: string) => string;
    reasonLine: (reason: string) => string;
    preparedSummary: (tokens: number) => string;
    statefulSummary: (messages: number) => string;
  };
  stages: {
    contextPlanning: string;
    contentRetrieval: string;
    fileContext: string;
    contextCompaction: string;
    skillContext: string;
    requestResult: string;
    upstreamRequestTriggered: string;
  };
  process: {
    titleActive: string;
    titleDone: string;
  };
  compaction: {
    summary: (fromTurn: number, toTurn: number) => string;
    detail: string;
    range: (fromTurn: number, toTurn: number) => string;
    tokens: (sourceTokens: number, summaryTokens: number) => string;
    pending: string;
    failed: string;
  };
};

export function useChatTraceLabels(): ProcessTraceLabels {
  const t = useTranslations("chat.processTrace");

  return React.useMemo(
    () => ({
      fileBadges: {
        exclusionReasons: {
          unsupported: t("fileBadges.exclusionReasons.unsupported"),
          input_budget: t("fileBadges.exclusionReasons.inputBudget"),
          context_budget: t("fileBadges.exclusionReasons.contextBudget"),
          read_failed: t("fileBadges.exclusionReasons.readFailed"),
          no_retrieved_content: t("fileBadges.exclusionReasons.noRetrievedContent"),
          content_unavailable: t("fileBadges.exclusionReasons.contentUnavailable"),
        },
        budgetDetails: (dimension, actual, limit) => {
          const key = dimension.replace(/^provider\./, "");
          const dimensions: Record<string, string> = {
            nativeCount: t("fileBadges.limitDimensions.nativeCount"),
            nativeBytes: t("fileBadges.limitDimensions.nativeBytes"),
            nonPDFBytes: t("fileBadges.limitDimensions.nonPDFBytes"),
            requestBytes: t("fileBadges.limitDimensions.requestBytes"),
            pdfSingleBytes: t("fileBadges.limitDimensions.pdfSingleBytes"),
            pdfBytes: t("fileBadges.limitDimensions.pdfBytes"),
            pdfPages: t("fileBadges.limitDimensions.pdfPages"),
          };
          if (!Object.hasOwn(dimensions, key)) return "";
          return actual < 0
            ? t("fileBadges.limitUnknown", { dimension: dimensions[key], limit })
            : t("fileBadges.limitExceeded", { dimension: dimensions[key], actual, limit });
        },
        directRead: t("fileBadges.directRead"),
        budget: t("fileBadges.budget"),
        retrieval: t("fileBadges.retrieval"),
        fullContext: t("fileBadges.fullContext"),
        native: t("fileBadges.native"),
        unsupported: t("fileBadges.unsupported"),
        skipped: t("fileBadges.skipped"),
        file: t("fileBadges.file"),
        descriptions: {
          directRead: t("fileBadges.descriptions.directRead"),
          budget: t("fileBadges.descriptions.budget"),
          retrieval: t("fileBadges.descriptions.retrieval"),
          fullContext: t("fileBadges.descriptions.fullContext"),
          native: t("fileBadges.descriptions.native"),
          unsupported: t("fileBadges.descriptions.unsupported"),
          skipped: t("fileBadges.descriptions.skipped"),
          file: t("fileBadges.descriptions.file"),
        },
      },
      rag: {
        sourceFallback: (fileID: string) => t("rag.sourceFallback", { fileID }),
        imageMatch: t("rag.imageMatch"),
        chunksShort: (count: number, scorePercent: number) => t("rag.chunksShort", { count, scorePercent }),
        chunksTotal: (count: number) => t("rag.chunksTotal", { count }),
        retrievalSources: t("rag.retrievalSources"),
        matchedContents: (count: number) => t("rag.matchedContents", { count }),
        matchSummary: (count: number, sharePercent: number, scorePercent: number) =>
          t("rag.matchSummary", { count, sharePercent, scorePercent }),
        summary: (count: number) => t("rag.summary", { count }),
        completed: (fileCount: number, chunkCount: number) => t("rag.completed", { fileCount, chunkCount }),
        incompleteWithFullText: t("rag.incompleteWithFullText"),
        incompleteNoFullText: t("rag.incompleteNoFullText"),
        emptyWithFullText: t("rag.emptyWithFullText"),
        emptyNoFullText: t("rag.emptyNoFullText"),
        lowScoreWithFullText: t("rag.lowScoreWithFullText"),
        lowScoreNoFullText: t("rag.lowScoreNoFullText"),
        skippedFallback: t("rag.skippedFallback"),
      },
      fileContext: {
        includedSummary: (count: number) => t("fileContext.includedSummary", { count }),
        includedDetail: (count: number) => t("fileContext.includedDetail", { count }),
        skipped: (count: number) => t("fileContext.skipped", { count }),
        ready: (counts: string) => t("fileContext.ready", { counts }),
        separator: t("fileContext.separator"),
      },
      tool: {
        status: {
          calling: t("tool.status.calling"),
          completed: t("tool.status.completed"),
          reused: t("tool.status.reused"),
          failed: t("tool.status.failed"),
          incomplete: t("tool.status.incomplete"),
        },
        names: {
          webSearch: t("tool.names.webSearch"),
          webRead: t("tool.names.webRead"),
          codeInterpreter: t("tool.names.codeInterpreter"),
          imageGeneration: t("tool.names.imageGeneration"),
          shell: t("tool.names.shell"),
          generic: t("tool.names.generic"),
          activity: t("tool.names.activity"),
        },
        progress: (name, state) => t(`tool.progress.${name}.${state}`),
        detail: {
          nameLabel: t("tool.detail.nameLabel"),
          request: t("tool.detail.request"),
          response: t("tool.detail.response"),
          error: t("tool.detail.error"),
          argumentsTitle: t("tool.detail.argumentsTitle"),
          resultTitle: t("tool.detail.resultTitle"),
          queries: t("tool.detail.queries"),
          siteCount: (count) => t("tool.detail.siteCount", { count }),
          moreSites: (count) => t("tool.detail.moreSites", { count }),
          lessSites: t("tool.detail.lessSites"),
          pageContent: t("tool.detail.pageContent"),
          prompt: t("tool.detail.prompt"),
          targetModel: t("tool.detail.targetModel"),
          wrap: t("tool.detail.wrap"),
          unwrap: t("tool.detail.unwrap"),
          expandText: t("tool.detail.expandText"),
          collapseText: t("tool.detail.collapseText"),
          copy: t("tool.detail.copy"),
          copied: t("tool.detail.copied"),
          copyFailed: t("tool.detail.copyFailed"),
          sourceFallback: (index: number) => t("tool.detail.sourceFallback", { index }),
          generatedImageAlt: (index: number) => t("tool.detail.generatedImageAlt", { index }),
          sourceCount: (count: number) => t("tool.detail.sourceCount", { count }),
          groundingSupportCount: (count: number) => t("tool.detail.groundingSupportCount", { count }),
          exitCode: (code: number) => t("tool.detail.exitCode", { code }),
        },
      },
      think: {
        rowActive: t("think.rowActive"),
        rowDone: t("think.rowDone"),
        duration: (seconds: string) => t("think.duration", { seconds }),
      },
      run: {
        titleActive: t("run.titleActive"),
        titleDone: t("run.titleDone"),
        toolCalls: (count: number) => t("run.toolCalls", { count }),
        thinkRounds: (count: number) => t("run.thinkRounds", { count }),
        duration: (duration: string) => t("run.duration", { duration }),
        labelSeparator: t("run.labelSeparator"),
        detailLoading: t("run.detailLoading"),
        detailFailed: t("run.detailFailed"),
        detailRetry: t("run.detailRetry"),
      },
      promptTrace: {
        modes: {
          stateful: t("promptTrace.modes.stateful"),
          fullRetry: t("promptTrace.modes.fullRetry"),
          full: t("promptTrace.modes.full"),
        },
        reasons: {
          missingStoredFingerprint: t("promptTrace.reasons.missingStoredFingerprint"),
          missingCurrentFingerprint: t("promptTrace.reasons.missingCurrentFingerprint"),
          fingerprintMismatch: t("promptTrace.reasons.fingerprintMismatch"),
          previousRejected: t("promptTrace.reasons.previousRejected"),
        },
        sentSummary: (mode: string, sent: number, full: number, tokens: number) =>
          t("promptTrace.sentSummary", { mode, sent, full, tokens }),
        savedHistory: (messages: number, tokens: number) => t("promptTrace.savedHistory", { messages, tokens }),
        cacheableBlocks: (count: number) => t("promptTrace.cacheableBlocks", { count }),
        historicalEvidence: (count: number) => t("promptTrace.historicalEvidence", { count }),
        dynamicSources: (count: number) => t("promptTrace.dynamicSources", { count }),
        listSeparator: t("promptTrace.listSeparator"),
        extraSummary: (items: string) => t("promptTrace.extraSummary", { items }),
        reasonLine: (reason: string) => t("promptTrace.reasonLine", { reason }),
        preparedSummary: (tokens: number) => t("promptTrace.preparedSummary", { tokens }),
        statefulSummary: (messages: number) => t("promptTrace.statefulSummary", { messages }),
      },
      stages: {
        contextPlanning: t("stages.contextPlanning"),
        contentRetrieval: t("stages.contentRetrieval"),
        fileContext: t("stages.fileContext"),
        contextCompaction: t("stages.contextCompaction"),
        skillContext: t("stages.skillContext"),
        requestResult: t("stages.requestResult"),
        upstreamRequestTriggered: t("stages.upstreamRequestTriggered"),
      },
      process: {
        titleActive: t("process.titleActive"),
        titleDone: t("process.titleDone"),
      },
      compaction: {
        summary: (fromTurn: number, toTurn: number) => t("compaction.summary", { fromTurn, toTurn }),
        detail: t("compaction.detail"),
        range: (fromTurn: number, toTurn: number) => t("compaction.range", { fromTurn, toTurn }),
        tokens: (sourceTokens: number, summaryTokens: number) => t("compaction.tokens", { sourceTokens, summaryTokens }),
        pending: t("compaction.pending"),
        failed: t("compaction.failed"),
      },
    }),
    [t],
  );
}
