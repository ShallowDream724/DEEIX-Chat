import * as React from "react";
import {
  CAMERA_QUICK_ANALYSIS_BUDGET_KEY, formatCameraQuickAnalysisBudget, parseCameraQuickAnalysisBudget,
} from "@deeix/core/billing/camera-quick-analysis-budget";
import { resetCameraModelOptions, type CameraMCPGroup, type CameraMode } from "@deeix/core/model-controls/camera-settings";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { parseKindsJSON } from "@/entities/model";
import { listAdminLLMModels } from "@/features/admin/api/llm";
import type { AdminLLMModelDTO } from "@/features/admin/api/llm-types";
import { listAdminMCPServers, listAdminMCPServerTools } from "@/features/admin/api/mcp";
import { listAdminSettingsByNamespace, patchAdminSettings } from "@/features/admin/api/settings";
import { listAllAdminPages } from "@/features/admin/api/shared";
import { modelInputModalitiesOverride } from "@/features/admin/model/model-input-modalities";
import { resolveAdminErrorMessage } from "@/features/admin/utils/admin-error";
import { listPublicModels } from "@/shared/api/model";
import { ApiError } from "@/shared/api/http-client";
import { getModelOptionPolicy } from "@/shared/api/settings";
import type { PublicModelDTO } from "@/shared/api/model-types";
import type { NativeToolDefinition, SettingsGrouped } from "@/shared/api/settings-types";
import { resolveAccessToken } from "@/shared/auth/resolve-access-token";
import { isRecord } from "@/shared/lib/type-guards";

const DEFAULTS = {
  vision_inspect_enabled: "false",
  vision_inspect_model: "",
  vision_suggestions_enabled: "true",
  vision_questions_enabled: "true",
  vision_question_bank_enabled: "false",
  camera_quick_analysis_enabled: "false",
  [CAMERA_QUICK_ANALYSIS_BUDGET_KEY]: "",
  camera_explanation_standard_model: "",
  camera_explanation_advanced_model: "",
  camera_explanation_default_mode: "standard",
  camera_explanation_standard_options: "{}",
  camera_explanation_advanced_options: "{}",
  history_image_max_dimension: "2560",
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
  return model.activeSourceCount > 0 && parseKindsJSON(model.kindsJSON).includes("chat") &&
    inputs?.includes("image") === true && (!outputs?.length || outputs.includes("text"));
}

function settingNamespace(key: VisionSettingKey) {
  return key === "history_image_max_dimension" ? "camera" : "chat";
}

function readSettings(grouped: SettingsGrouped, fallback: VisionSettings = DEFAULTS): VisionSettings {
  const values = { ...fallback };
  for (const key of SETTING_KEYS) {
    const item = grouped[settingNamespace(key)]?.find((item) => item.key === key);
    if (item) values[key] = key === CAMERA_QUICK_ANALYSIS_BUDGET_KEY ? formatCameraQuickAnalysisBudget(item.value) : item.value.trim();
  }
  if (values.history_image_max_dimension === "0") values.history_image_max_dimension = "";
  return values;
}

type LoadedSettings = {
  saved: VisionSettings;
  draft: VisionSettings;
  models: AdminLLMModelDTO[];
  explanationModels: PublicModelDTO[];
  nativeTools: NativeToolDefinition[];
  mcpGroups: CameraMCPGroup[];
  capabilitiesFailed: boolean;
  mcpFailed: boolean;
};

async function loadMCPGroups(token: string): Promise<CameraMCPGroup[]> {
  const servers = await listAdminMCPServers(token);
  return Promise.all(servers.filter(({ status }) => status === "active").map(async ({ id, name }) => ({
    id,
    label: name,
    tools: (await listAdminMCPServerTools(token, id)).filter(({ status }) => status === "active")
      .map(({ id, displayName, name }) => ({ id, label: displayName || name })),
  })));
}

export function useAdminVisionSettings() {
  const t = useTranslations("adminVision");
  const tErrors = useTranslations("common.errors");
  const [state, setState] = React.useState<LoadedSettings | null>(null);
  const [loadError, setLoadError] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [rejectedSharedModel, setRejectedSharedModel] = React.useState(false);
  const changedKeys = state ? SETTING_KEYS.filter((key) => state.draft[key] !== state.saved[key]) : [];

  const load = React.useCallback(async () => {
    setLoadError("");
    try {
      const token = await resolveAccessToken();
      if (!token) {
        setLoadError(tErrors("sessionExpired"));
        return;
      }
      const [chat, camera, models, capabilityData, toolGroups] = await Promise.all([
        listAdminSettingsByNamespace(token, "chat"),
        listAdminSettingsByNamespace(token, "camera"),
        listAllAdminPages((options) =>
          listAdminLLMModels(token, { ...options, onlyActive: true, sort: "sortOrder_asc" }),
        ),
        Promise.all([listPublicModels(token), getModelOptionPolicy(token)]).catch(() => undefined),
        loadMCPGroups(token).catch(() => undefined),
      ]);
      const saved = readSettings({ chat, camera });
      const visionModels = models.filter(supportsVisionInspection);
      const [publicModels, policy] = capabilityData ?? [];
      setState({
        saved,
        draft: saved,
        models: visionModels,
        explanationModels: publicModels?.filter((entry) => entry.source === "platform"
          && visionModels.some((model) => model.platformModelName === entry.platformModelName)) ?? [],
        nativeTools: policy?.nativeTools ?? [],
        mcpGroups: toolGroups ?? [],
        capabilitiesFailed: !capabilityData,
        mcpFailed: !toolGroups,
      });
    } catch (error) {
      setLoadError(resolveAdminErrorMessage(error, t("loadFailed")));
    }
  }, [t, tErrors]);

  React.useEffect(() => {
    void load();
  }, [load]);

  function setValue(key: VisionSettingKey, value: string) {
    if (key === "vision_inspect_model" || key === "camera_quick_analysis_enabled") setRejectedSharedModel(false);
    setState((current) => current ? { ...current, draft: { ...current.draft, [key]: value } } : current);
  }

  function setCameraModel(mode: CameraMode, value: string) {
    setState((current) => {
      if (!current) return current;
      const model = `camera_explanation_${mode}_model` as const;
      const options = `camera_explanation_${mode}_options` as const;
      if (current.draft[model] === value) return current;
      const draft = { ...current.draft, [model]: value, [options]: resetCameraModelOptions(current.draft[options]) };
      const defaultMode = draft.camera_explanation_default_mode === "advanced" ? "advanced" : "standard";
      if (!draft[`camera_explanation_${defaultMode}_model`]) {
        draft.camera_explanation_default_mode = draft.camera_explanation_standard_model ? "standard"
          : draft.camera_explanation_advanced_model ? "advanced" : "standard";
      }
      return { ...current, draft };
    });
  }

  async function save() {
    if (!state || saving) return;
    const budget = parseCameraQuickAnalysisBudget(state.draft[CAMERA_QUICK_ANALYSIS_BUDGET_KEY]);
    if (budget === null) return;
    const items = changedKeys.map((key) => ({
      namespace: settingNamespace(key),
      key,
      value: key === CAMERA_QUICK_ANALYSIS_BUDGET_KEY ? budget : state.draft[key],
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
      const saved = readSettings(grouped, state.draft);
      setState({ ...state, saved, draft: saved });
      setRejectedSharedModel(false);
      toast.success(t("saved"));
    } catch (error) {
      if (error instanceof ApiError && isRecord(error.details) && error.details.rule === "camera_quick_analysis_model_unavailable") {
        setRejectedSharedModel(true);
      } else {
        toast.error(t("saveFailed"), { description: resolveAdminErrorMessage(error) });
      }
    } finally {
      setSaving(false);
    }
  }

  return { state, load, loadError, setValue, setCameraModel, save, saving, changedKeys, rejectedSharedModel };
}
