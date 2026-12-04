"use client";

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

const TOGGLE_KEYS = {
  enabled: "vision_inspect_enabled",
  suggestions: "vision_suggestions_enabled",
  questions: "vision_questions_enabled",
  questionBank: "vision_question_bank_enabled",
} as const;

export function AdminVisionPage() {
  const t = useTranslations("adminVision");
  const tActions = useTranslations("common.actions");
  const tStates = useTranslations("common.states");
  const { state, load, loadError, setValue, save, saving, changedKeys } = useAdminVisionSettings();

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
  const missingModel = draft.vision_inspect_enabled === "true" && !hasDraftModel;
  const missingModelForSave = missingModel && changedKeys.some((key) => key !== TOGGLE_KEYS.questionBank);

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
          <Button type="button" size="sm" disabled={saving || missingModelForSave} onClick={() => void save()}>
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
        </SettingsFieldList>
      </SettingsSection>
    </SettingsPage>
  );
}
