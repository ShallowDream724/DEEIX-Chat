import { useTranslations } from "next-intl";
import * as React from "react";
import { toast } from "sonner";

import { useLocalizedErrorMessage } from "@/i18n/use-localized-error";
import { listBillingUsage } from "@/shared/api/billing";
import type { BillingUsageLedgerDTO } from "@/shared/api/billing-types";

/**
 * Paginated usage ledger for the subscription page. Filter and page-size
 * changes jump back to page 1; every change reloads through one effect.
 */
export function useSettingsBillingUsageLog(accessToken: string) {
  const t = useTranslations("settings.subscriptionPage");
  const resolveErrorMessage = useLocalizedErrorMessage();
  const [usageLedgers, setUsageLedgers] = React.useState<BillingUsageLedgerDTO[]>([]);
  const [usageTotal, setUsageTotal] = React.useState(0);
  const [usagePage, setUsagePage] = React.useState(1);
  const [usagePageSize, setUsagePageSize] = React.useState(25);
  const [usageQuery, setUsageQuery] = React.useState("");
  const [usageStatus, setUsageStatus] = React.useState("");
  const [usageSource, setUsageSource] = React.useState("");
  const [usageOperation, setUsageOperation] = React.useState("");
  const [usageSort, setUsageSort] = React.useState("newest");
  const [usageLoading, setUsageLoading] = React.useState(true);
  const [refreshVersion, setRefreshVersion] = React.useState(0);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setUsageLoading(true);
    void listBillingUsage(accessToken, {
      page: usagePage, pageSize: usagePageSize, query: usageQuery, status: usageStatus, sort: usageSort,
      source: usageSource, operation: usageOperation, signal,
    }).then((usage) => {
      if (signal.aborted) return;
      setUsageLedgers(usage.results ?? []);
      setUsageTotal(usage.total ?? 0);
    }).catch((error) => {
      if (signal.aborted) return;
      setUsageLedgers([]);
      setUsageTotal(0);
      toast.error(t("toasts.usageLogLoadFailed"), { description: resolveErrorMessage(error, t("toasts.retryLater")) });
    }).finally(() => {
      if (!signal.aborted) setUsageLoading(false);
    });
    return () => controller.abort();
  }, [accessToken, resolveErrorMessage, t, refreshVersion, usageOperation, usagePage, usagePageSize, usageQuery, usageSort, usageSource, usageStatus]);

  const changeQuery = React.useCallback((value: string) => {
    setUsageQuery(value);
    setUsagePage(1);
  }, []);
  const changeStatus = React.useCallback((value: string) => {
    setUsageStatus(value);
    setUsagePage(1);
  }, []);
  const changeSource = React.useCallback((value: string) => {
    if (value === usageSource) return;
    setUsageSource(value);
    setUsageOperation("");
    setUsagePage(1);
  }, [usageSource]);
  const changeOperation = React.useCallback((value: string) => {
    setUsageOperation(value);
    setUsagePage(1);
  }, []);
  const changeSort = React.useCallback((value: string) => {
    setUsageSort(value);
    setUsagePage(1);
  }, []);
  const changePageSize = React.useCallback((nextPageSize: number) => {
    setUsagePageSize(nextPageSize);
    setUsagePage(1);
  }, []);
  const refresh = React.useCallback(() => setRefreshVersion((value) => value + 1), []);

  return {
    items: usageLedgers,
    total: usageTotal,
    loading: usageLoading,
    page: usagePage,
    pageSize: usagePageSize,
    query: usageQuery,
    status: usageStatus,
    source: usageSource,
    operation: usageOperation,
    sort: usageSort,
    setPage: setUsagePage,
    changeQuery,
    changeStatus,
    changeSource,
    changeOperation,
    changeSort,
    changePageSize,
    refresh,
  };
}
