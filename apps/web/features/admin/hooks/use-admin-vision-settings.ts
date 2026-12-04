import * as React from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { listAdminLLMModels } from "@/features/admin/api/llm";
import type { AdminLLMModelDTO } from "@/features/admin/api/llm-types";
import { listAdminSettingsByNamespace, patchAdminSettings } from "@/features/admin/api/settings";
import { listAllAdminPages } from "@/features/admin/api/shared";
import { modelInputModalitiesOverride } from "@/features/admin/model/model-input-modalities";
import { resolveAdminErrorMessage } from "@/features/admin/utils/admin-error";
import type { SettingItem } from "@/shared/api/settings-types";
import { resolveAccessToken } from "@/shared/auth/resolve-access-token";

const NAMESPACE = "chat";
const DEFAULTS = {
  vision_inspect_enabled: "false",
  vision_inspect_model: "",
  vision_suggestions_enabled: "true",
  vision_questions_enabled: "true",
  vision_question_bank_enabled: "false",
};

export type VisionSettingKey = keyof typeof DEFAULTS;
type VisionSettings = Record<VisionSettingKey, string>;
// Type assertion: DEFAULTS is a fixed object literal with only vision setting keys.
const SETTING_KEYS = Object.keys(DEFAULTS) as VisionSettingKey[];

type VisionModel = AdminLLMModelDTO & { inputModalities?: string[]; outputModalities?: string[] };

function supportsVisionInspection(model: VisionModel): boolean {
  const inputs = model.inputModalities ?? modelInputModalitiesOverride(model.capabilitiesJSON);
  const outputs = model.outputModalities;
  // For chat models outside the catalog, the chat kind declares text output.
  return inputs?.includes("image") === true && (!outputs?.length || outputs.includes("text"));
}

function readSettings(items: SettingItem[] = []): VisionSettings {
  const values = { ...DEFAULTS };
  for (const key of SETTING_KEYS) {
    const item = items.find((item) => item.key === key);
    if (item) values[key] = item.value.trim();
  }
  return values;
}

type LoadedSettings = {
  saved: VisionSettings;
  draft: VisionSettings;
  models: AdminLLMModelDTO[];
};

export function useAdminVisionSettings() {
  const t = useTranslations("adminVision");
  const tErrors = useTranslations("common.errors");
  const [state, setState] = React.useState<LoadedSettings | null>(null);
  const [loadError, setLoadError] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const changedKeys = state ? SETTING_KEYS.filter((key) => state.draft[key] !== state.saved[key]) : [];

  const load = React.useCallback(async () => {
    setLoadError("");
    try {
      const token = await resolveAccessToken();
      if (!token) {
        setLoadError(tErrors("sessionExpired"));
        return;
      }
      const [items, models] = await Promise.all([
        listAdminSettingsByNamespace(token, NAMESPACE),
        listAllAdminPages((options) =>
          listAdminLLMModels(token, { ...options, onlyActive: true, sort: "sortOrder_asc" }),
        ),
      ]);
      const saved = readSettings(items);
      setState({ saved, draft: saved, models: models.filter(supportsVisionInspection) });
    } catch (error) {
      setLoadError(resolveAdminErrorMessage(error, t("loadFailed")));
    }
  }, [t, tErrors]);

  React.useEffect(() => {
    void load();
  }, [load]);

  function setValue(key: VisionSettingKey, value: string) {
    setState((current) => current ? { ...current, draft: { ...current.draft, [key]: value } } : current);
  }

  async function save() {
    if (!state || saving) return;
    const items = changedKeys.map((key) => ({
      namespace: NAMESPACE,
      key,
      value: state.draft[key],
    }));
    if (!items.length) return;
    setSaving(true);
    try {
      const token = await resolveAccessToken();
      if (!token) {
        toast.error(tErrors("sessionExpired"));
        return;
      }
      const grouped = await patchAdminSettings(token, { items });
      const saved = readSettings(grouped[NAMESPACE]);
      setState({ ...state, saved, draft: saved });
      toast.success(t("saved"));
    } catch (error) {
      toast.error(t("saveFailed"), { description: resolveAdminErrorMessage(error) });
    } finally {
      setSaving(false);
    }
  }

  return { state, load, loadError, setValue, save, saving, changedKeys };
}
