"use client";

import { ArrowUpRight, ChevronDown } from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";

import type { ProcessTraceLabels } from "@/features/chat/hooks/use-chat-trace-labels";
import { toolSearchIconLimit, toolSearchSiteLabel, toolSearchSiteRowLimit, type ToolSearchSite } from "@/features/chat/model/tool-result-presentation";
import { cn } from "@/lib/utils";

function useContainerWidth(parent = false) {
  const [host, ref] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = parent ? host?.parentElement : host;
    if (!element) return;
    const resize = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    resize.observe(element);
    return () => resize.disconnect();
  }, [host, parent]);
  return { ref, width, host };
}

export function ToolSearchSiteIcons({ sites, onLoad }: { sites: ToolSearchSite[]; onLoad: (url: string) => void }) {
  const { ref, width } = useContainerWidth(true);
  const [ready, setReady] = useState<string[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const candidates = sites.flatMap((site) => site.iconURL ? [{ key: `${site.hostname}:${site.iconURL}`, url: site.iconURL }] : [])
    .filter(({ key }) => !failed.includes(key)).slice(0, toolSearchIconLimit(width || 300));
  if (!candidates.length) return null;
  const appended = ready.flatMap((key) => candidates.find((candidate) => candidate.key === key) ?? []);
  const pending = candidates.filter(({ key }) => !ready.includes(key));
  return <span ref={ref} className="relative inline-flex shrink-0 items-center gap-0.5" aria-hidden>
    {[...appended, ...pending].map(({ key, url }) => (
      <img key={key} alt="" src={url} referrerPolicy="no-referrer" decoding="async"
        className={cn("size-3.5 rounded-[3px]", !ready.includes(key) && "pointer-events-none absolute opacity-0")}
        onLoad={() => { setReady((current) => current.includes(key) ? current : [...current, key]); onLoad(url); }}
        onError={() => setFailed((current) => current.includes(key) ? current : [...current, key])} />
    ))}
  </span>;
}

export function ToolSearchSites({ sites, labels, readyIcons }: { sites: ToolSearchSite[]; labels: ProcessTraceLabels; readyIcons: string[] }) {
  const { ref, width, host } = useContainerWidth();
  const [all, setAll] = useState(false);
  const [selected, setSelected] = useState("");
  const [cutoff, setCutoff] = useState<{ height: number; count: number }>();
  const rowLimit = toolSearchSiteRowLimit(width);
  useLayoutEffect(() => {
    if (!host) return;
    const tops = Array.from(host.children).flatMap((child) => child instanceof HTMLElement ? [child.offsetTop] : []);
    const hiddenTop = [...new Set(tops)][rowLimit];
    const count = hiddenTop === undefined ? tops.length : tops.indexOf(hiddenTop);
    const height = hiddenTop === undefined ? 0 : hiddenTop - 6;
    setCutoff((current) => current?.height === height && current.count === count ? current : { height, count });
  }, [host, rowLimit, readyIcons, sites, width]);
  if (!sites.length) return null;
  const limit = cutoff?.count ?? sites.length;
  const selectedSite = (all ? sites : sites.slice(0, limit)).find((site) => site.hostname === selected);
  return <div className="min-w-0 space-y-1.5">
    <div ref={ref} className="relative flex flex-wrap content-start gap-1.5 overflow-hidden" style={all ? undefined : { maxHeight: cutoff?.height || (cutoff ? undefined : rowLimit * 34 - 6) }}>
      {sites.map((site, index) => {
        const hidden = !all && index >= limit;
        const icon = site.iconURL && (site.iconURL.startsWith("data:") || readyIcons.includes(site.iconURL)) ? site.iconURL : undefined;
        const title = toolSearchSiteLabel(site);
        const chip = "inline-flex h-7 min-w-0 max-w-full items-center gap-1 rounded-full border border-border/55 px-2 text-left text-[11px] text-foreground/80 hover:bg-muted/55 focus-visible:ring-2 focus-visible:ring-ring/40 sm:max-w-60";
        const label = <>
          {icon ? <img className="size-3 shrink-0 rounded-[2px]" src={icon} alt="" referrerPolicy="no-referrer" /> : null}
          <span className="min-w-0 truncate">{title}</span>
        </>;
        if (site.sources.length === 1) return <a key={site.hostname} href={site.sources[0].url} target="_blank" rel="noreferrer" title={title}
          className={chip} aria-hidden={hidden || undefined} tabIndex={hidden ? -1 : undefined}>{label}</a>;
        return <button key={site.hostname} type="button" aria-expanded={selected === site.hostname} aria-hidden={hidden || undefined} tabIndex={hidden ? -1 : undefined}
          className={cn(chip, selected === site.hostname && "bg-muted/65")} title={title} onClick={() => setSelected(selected === site.hostname ? "" : site.hostname)}>
          {label}
          <span className="shrink-0 tabular-nums text-muted-foreground">{site.sources.length}</span>
          <ChevronDown className={cn("size-2.5 shrink-0 text-muted-foreground", selected === site.hostname && "rotate-180")} />
        </button>;
      })}
    </div>
    {limit < sites.length ? <button type="button" aria-expanded={all}
      className="rounded-sm px-0.5 py-1 text-[11px] text-muted-foreground hover:text-foreground"
      onClick={() => setAll(!all)}>{all ? labels.tool.detail.lessSites : labels.tool.detail.moreSites(sites.length - limit)}</button> : null}
    {selectedSite ? (
      <ul className="space-y-0.5 border-l border-border/65 pl-2 text-[12px]">
        {selectedSite.sources.map((source) => (
          <li key={source.url}>
            <ToolPageLink url={source.url} title={source.title || articleFallback(source.url, selectedSite.label)} />
          </li>
        ))}
      </ul>
    ) : null}
  </div>;
}

function articleFallback(url: string, hostname: string) {
  const path = new URL(url).pathname.split("/").filter(Boolean).at(-1);
  if (!path) return hostname;
  try { return decodeURIComponent(path).replace(/[-_]+/g, " "); } catch { return hostname; }
}

export function ToolPageLink({ url, title }: { url: string; title: string }) {
  return <a href={url} target="_blank" rel="noreferrer" title={url}
    className="inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-sm leading-5 text-foreground/78 hover:text-foreground hover:underline">
    <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
    <ArrowUpRight className="size-3 shrink-0 text-muted-foreground" />
  </a>;
}
