"use client";

import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Switch } from "@/components/ui/switch";
import { useSettingsCameraPreference } from "@/features/settings/hooks/use-settings-camera-preference";
import { SettingsFieldRow, SettingsSection } from "@/shared/components/settings-layout";

export function GeneralSmartCameraSection() {
  const t = useTranslations("settings.generalPage.smartCamera");
  const { checked, disabled, unavailableReason, setChecked } = useSettingsCameraPreference();
  const hint = unavailableReason && t(unavailableReason);

  return (
    <SettingsSection title={t("title")}>
      <SettingsFieldRow
        title={t("quickAnalysis")}
        description={<>{t("description")}{hint && <><br />{hint}</>}</>}
        controlClassName="sm:w-auto md:w-auto"
      >
        <Switch
          aria-label={t("quickAnalysis")}
          checked={checked}
          disabled={disabled}
          onCheckedChange={(next) => { void setChecked(next).catch(() => toast.error(t("saveFailed"))); }}
        />
      </SettingsFieldRow>
    </SettingsSection>
  );
}
