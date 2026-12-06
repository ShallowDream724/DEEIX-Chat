"use client";

import * as React from "react";
import {
  cameraControlNumberIsValid, cameraManagesSearchTool, cameraModelOptions, cameraToolMatches, readCameraModeOptions, setCameraControl,
  setCameraMCPTools, setCameraNativeTool, type CameraMCPGroup, type CameraMode, type CameraModeOptions,
} from "@deeix/core/model-controls/camera-settings";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { SettingsFieldEditor } from "@/features/admin/components/shared/settings-runtime-panel";
import { TaskModelField, type ModelOption } from "@/features/admin/components/shared/task-model-field";
import { SettingsFieldRow } from "@/shared/components/settings-layout";
import type { PublicModelDTO } from "@/shared/api/model-types";
import type { NativeToolDefinition } from "@/shared/api/settings-types";

const inherit = "__inherit_model_default__";

export function CameraExplanationFields({
  mode, model, modelValue, modelOptions, rawOptions, nativeTools, mcpGroups, unavailable, mcpFailed, disabled,
  modelDirty, onModelChange, onOptionsChange,
}: {
  mode: CameraMode;
  model?: PublicModelDTO;
  modelValue: string;
  modelOptions: ModelOption[];
  rawOptions: string;
  nativeTools: NativeToolDefinition[];
  mcpGroups: CameraMCPGroup[];
  unavailable: boolean;
  mcpFailed: boolean;
  disabled: boolean;
  modelDirty: boolean;
  onModelChange: (value: string) => void;
  onOptionsChange: (value: string) => void;
}) {
  const t = useTranslations("adminVision.camera");
  const options = readCameraModeOptions(rawOptions);
  const { controls, tools } = cameraModelOptions(model, nativeTools);
  const update = (next: CameraModeOptions) => onOptionsChange(JSON.stringify(next));
  const selectableModels = modelValue && !modelOptions.some((option) => option.value === modelValue)
    ? [...modelOptions, { value: modelValue, label: modelValue, iconUrl: null }] : modelOptions;
  return (
    <Collapsible className="space-y-2">
      <TaskModelField
        id={`camera-explanation-${mode}`}
        label={t(`modes.${mode}.name`)}
        description={t(`modes.${mode}.description`)}
        value={modelValue}
        fallbackValue=""
        disabled={disabled || unavailable}
        dirty={modelDirty}
        modelOptions={selectableModels}
        onChange={onModelChange}
      />
      {modelValue && !model && <p role="status" className="text-xs text-muted-foreground">{t("modelUnavailable")}</p>}
      {model && <>
        <CollapsibleTrigger asChild>
          <Button type="button" size="sm" variant="ghost" className="group h-8 px-2 text-xs" aria-label={t("modeParameters", { mode: t(`modes.${mode}.name`) })}>
            {t("modelParameters")}
            <ChevronDown aria-hidden="true" className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-3 px-2 pb-2">
          {controls.map((control) => {
            const id = `camera-${mode}-${control.id}`;
            const value = options.controls?.[control.id];
            const modelDefault = control.default === null ? t("inherit") : t("inheritValue", { value: control.default });
            const label = control.label || control.id;
            if (control.type === "number") {
              const text = value === undefined ? "" : String(value);
              const invalid = !cameraControlNumberIsValid(control, text);
              const range = [control.min == null ? "" : t("rangeMin", { value: control.min }),
                control.max == null ? "" : t("rangeMax", { value: control.max }),
                control.step == null ? "" : t("rangeStep", { value: control.step })].filter(Boolean).join(" · ");
              return <SettingsFieldRow key={id} title={label} description={[control.description, range, invalid ? t("invalidNumber") : ""].filter(Boolean).join(" ")}>
                <Input aria-label={label} aria-invalid={invalid} inputMode={control.integer ? "numeric" : "decimal"}
                  value={control.locked ? control.default ?? "" : text} placeholder={modelDefault} disabled={disabled || control.locked}
                  onChange={(event) => update(setCameraControl(options, control.id, event.target.value || undefined))} />
              </SettingsFieldRow>;
            }
            return <SettingsFieldEditor key={id} field={{
              id, type: "select", label, description: control.description,
              options: [{ value: inherit, label: modelDefault }, ...control.options.filter((option) => option.value !== "").map((option) => ({
                value: option.value, label: option.label || option.value,
              }))],
            }} value={control.locked ? inherit : value === undefined ? inherit : String(value)}
            disabled={disabled || control.locked} dirty={false}
            onChange={(next) => update(setCameraControl(options, control.id, next === inherit ? undefined : next))} />;
          })}
          {tools.map(({ toolKey, label, description, payload }) => {
            const managed = cameraManagesSearchTool(toolKey);
            return <SettingsFieldEditor key={toolKey}
              field={{ id: `camera-${mode}-${toolKey}`, type: "bool", label, description: managed ? t("nativeSearchManaged") : description }}
              value={String(managed || (options.tools?.some((tool) => cameraToolMatches(tool, payload)) ?? false))}
              dirty={false} disabled={disabled || managed} onChange={(value) => update(setCameraNativeTool(options, payload, value === "true"))} />;
          })}
          <CameraMCPFields mode={mode} options={options} groups={mcpGroups} unavailable={mcpFailed} disabled={disabled} onChange={update} />
        </CollapsibleContent>
      </>}
    </Collapsible>
  );
}

function CameraMCPFields({ mode, options, groups, unavailable, disabled, onChange }: {
  mode: CameraMode; options: CameraModeOptions; groups: CameraMCPGroup[]; unavailable: boolean;
  disabled: boolean; onChange: (options: CameraModeOptions) => void;
}) {
  const t = useTranslations("adminVision.camera");
  const [emptyAllowlist, setEmptyAllowlist] = React.useState(false);
  const ids = options.mcpToolIDs;
  const choice = ids === undefined ? "inherit" : ids.length || emptyAllowlist ? "allowlist" : "disabled";
  const eligible = groups.flatMap(({ tools }) => tools).filter(({ id }) => ids === undefined || ids.includes(id));
  return (
    <div className="space-y-2 border-t border-border/60 pt-3">
      <SettingsFieldEditor field={{
        id: `camera-${mode}-mcp`, type: "select", label: t("mcp.title"), description: t("mcp.description"),
        options: (["inherit", "disabled", "allowlist"] as const).map((value) => ({ value, label: t(`mcp.${value}`) })),
      }} value={choice} dirty={false} disabled={disabled || unavailable}
      onChange={(next) => {
        setEmptyAllowlist(next === "allowlist");
        onChange(setCameraMCPTools(options, next === "inherit" ? undefined : []));
      }} />
      {unavailable && <p role="status" className="text-xs text-muted-foreground">{t("mcp.unavailable")}</p>}
      {!unavailable && choice === "allowlist" && <>
        {groups.map((group) => group.tools.length > 0 && (
          <fieldset key={group.id} className="space-y-2 rounded-md border p-3" disabled={disabled}>
            <legend className="px-1 text-xs font-medium">{group.label}</legend>
            {group.tools.map((tool) => <label key={tool.id} className="flex items-center gap-2 text-sm">
              <Checkbox checked={ids?.includes(tool.id) ?? false} disabled={disabled} onCheckedChange={(checked) => {
                setEmptyAllowlist(true);
                const next = checked === true ? [...(ids ?? []), tool.id] : ids?.filter((id) => id !== tool.id);
                onChange(setCameraMCPTools(options, next ?? []));
              }} />
              {tool.label}
            </label>)}
          </fieldset>
        ))}
        {groups.every(({ tools }) => tools.length === 0) && <p className="text-xs text-muted-foreground">{t("mcp.empty")}</p>}
      </>}
      {!unavailable && eligible.length > 0 && <SettingsFieldEditor field={{
        id: `camera-${mode}-mcp-search`, type: "select", label: t("mcp.search"), description: t("mcp.searchDescription"),
        options: [{ value: inherit, label: t("mcp.searchDefault") }, ...eligible.map(({ id, label }) => ({ value: String(id), label }))],
      }} value={eligible.some(({ id }) => id === options.searchMCPToolID) ? String(options.searchMCPToolID) : inherit}
      dirty={false} disabled={disabled} onChange={(next) => onChange({ ...options, searchMCPToolID: next === inherit ? undefined : Number(next) })} />}
    </div>
  );
}
