"use client";

import { CAMERA_QUICK_ANALYSIS_BUDGET_KEY, parseCameraQuickAnalysisBudget } from "@deeix/core/billing/camera-quick-analysis-budget";
import { cameraControlNumberIsValid, cameraHistoryEdgeIsValid, cameraModes, readCameraModeOptions } from "@deeix/core/model-controls/camera-settings";
import { ArrowRight, Save } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SettingsFieldEditor } from "@/features/admin/components/shared/settings-runtime-panel";
import { TaskModelField } from "@/features/admin/components/shared/task-model-field";
import { useAdminVisionSettings } from "@/features/admin/hooks/use-admin-vision-settings";
import { buildTaskModelOptions } from "@/features/admin/model/task-model-options";
import {
  SettingsFieldItem,
  SettingsFieldList,
  SettingsPage,
  SettingsSection,
  SettingsSectionSeparator,
} from "@/shared/components/settings-layout";
import { CameraExplanationFields } from "./vision-explanation-fields";

const TOGGLE_KEYS = {
  enabled: "vision_inspect_enabled",
  suggestions: "vision_suggestions_enabled",
  questions: "vision_questions_enabled",
  questionBank: "vision_question_bank_enabled",
  quickAnalysis: "camera_quick_analysis_enabled",
} as const;

export function AdminVisionPage() {
  const t = useTranslations("adminVision");
  const tActions = useTranslations("common.actions");
  const tStates = useTranslations("common.states");
  const { state, load, loadError, setValue, setCameraModel, save, saving, changedKeys, rejectedSharedModel } = useAdminVisionSettings();

  if (!state || loadError) {
    return (
      <SettingsPage>
        <SettingsSection title={t("title")}>
          {loadError ? (
            <div className="flex flex-wrap items-center gap-3">
              <p role="alert" className="text-sm text-destructive">{loadError}</p>
              <Button type="button" size="sm" variant="outline" onClick={() => void load()}>
                {tActions("retry")}
              </Button>
            </div>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">{tStates("loading")}</p>
          )}
        </SettingsSection>
      </SettingsPage>
    );
  }

  const { draft, saved, models } = state;
  const options = buildTaskModelOptions({ models, followLabel: t("model.unset"), followValue: "" });
  const model = draft.vision_inspect_model;
  const savedModel = saved.vision_inspect_model;
  const hasDraftModel = Boolean(model) && options.some((option) => option.value === model);
  const hasSavedModel = Boolean(savedModel) && options.some((option) => option.value === savedModel);
  const missingModel = (draft.vision_inspect_enabled === "true" || draft.camera_quick_analysis_enabled === "true") && !hasDraftModel;
  const missingModelForSave = missingModel && changedKeys.some((key) =>
    key === "vision_inspect_model" || key === TOGGLE_KEYS.enabled || key === TOGGLE_KEYS.quickAnalysis);
  const validHistoryEdge = cameraHistoryEdgeIsValid(draft.history_image_max_dimension);
  const quickAnalysisBudget = draft[CAMERA_QUICK_ANALYSIS_BUDGET_KEY];
  const validQuickAnalysisBudget = parseCameraQuickAnalysisBudget(quickAnalysisBudget) !== null;
  const { explanationModels, capabilitiesFailed, nativeTools, mcpGroups, mcpFailed } = state;
  const modeModels = cameraModes.map((mode) => ({
    mode,
    model: explanationModels.find(({ platformModelName }) => platformModelName === draft[`camera_explanation_${mode}_model`]),
  }));
  const invalidParameters = modeModels.some(({ mode, model }) => {
    const { controls } = readCameraModeOptions(draft[`camera_explanation_${mode}_options`]);
    return model?.controls.some((control) => !control.locked && control.type === "number" &&
      !cameraControlNumberIsValid(control, String(controls?.[control.id] ?? "")));
  });
  const explanationOptions = buildTaskModelOptions({
    models: models.filter(({ platformModelName }) => explanationModels.some((model) => model.platformModelName === platformModelName)),
    followLabel: t("model.unset"), followValue: "",
  });
  const defaultModes = modeModels.filter(({ model, mode }) => model || mode === draft.camera_explanation_default_mode);

  let status = "ready";
  if (saved.vision_inspect_enabled !== "true") status = "disabled";
  else if (!savedModel) status = "unconfigured";
  else if (!hasSavedModel) status = "unavailable";
  else if (saved.vision_suggestions_enabled !== "true" && saved.vision_questions_enabled !== "true") {
    status = "noScenarios";
  }

  let modelHint: string | undefined;
  if (model && !hasDraftModel) {
    modelHint = t("model.unavailable");
    options.splice(1, 0, { label: model, value: model, iconUrl: null });
  } else if (options.length === 1) {
    modelHint = t("model.noModels");
  } else if (missingModel) {
    modelHint = t("model.required");
  }

  const renderToggle = (field: keyof typeof TOGGLE_KEYS, index = 0) => {
    const key = TOGGLE_KEYS[field];
    return (
      <SettingsFieldItem index={index}>
        <SettingsFieldEditor
          field={{
            id: key,
            type: "bool",
            label: t(`fields.${field}.label`),
            description: t(`fields.${field}.description`),
          }}
          value={draft[key]}
          dirty={draft[key] !== saved[key]}
          disabled={saving}
          onChange={(value) => setValue(key, value)}
        />
      </SettingsFieldItem>
    );
  };

  return (
    <SettingsPage>
      <SettingsSection
        title={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {t("title")}
            <Badge role="status" variant={status === "ready" ? "secondary" : "outline"}>
              {t(`status.${status}`)}
            </Badge>
          </span>
        }
        headerClassName="h-auto min-h-9 md:h-auto md:min-h-10"
        actions={changedKeys.length > 0 ? (
          <Button type="button" size="sm" disabled={saving || missingModelForSave || !validHistoryEdge || !validQuickAnalysisBudget || invalidParameters} onClick={() => void save()}>
            <Save className="size-3.5" />
            {saving ? tActions("saving") : tActions("save")}
          </Button>
        ) : undefined}
      >
        <SettingsFieldList>
          {renderToggle("enabled")}
          <SettingsFieldItem index={1} className="space-y-2.5">
            <TaskModelField
              id="vision_inspect_model"
              label={t("model.label")}
              description={t("model.description")}
              value={model}
              fallbackValue=""
              dirty={model !== savedModel}
              disabled={saving}
              modelOptions={options}
              contentClassName="min-w-[min(320px,var(--available-width))]"
              onChange={(value) => setValue("vision_inspect_model", value)}
            />
            {modelHint ? <p role="status" className="text-xs text-muted-foreground">{modelHint}</p> : null}
            {rejectedSharedModel && <p role="alert" className="text-xs text-destructive">{t("camera.quickModelRejected")}</p>}
            <div className="flex flex-wrap gap-x-2 gap-y-1.5">
              <Button asChild size="sm" variant="outline">
                <Link href="/admin/models" prefetch={false}>
                  {t("model.manageModels")}
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link href="/admin/upstreams" prefetch={false}>
                  {t("model.manageUpstreams")}
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              </Button>
            </div>
          </SettingsFieldItem>
        </SettingsFieldList>
      </SettingsSection>
      <SettingsSectionSeparator />
      <SettingsSection title={t("scenarios")}>
        <SettingsFieldList>
          {renderToggle("suggestions")}
          {renderToggle("questions", 1)}
          {renderToggle("questionBank", 2)}
          {renderToggle("quickAnalysis", 3)}
          <SettingsFieldItem index={4}>
            <SettingsFieldEditor field={{
              id: CAMERA_QUICK_ANALYSIS_BUDGET_KEY, type: "int", label: t("fields.quickAnalysisBudget.label"),
              description: t("fields.quickAnalysisBudget.description"), placeholder: t("fields.quickAnalysisBudget.placeholder"),
              valueUnit: "usd", valueSuffix: "USD",
            }} value={quickAnalysisBudget} dirty={quickAnalysisBudget !== saved[CAMERA_QUICK_ANALYSIS_BUDGET_KEY]} disabled={saving}
            onChange={(value) => setValue(CAMERA_QUICK_ANALYSIS_BUDGET_KEY, value)}
            afterControl={!validQuickAnalysisBudget && <p role="alert" className="text-xs text-destructive">{t("fields.quickAnalysisBudget.invalid")}</p>} />
          </SettingsFieldItem>
        </SettingsFieldList>
      </SettingsSection>
      <SettingsSectionSeparator />
      <SettingsSection title={t("camera.explanation")}>
        <SettingsFieldList>
          {capabilitiesFailed && <p role="status" className="text-xs text-muted-foreground">{t("camera.modelUnavailable")}</p>}
          {modeModels.map(({ mode, model }, index) => {
            const modelKey = `camera_explanation_${mode}_model` as const;
            const optionsKey = `camera_explanation_${mode}_options` as const;
            return <SettingsFieldItem key={mode} index={index}>
              <CameraExplanationFields mode={mode} model={model} modelValue={draft[modelKey]} modelOptions={explanationOptions}
                rawOptions={draft[optionsKey]} nativeTools={nativeTools} mcpGroups={mcpGroups} unavailable={capabilitiesFailed} mcpFailed={mcpFailed}
                disabled={saving} modelDirty={draft[modelKey] !== saved[modelKey]} onModelChange={(value) => setCameraModel(mode, value)}
                onOptionsChange={(value) => setValue(optionsKey, value)} />
            </SettingsFieldItem>;
          })}
          <SettingsFieldItem index={2}>
            <SettingsFieldEditor field={{
              id: "camera_explanation_default_mode", type: "select", label: t("camera.defaultMode"), description: t("camera.defaultModeDescription"),
              options: defaultModes.map(({ mode }) => ({ value: mode, label: t(`camera.modes.${mode}.name`) })),
            }} value={draft.camera_explanation_default_mode} dirty={draft.camera_explanation_default_mode !== saved.camera_explanation_default_mode}
            disabled={saving || !modeModels.some(({ model }) => model)} onChange={(value) => setValue("camera_explanation_default_mode", value)} />
          </SettingsFieldItem>
        </SettingsFieldList>
      </SettingsSection>
      <SettingsSectionSeparator />
      <SettingsSection title={t("camera.history")}>
        <SettingsFieldEditor field={{
          id: "history_image_max_dimension", type: "int", label: t("camera.historyEdge"), description: t("camera.historyDescription"),
          placeholder: t("camera.defaultHistoryEdge"), valueSuffix: "px",
        }} value={draft.history_image_max_dimension} dirty={draft.history_image_max_dimension !== saved.history_image_max_dimension}
        disabled={saving} onChange={(value) => setValue("history_image_max_dimension", value)}
        afterControl={!validHistoryEdge && <p role="alert" className="text-xs text-destructive">{t("camera.invalidHistoryEdge")}</p>} />
      </SettingsSection>
    </SettingsPage>
  );
}
