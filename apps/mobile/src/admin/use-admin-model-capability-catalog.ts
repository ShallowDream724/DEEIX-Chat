import type {
  ModelCatalogResolveResponse, ModelCatalogStatusResponse, OpenRouterOfficialPricingDataResponse,
} from '@deeix/api-contract';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SessionHost } from '../session/host';
import { settingRequest, useSettingsResource } from '../settings/api';
import { useSettingsText } from '../settings/controls';
import { isContextWindow } from './admin-model-capability-data';

const modelsDevPath = '/admin/llm/model-catalog';
const openRouterPath = '/admin/billing/official-pricing/openrouter';

function openRouterWindow(catalog: OpenRouterOfficialPricingDataResponse | undefined, name: string, vendor: string) {
  if (!catalog || !name) return undefined;
  const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();
  const model = normalize(name);
  const leaf = (value: string) => value.split('/').at(-1) ?? '';
  const identifiers = (item: OpenRouterOfficialPricingDataResponse['items'][number]) => [normalize(item.id), normalize(item.canonicalSlug)];
  const exact = catalog.items.filter((item) => identifiers(item).includes(model));
  const matches = exact.length ? exact : catalog.items.filter((item) =>
    identifiers(item).some((id) => leaf(id) === leaf(model)) || normalize(item.name) === model);
  const provider = normalize(vendor);
  const aliases: Record<string, string[]> = { meta: ['meta-llama'], moonshot: ['moonshotai'], xai: ['x-ai'], zhipu: ['thudm', 'z-ai'] };
  const providers = new Set([provider, ...(aliases[provider] ?? []), ...(model.includes('/') ? [model.split('/')[0]] : [])]);
  const scoped = matches.length > 1 ? matches.filter((item) => identifiers(item).some((id) => providers.has(id.split('/')[0]))) : matches;
  return scoped.length === 1 && isContextWindow(scoped[0].contextLength) ? scoped[0].contextLength : undefined;
}

export function useAdminModelCapabilityCatalog(session: SessionHost, name: string, vendor: string, protocols: string[], capabilitiesJSON: string) {
  const t = useSettingsText();
  const protocolKey = protocols.join('\n');
  const identity = JSON.stringify([name, vendor, protocolKey]);
  const [revision, setRevision] = useState(0);
  const [resolved, setResolved] = useState<{ identity: string; data?: ModelCatalogResolveResponse }>();
  const [syncedOpenRouter, setSyncedOpenRouter] = useState<OpenRouterOfficialPricingDataResponse>();
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const [syncing, setSyncing] = useState(false);
  const syncPending = useRef(false);

  useEffect(() => {
    if (!name) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void settingRequest<ModelCatalogResolveResponse>(session, modelsDevPath + '/resolve', 'POST', {
        name, vendor, protocols: protocolKey ? protocolKey.split('\n') : [], capabilitiesJSON,
      }, controller.signal).then(
        (data) => { if (!controller.signal.aborted) setResolved({ identity, data }); },
        () => { if (!controller.signal.aborted) setResolved({ identity }); },
      );
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [session, identity, name, vendor, protocolKey, capabilitiesJSON, revision]);

  const result = resolved?.identity === identity ? resolved.data : undefined;
  const loadFallback = useCallback((signal: AbortSignal) =>
    settingRequest<{ key: string; value: string }[]>(session, '/admin/settings/chat', 'GET', undefined, signal), [session]);
  const loadOpenRouter = useCallback((signal: AbortSignal) =>
    settingRequest<OpenRouterOfficialPricingDataResponse>(session, openRouterPath, 'GET', undefined, signal), [session]);
  const settings = useSettingsResource(loadFallback);
  const openRouter = useSettingsResource(loadOpenRouter, resolved?.identity === identity && !isContextWindow(result?.contextWindow) && !syncedOpenRouter);
  const openRouterContext = useMemo(() => openRouterWindow(syncedOpenRouter ?? openRouter.value, name, vendor),
    [syncedOpenRouter, openRouter.value, name, vendor]);
  const fallback = Number(settings.value?.find((item) => item.key === 'context_window_fallback_tokens')?.value);

  async function sync() {
    if (syncPending.current) return;
    syncPending.current = true;
    setSyncing(true);
    setFeedback(undefined);
    try {
      const [modelsDev, router] = await Promise.allSettled([
        settingRequest<ModelCatalogStatusResponse>(session, modelsDevPath + '/refresh', 'POST', {}),
        settingRequest<OpenRouterOfficialPricingDataResponse>(session, openRouterPath + '?refresh=true'),
      ]);
      const modelsDevOK = modelsDev.status === 'fulfilled' && !modelsDev.value.lastError;
      const routerOK = router.status === 'fulfilled' && !router.value.stale;
      if (router.status === 'fulfilled') setSyncedOpenRouter(router.value);
      setRevision((value) => value + 1);
      const sources = [!modelsDevOK && 'models.dev', !routerOK && 'OpenRouter'].filter(Boolean).join(' · ');
      setFeedback(modelsDevOK && routerOK
        ? { text: t('模型目录已同步', 'Model catalogs synced'), error: false }
        : { text: modelsDevOK || routerOK ? t(`部分同步失败（${sources}）`, `Partial sync failed (${sources})`)
          : t(`同步失败（${sources}）`, `Sync failed (${sources})`), error: true });
    } finally {
      syncPending.current = false;
      setSyncing(false);
    }
  }

  return {
    result, openRouterContext,
    fallback: isContextWindow(fallback) ? fallback : 128_000, syncing, sync, feedback,
  };
}
