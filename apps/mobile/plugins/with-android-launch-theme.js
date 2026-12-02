const { mkdir, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { AndroidConfig, withAndroidColors, withAndroidColorsNight, withAndroidStyles, withDangerousMod } = require("expo/config-plugins");

const background = "@color/deeix_launch_background";
const navigation = "deeix_launch_navigation";

module.exports = function withAndroidLaunchTheme(config) {
  config = withAndroidColors(config, (mod) => {
    mod.modResults = AndroidConfig.Colors.assignColorValue(mod.modResults, { name: "deeix_launch_background", value: "#F8F8F6" });
    mod.modResults = AndroidConfig.Colors.assignColorValue(mod.modResults, { name: navigation, value: "#1B1B1B" });
    return mod;
  });
  config = withAndroidColorsNight(config, (mod) => {
    mod.modResults = AndroidConfig.Colors.assignColorValue(mod.modResults, { name: "deeix_launch_background", value: "#1F1F1E" });
    return mod;
  });
  config = withAndroidStyles(config, (mod) => {
    const app = AndroidConfig.Styles.getAppThemeGroup();
    const splash = { name: "Theme.App.SplashScreen" };
    const attributes = [
      [app, "android:windowBackground", background],
      [app, "android:statusBarColor", "@android:color/transparent"],
      [app, "android:navigationBarColor", `@color/${navigation}`],
      [app, "android:navigationBarDividerColor", "@android:color/transparent", "28"],
      [app, "android:windowLightStatusBar", "?attr/isLightTheme"],
      [app, "android:windowLightNavigationBar", "?attr/isLightTheme", "26"],
      [app, "android:enforceNavigationBarContrast", "false", "29"],
      [app, "android:enforceStatusBarContrast", "false", "29"],
      [splash, "android:windowBackground", background],
      [splash, "android:windowSplashScreenBackground", background, "31"],
    ];
    for (const [parent, name, value, targetApi] of attributes) {
      mod.modResults = AndroidConfig.Styles.assignStylesValue(mod.modResults, {
        add: true, parent, name, value, targetApi,
      });
    }
    return mod;
  });
  return withDangerousMod(config, ["android", async (mod) => {
    // Android 7 only draws light navigation icons, so the launch theme gives it a dark background.
    const values = join(mod.modRequest.platformProjectRoot, "app", "src", "main", "res", "values-v26");
    await mkdir(values, { recursive: true });
    await writeFile(join(values, "deeix_launch_colors.xml"), `<resources><color name="${navigation}">@android:color/transparent</color></resources>\n`);
    return mod;
  }]);
};
