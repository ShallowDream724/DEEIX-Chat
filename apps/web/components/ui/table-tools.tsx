"use client";

import * as React from "react";
import {
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Funnel,
  ListChecks,
  RefreshCw,
  Search,
  SquareCheck,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

export type TableToolbarOption = {
  label: string;
  value: string;
};

type TableToolbarSelectFilter = {
  key: string;
  label: string;
  value: string;
  options: TableToolbarOption[];
  onValueChange: (value: string) => void;
};

type TableToolbarCustomFilter = {
  key: string;
  label: string;
  active: boolean;
  content: React.ReactNode;
};

export type TableToolbarFilter = TableToolbarSelectFilter | TableToolbarCustomFilter;

const ALL_FILTER_VALUE = "__table_toolbar_all__";
const DEFAULT_QUERY_DEBOUNCE_MS = 250;

export type TableToolbarSort = {
  value: string;
  defaultValue?: string;
  options: TableToolbarOption[];
  onValueChange: (value: string) => void;
};

type TableCommand = {
  key: string;
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  iconOnly?: boolean;
};

type TableBatch = {
  active: boolean;
  onToggle: () => void;
  count: number;
  disabled?: boolean;
  content?: React.ReactNode;
  commands?: TableCommand[];
};

export type TableToolbarProps = {
  heading?: string;
  query: string;
  onQueryChange: (value: string) => void;
  queryDebounceMs?: number;
  queryPlaceholder?: string;
  filters?: TableToolbarFilter[];
  sort?: TableToolbarSort;
  actions: {
    primary?: TableCommand;
    secondary?: TableCommand[];
    refresh: { onClick: () => void; disabled?: boolean; busy?: boolean; label?: string };
    batch?: TableBatch;
  };
  loading?: boolean;
  className?: string;
};

export function useTableBatchMode(clearSelection: () => void) {
  const [active, setActive] = React.useState(false);
  return {
    active,
    onToggle: () => {
      if (active) clearSelection();
      setActive(!active);
    },
  };
}

function isCustomFilter(filter: TableToolbarFilter): filter is TableToolbarCustomFilter {
  return "content" in filter;
}

function useCommittedQueryDraft({
  value,
  onValueChange,
  debounceMs,
}: {
  value: string;
  onValueChange: (value: string) => void;
  debounceMs: number;
}) {
  const [draft, setDraft] = React.useState(value);
  const commitTimerRef = React.useRef<number | null>(null);

  const clearCommitTimer = React.useCallback(() => {
    if (commitTimerRef.current === null) {
      return;
    }

    window.clearTimeout(commitTimerRef.current);
    commitTimerRef.current = null;
  }, []);

  React.useEffect(() => {
    clearCommitTimer();
    setDraft(value);
  }, [clearCommitTimer, value]);

  React.useEffect(() => {
    return () => {
      clearCommitTimer();
    };
  }, [clearCommitTimer]);

  const commit = React.useCallback(
    (nextValue: string, immediate = false) => {
      clearCommitTimer();

      if (immediate || debounceMs <= 0) {
        onValueChange(nextValue);
        return;
      }

      commitTimerRef.current = window.setTimeout(() => {
        commitTimerRef.current = null;
        onValueChange(nextValue);
      }, debounceMs);
    },
    [clearCommitTimer, debounceMs, onValueChange],
  );

  const update = React.useCallback(
    (nextValue: string) => {
      setDraft(nextValue);
      commit(nextValue);
    },
    [commit],
  );

  const clear = React.useCallback(() => {
    setDraft("");
    commit("", true);
  }, [commit]);

  return { clear, draft, update };
}

function SelectFilterControl({
  filter,
  disabled,
}: {
  filter: TableToolbarSelectFilter;
  disabled: boolean;
}) {
  return (
    <Select
      value={filter.value.trim() || ALL_FILTER_VALUE}
      disabled={disabled}
      onValueChange={(value) => filter.onValueChange(value === ALL_FILTER_VALUE ? "" : value)}
    >
      <SelectTrigger size="xs" aria-label={filter.label} className="h-7 px-2 text-[11px] text-muted-foreground">
        <SelectValue />
      </SelectTrigger>
      <SelectContent
        position="popper"
        align="start"
        className="z-[100]"
        viewportClassName="max-h-[220px]"
      >
        {filter.options.map((option) => (
          <SelectItem
            key={`${filter.key}:${option.value || ALL_FILTER_VALUE}`}
            value={option.value || ALL_FILTER_VALUE}
            className="text-[11px]"
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ToolbarButton({
  className,
  variant = "ghost",
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      variant={variant}
      className={cn(
        "relative h-8 gap-1.5 rounded-[6px] px-2 text-xs shadow-none has-[>svg]:px-2 [&_svg]:size-3.5 [&_svg]:stroke-[1.5]",
        variant !== "default" && "text-muted-foreground hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

function ToolbarCount({ count }: { count: number }) {
  return (
    <span aria-hidden="true" className="absolute -top-1 -right-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-foreground px-0.5 text-[9px] leading-none text-background tabular-nums ring-2 ring-background">
      {count > 99 ? "99+" : count}
    </span>
  );
}

function ToolbarCommand({ command, primary }: { command: TableCommand; primary?: boolean }) {
  return (
    <ToolbarButton
      variant={primary ? "default" : "ghost"}
      className={command.iconOnly ? "size-8" : undefined}
      aria-label={command.label}
      title={command.iconOnly ? command.label : undefined}
      aria-busy={command.busy || undefined}
      disabled={command.disabled || command.busy}
      onClick={command.onClick}
    >
      {command.icon ? <span aria-hidden="true" className={cn("shrink-0", command.busy && "motion-safe:animate-spin")}>{command.icon}</span> : null}
      {!command.iconOnly ? command.label : null}
    </ToolbarButton>
  );
}

function BatchCommands({ batch, disabled }: { batch: TableBatch; disabled: boolean }) {
  const t = useTranslations("common.table");
  const summary = t("selectedItems", { count: batch.count });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <ToolbarButton variant="outline" className="size-8" disabled={disabled} aria-label={`${t("bulk")} · ${summary}`} title={t("bulk")}>
          <ListChecks aria-hidden="true" />
          <ToolbarCount count={batch.count} />
        </ToolbarButton>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[min(420px,calc(100dvh-96px))] w-[240px] space-y-1 overflow-y-auto rounded-[8px] p-2">
        <p className="flex h-7 items-center px-2 text-[11px] text-muted-foreground">{summary}</p>
        {batch.content}
        {batch.commands?.map((action) => (
          <Button
            key={action.key}
            type="button"
            size="sm"
            variant="ghost"
            onClick={action.onClick}
            disabled={disabled || action.disabled}
            className="h-7 w-full justify-start px-2 text-[11px] text-destructive hover:bg-destructive/10 [&_svg]:size-3.5 [&_svg]:stroke-[1.5]"
          >
            {action.icon}
            <span className="truncate">{action.label}</span>
          </Button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export function TableToolbar({
  heading,
  query,
  onQueryChange,
  queryDebounceMs = DEFAULT_QUERY_DEBOUNCE_MS,
  queryPlaceholder,
  filters = [],
  sort,
  actions: { primary, secondary = [], refresh, batch },
  loading = false,
  className,
}: TableToolbarProps) {
  const t = useTranslations("common.table");
  const queryDraft = useCommittedQueryDraft({
    value: query,
    onValueChange: onQueryChange,
    debounceMs: queryDebounceMs,
  });
  const activeFilterCount = filters.filter((filter) => (isCustomFilter(filter) ? filter.active : filter.value.trim() !== "")).length;
  const activeSort = sort?.options.find((option) => option.value === sort.value);
  const showSortCount = activeSort && activeSort.value !== (sort?.defaultValue ?? sort?.options[0]?.value);
  const refreshLabel = refresh.label ?? t("refresh");
  const refreshDisabled = refresh.disabled ?? loading;
  const refreshBusy = refresh.busy ?? loading;
  const batchLabel = t("batchSelect");
  const batchDisabled = batch?.disabled ?? loading;

  return (
    <section className={cn("@container/table-toolbar min-w-0", className)}>
      {heading ? <h3 className="mb-2 text-sm font-semibold">{heading}</h3> : null}
      <div className="flex min-h-8 items-center gap-1.5">
        <div className="relative min-w-0 flex-1 @min-[680px]/table-toolbar:max-w-[320px]">
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 stroke-[1.5] text-muted-foreground" />
          <Input
            aria-label={queryPlaceholder ?? t("search")}
            value={queryDraft.draft}
            placeholder={queryPlaceholder ?? t("searchPlaceholder")}
            onChange={(event) => queryDraft.update(event.target.value)}
            className={cn("h-8 rounded-[6px] bg-background pl-8 text-xs text-ellipsis", queryDraft.draft && "pr-7")}
          />
          {queryDraft.draft ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={t("clearSearch")}
              className="absolute top-1 right-0.5 text-muted-foreground [&_svg]:size-3"
              onClick={queryDraft.clear}
            >
              <X aria-hidden="true" />
            </Button>
          ) : null}
        </div>

        {filters.length ? (
          <Popover>
            <PopoverTrigger asChild>
              <ToolbarButton variant="outline" className="w-8 @min-[680px]/table-toolbar:w-auto" disabled={loading}
                aria-label={activeFilterCount ? `${t("filter")} (${activeFilterCount})` : t("filter")} title={t("filter")}>
                <Funnel aria-hidden="true" className="size-3.5" />
                <span className="hidden @min-[680px]/table-toolbar:inline">{t("filter")}</span>
                {activeFilterCount ? <ToolbarCount count={activeFilterCount} /> : null}
              </ToolbarButton>
            </PopoverTrigger>
            <PopoverContent align="start" className="max-h-[min(420px,calc(100dvh-96px))] w-[240px] overflow-y-auto rounded-[8px] p-2">
              <div className="space-y-2">
                {filters.map((filter) => (
                  <div key={filter.key} className="space-y-1">
                    <p className="px-1 text-[10px] text-muted-foreground">{filter.label}</p>

                    {isCustomFilter(filter) ? (
                      filter.content
                    ) : (
                      <SelectFilterControl filter={filter} disabled={loading} />
                    )}
                  </div>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        ) : null}

        {sort ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <ToolbarButton variant="outline" className="w-8 @min-[680px]/table-toolbar:w-auto" disabled={loading}
                aria-label={activeSort ? `${t("sort")} · ${activeSort.label}` : t("sort")} title={t("sort")}>
                <ArrowDownUp aria-hidden="true" className="size-3.5" />
                <span className="hidden @min-[680px]/table-toolbar:inline">{t("sort")}</span>
                {showSortCount ? <ToolbarCount count={1} /> : null}
              </ToolbarButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-w-[calc(100vw-2rem)] rounded-[8px]">
              <DropdownMenuRadioGroup value={sort.value} onValueChange={sort.onValueChange}>
                {sort.options.map((option) => (
                  <DropdownMenuRadioItem key={option.value} value={option.value} className="min-h-7 whitespace-normal">
                    {option.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <div className="hidden items-center gap-1.5 @min-[680px]/table-toolbar:flex">
            <ToolbarCommand command={{
              key: "refresh",
              label: refreshLabel,
              icon: <RefreshCw />,
              iconOnly: true,
              disabled: refreshDisabled,
              busy: refreshBusy,
              onClick: refresh.onClick,
            }} />
            {batch ? (
              <ToolbarButton className="size-8" aria-pressed={batch.active} aria-label={batchLabel}
                title={batchLabel} disabled={batchDisabled} onClick={batch.onToggle}>
                <SquareCheck aria-hidden="true" />
              </ToolbarButton>
            ) : null}
          </div>
          {batch?.active && batch.count > 0 ? <BatchCommands batch={batch} disabled={batchDisabled} /> : null}
          {secondary.length > 0 ? (
            <div className="hidden items-center gap-1.5 @min-[680px]/table-toolbar:flex">
              {secondary.map((command) => <ToolbarCommand key={command.key} command={command} />)}
            </div>
          ) : null}
          <div className="@min-[680px]/table-toolbar:hidden">
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <ToolbarButton
                  variant="outline"
                  className="size-8"
                  aria-label={t("moreActions")}
                  title={t("moreActions")}
                >
                  <Ellipsis aria-hidden="true" />
                </ToolbarButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-w-[calc(100vw-2rem)] rounded-[8px]">
                {secondary.map((command) => (
                  <DropdownMenuItem key={command.key} className="min-h-7 whitespace-normal" onSelect={command.onClick} disabled={command.disabled || command.busy}>
                    {command.icon}
                    {command.label}
                  </DropdownMenuItem>
                ))}
                {batch ? (
                  <DropdownMenuCheckboxItem
                    checked={batch.active}
                    disabled={batchDisabled}
                    onCheckedChange={batch.onToggle}
                  >
                    {batchLabel}
                  </DropdownMenuCheckboxItem>
                ) : null}
                <DropdownMenuItem onSelect={refresh.onClick} disabled={refreshDisabled || refreshBusy}>
                  <RefreshCw className={cn("size-3.5", refreshBusy && "motion-safe:animate-spin")} />
                  {refreshLabel}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {primary ? <ToolbarCommand command={primary} primary /> : null}
        </div>
      </div>
    </section>
  );
}

export type TablePaginationProps = {
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  pageSizeOptions?: readonly number[];
  showPageSize?: boolean;
  summary?: React.ReactNode;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  loading?: boolean;
  className?: string;
};

export function TablePagination({
  total,
  page,
  pageCount,
  pageSize,
  pageSizeOptions = [25, 50, 100, 200, 500, 1000],
  showPageSize = true,
  summary,
  onPageChange,
  onPageSizeChange,
  loading = false,
  className,
}: TablePaginationProps) {
  const t = useTranslations("common.table");
  const normalizedPageCount = Math.max(1, pageCount);

  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-1.5 px-0.5 text-xs font-normal text-muted-foreground", className)}>
      <p>
        {summary ?? t("pagination", { total, page: Math.min(page, normalizedPageCount), pageCount: normalizedPageCount })}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="h-5 w-5 text-muted-foreground shadow-none hover:bg-muted hover:text-foreground"
          onClick={() => onPageChange(Math.max(1, page - 1))}
          disabled={loading || page <= 1}
          aria-label={t("previousPage")}
          title={t("previousPage")}
        >
          <ChevronLeft className="size-4 stroke-1" />
        </Button>

        {showPageSize ? (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-5 px-1.5 text-xs font-normal text-muted-foreground shadow-none hover:bg-muted hover:text-foreground"
                disabled={loading}
              >
                <span>{t("pageSize", { size: pageSize })}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[88px] min-w-[88px] space-y-0.5 p-1">
              {pageSizeOptions.map((value) => (
                <DropdownMenuItem
                  key={value}
                  disabled={loading}
                  onSelect={() => onPageSizeChange(value)}
                  className={cn("h-6 justify-end px-2 py-0 text-xs font-normal text-muted-foreground focus:bg-muted focus:text-foreground", value === pageSize && "bg-muted/60 text-foreground")}
                >
                  <span className="inline-flex w-full items-center justify-end tabular-nums">
                    <span>{t("pageSize", { size: value })}</span>
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}

        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="h-5 w-5 text-muted-foreground shadow-none hover:bg-muted hover:text-foreground"
          onClick={() => onPageChange(Math.min(normalizedPageCount, page + 1))}
          disabled={loading || page >= normalizedPageCount}
          aria-label={t("nextPage")}
          title={t("nextPage")}
        >
          <ChevronRight className="size-4 stroke-1" />
        </Button>
      </div>
    </div>
  );
}
