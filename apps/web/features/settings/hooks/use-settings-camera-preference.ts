"use client";

import * as React from "react";

import { updateUserSettings, useUserSettings } from "@/entities/user-settings";
import { authedRequest } from "@/shared/api/authed-client";
import { useAuthSession } from "@/shared/auth/auth-session-context";

const settingKey = "camera.quick_analysis_enabled";
type Availability = { available: boolean; reason?: "disabled" | "unavailable" };

export function useSettingsCameraPreference() {
  const { accessToken } = useAuthSession();
  const { loaded, settings } = useUserSettings();
  const [availability, setAvailability] = React.useState<{ token: string; result?: Availability }>();

  React.useEffect(() => {
    if (!accessToken) return;
    const controller = new AbortController();
    void authedRequest<{ cameraQuickAnalysis?: Availability }>("/api/v1/vision/capabilities", {
      accessToken, signal: controller.signal,
    }, true).then(({ cameraQuickAnalysis }) => {
      if (!controller.signal.aborted) setAvailability({ token: accessToken, result: cameraQuickAnalysis });
    }).catch(() => {
      if (!controller.signal.aborted) setAvailability({ token: accessToken });
    });
    return () => controller.abort();
  }, [accessToken]);

  const current = availability?.token === accessToken ? availability : undefined;
  return {
    checked: settings[settingKey] !== "false",
    disabled: !accessToken || !loaded || !current?.result?.available,
    unavailableReason: current && !current.result?.available ? current.result?.reason ?? "unavailable" : undefined,
    setChecked(checked: boolean) {
      return accessToken ? updateUserSettings(accessToken, { [settingKey]: String(checked) }) : Promise.resolve();
    },
  };
}
