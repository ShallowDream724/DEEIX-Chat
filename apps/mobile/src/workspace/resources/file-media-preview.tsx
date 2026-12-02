import { requireNativeView, requireOptionalNativeModule } from "expo";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { File } from "expo-file-system";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react-native";
import { useEffect, useState } from "react";
import { ActivityIndicator, AppState, Image, Platform, Pressable, StyleSheet, Text, View, type ViewProps } from "react-native";
import { clearCacheFile } from "../../chat/ui/cache-file";
import { useMobileTheme } from "../../theme/mobile-theme";
import { ResourceEmpty, ResourceIcon } from "./resource-ui";

type RenderedPage = { uri: string; pageCount: number };
const native = Platform.OS === "android" ? requireOptionalNativeModule<{
  renderPdfPage(source: string, pageIndex: number): Promise<RenderedPage>;
}>("DeeixFilePreview") : null;
const AndroidVideoView = native ? requireNativeView<ViewProps & { source: string; onLoad: () => void; onError: () => void }>("DeeixFilePreview") : null;

export const hasNativeFileMedia = Boolean(native);

export function PdfFilePreview({ uri }: { uri: string }) {
  const { colors } = useMobileTheme();
  const [index, setIndex] = useState(0);
  const [page, setPage] = useState<RenderedPage>();
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!native) return;
    let canceled = false;
    let image: File | undefined;
    void native.renderPdfPage(uri, index).then((result) => {
      image = new File(result.uri);
      if (canceled) clearCacheFile(image);
      else setPage(result);
    }, () => { if (!canceled) setError(true); });
    return () => { canceled = true; clearCacheFile(image); };
  }, [uri, index]);

  function goTo(next: number) {
    setPage(undefined);
    setIndex(next);
  }

  if (error || !native) return <ResourceEmpty title="无法预览 PDF" description="可保存文件后在设备上打开。" />;
  return <View style={styles.grow}>
    <View style={styles.grow}>
      {page ? <Image accessibilityLabel={`第 ${index + 1} 页`} source={{ uri: page.uri }} resizeMode="contain" style={StyleSheet.absoluteFill} />
        : <ActivityIndicator style={StyleSheet.absoluteFill} color={colors.muted} />}
    </View>
    {page && <View style={styles.transport}>
      <ResourceIcon icon={ChevronLeft} label="上一页" disabled={index === 0} onPress={() => goTo(index - 1)} />
      <Text accessibilityLiveRegion="polite" style={[styles.position, { color: colors.muted }]}>{index + 1} / {page.pageCount}</Text>
      <ResourceIcon icon={ChevronRight} label="下一页" disabled={index + 1 >= page.pageCount} onPress={() => goTo(index + 1)} />
    </View>}
  </View>;
}

export function VideoFilePreview({ uri }: { uri: string }) {
  const { colors } = useMobileTheme();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  if (error || !AndroidVideoView) return <ResourceEmpty title="无法播放视频" description="可保存文件后在设备上打开。" />;
  return <View style={styles.grow}>
    <View style={styles.grow}>
      <AndroidVideoView source={uri} style={StyleSheet.absoluteFill} onLoad={() => setLoading(false)} onError={() => setError(true)} />
      {loading && <ActivityIndicator pointerEvents="none" color={colors.muted} style={StyleSheet.absoluteFill} />}
    </View>
    {!loading && <Text style={[styles.videoHint, { color: colors.muted }]}>点按视频显示播放控件</Text>}
  </View>;
}

function timeLabel(seconds: number) {
  const value = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

export function AudioFilePreview({ uri }: { uri: string }) {
  const { colors } = useMobileTheme();
  const player = useAudioPlayer(uri, { updateInterval: 250 });
  const status = useAudioPlayerStatus(player);
  const [failed, setFailed] = useState(false);
  const [trackWidth, setTrackWidth] = useState(0);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => { if (state !== "active") player.pause(); });
    return () => subscription.remove();
  }, [player]);
  useEffect(() => {
    if (status.isLoaded) return;
    const timeout = setTimeout(() => setFailed(true), 12_000);
    return () => clearTimeout(timeout);
  }, [status.isLoaded]);

  async function toggle() {
    if (status.playing) player.pause();
    else {
      if (status.didJustFinish || (status.duration > 0 && status.currentTime >= status.duration)) await player.seekTo(0);
      player.play();
    }
  }

  const seek = (position: number) => {
    void player.seekTo(Math.max(0, Math.min(status.duration, position))).catch(() => setFailed(true));
  };
  const fraction = status.duration > 0 ? Math.min(1, status.currentTime / status.duration) : 0;
  if (failed) return <ResourceEmpty title="无法播放音频" description="可保存文件后在设备上打开。" />;
  return <View style={styles.audio}>
    {status.isLoaded ? <>
      <ResourceIcon icon={status.playing ? Pause : Play} size={48} iconSize={25}
        label={status.playing ? "暂停" : "播放"} onPress={() => void toggle().catch(() => setFailed(true))} />
      <Pressable accessibilityRole="adjustable" accessibilityLabel="播放进度" accessibilityValue={{ text: timeLabel(status.currentTime) }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={({ nativeEvent }) => seek(status.currentTime + (nativeEvent.actionName === "increment" ? 10 : -10))}
        onLayout={({ nativeEvent }) => setTrackWidth(nativeEvent.layout.width)}
        onPress={({ nativeEvent }) => { if (trackWidth) seek(nativeEvent.locationX / trackWidth * status.duration); }}
        style={styles.trackButton}>
        <View pointerEvents="none" style={[styles.track, { backgroundColor: colors.border }]}>
          <View style={[styles.track, { backgroundColor: colors.accent, width: `${fraction * 100}%` }]} />
        </View>
      </Pressable>
      <Text style={[styles.position, { color: colors.muted }]}>{timeLabel(status.currentTime)} / {timeLabel(status.duration)}</Text>
    </> : <ActivityIndicator color={colors.muted} />}
  </View>;
}

const styles = StyleSheet.create({
  grow: { flex: 1, minHeight: 0 },
  transport: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  position: { fontSize: 12, fontVariant: ["tabular-nums"] },
  videoHint: { fontSize: 11, textAlign: "center", paddingVertical: 8 },
  audio: { flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 24 },
  trackButton: { width: "100%", maxWidth: 320, minHeight: 38, justifyContent: "center" },
  track: { height: 4, borderRadius: 2 },
});
