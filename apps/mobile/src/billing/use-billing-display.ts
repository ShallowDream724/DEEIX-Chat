import { normalizeBillingDisplayCurrency, type BillingDisplayOptions } from "@deeix/core/billing/billing-display";
import { useEffect, useState } from "react";
import { readData } from "../session/host";
import type { MobileSession } from "../session/types";

type PriceDisplay = { id: string; value: BillingDisplayOptions; until: number; pending?: Promise<void> };
const cache = new WeakMap<MobileSession, PriceDisplay>();
const defaultDisplay: BillingDisplayOptions = { currency: "USD" };

export function useBillingDisplay(session: MobileSession | undefined, enabled: boolean) {
  const [, refresh] = useState(0);
  const id = session?.sessionID;
  useEffect(() => {
    if (!session || !id || !enabled) return;
    let account = cache.get(session);
    if (account?.id !== id) {
      account = { id, value: defaultDisplay, until: 0 };
      cache.set(session, account);
    }
    const entry = account;
    if (entry.until > Date.now()) return;
    let active = true;
    entry.pending ??= session.request("/api/v1/billing/config")
      .then(readData<{ config?: { displayCurrency?: string; usdToCNYRate?: number | null } }>)
      .then(({ config }) => {
        entry.value = { currency: normalizeBillingDisplayCurrency(config?.displayCurrency), usdToCnyRate: config?.usdToCNYRate };
        entry.until = Date.now() + 300_000;
      }).catch(() => {}).finally(() => { entry.pending = undefined; });
    void entry.pending.then(() => { if (active) refresh((v) => v + 1); });
    return () => { active = false; };
  }, [session, id, enabled]);
  const current = session && cache.get(session);
  return current && current.id === id ? current.value : defaultDisplay;
}
