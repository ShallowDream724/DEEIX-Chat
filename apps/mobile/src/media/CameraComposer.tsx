import { CameraView, useCameraPermissions, useMicrophonePermissions, type CameraType } from 'expo-camera';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Image, Linking, Modal, Platform, Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { AndroidSystemBars } from '../system/android-system-bars';
import { deleteCapture, fromCapture, pickImageAttachments, type CameraMode, type ChatLocalAttachment } from './attachments';

type Props = {
  visible: boolean;
  mode: CameraMode;
  onClose: () => void;
  onSubmit: (attachments: ChatLocalAttachment[], mode: CameraMode) => void;
};

const VIDEO_MAX_SECONDS = 30;
const VIDEO_MAX_BYTES = 20 * 1024 * 1024;
const MAX_PROBLEM_PAGES = 6;

type VideoHold = {
  view?: CameraView;
  released?: boolean;
  startTimer?: ReturnType<typeof setTimeout>;
  retryStop?: ReturnType<typeof setTimeout>;
};

export function CameraComposer({ visible, mode, onClose, onSubmit }: Props) {
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" statusBarTranslucent onRequestClose={onClose}>
      {visible && (
        <SafeAreaProvider style={styles.root}>
          <CameraSession mode={mode} onClose={onClose} onSubmit={onSubmit} />
        </SafeAreaProvider>
      )}
    </Modal>
  );
}

type CameraScreenProps = Omit<Props, 'visible'>;

function CameraSession({ mode, onClose, onSubmit }: CameraScreenProps) {
  const [activeMode, setActiveMode] = useState(mode);
  return <CameraScreen key={activeMode} mode={activeMode} onClose={onClose} onSubmit={onSubmit} onModeChange={setActiveMode} />;
}

function CameraScreen({ mode, onClose, onSubmit, onModeChange }: CameraScreenProps & { onModeChange: (mode: CameraMode) => void }) {
  const [permission, requestPermission, refreshPermission] = useCameraPermissions();
  const [microphone, requestMicrophone, refreshMicrophone] = useMicrophonePermissions();
  const [foreground, setForeground] = useState(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  const [facing, setFacing] = useState<CameraType>('back');
  const [captureMode, setCaptureMode] = useState<'picture' | 'video'>('picture');
  const [ready, setReady] = useState(false);
  const [torch, setTorch] = useState(false);
  const [busy, setBusy] = useState<'photo' | 'video-start' | 'video' | 'stopping' | 'gallery' | 'permission' | null>(null);
  const [capture, setCapture] = useState<ChatLocalAttachment[]>([]);
  const [reviewIndex, setReviewIndex] = useState<number | null>(null);
  const [error, setError] = useState('');
  const camera = useRef<CameraView>(null);
  const active = useRef(true);
  const owningCapture = useRef(new Set<string>());
  const inFlight = useRef(false);
  const videoHold = useRef<VideoHold | null>(null);
  const skipPhoto = useRef(false);
  const requestedCamera = useRef(false);
  const problem = mode === 'problem';

  useEffect(() => {
    if (permission?.status === 'undetermined' && !requestedCamera.current) {
      requestedCamera.current = true;
      void requestPermission().catch(() => {});
    }
  }, [permission?.status, requestPermission]);

  useEffect(() => {
    active.current = true;
    const listener = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        setReady(false);
        const hold = videoHold.current;
        if (hold) {
          hold.released = true;
          clearTimeout(hold.startTimer);
          clearTimeout(hold.retryStop);
          hold.view?.stopRecording();
          if (!hold.view) {
            videoHold.current = null;
            inFlight.current = false;
            setBusy(null);
            setCaptureMode('picture');
          }
        }
      } else {
        void refreshPermission().catch(() => {});
        void refreshMicrophone().catch(() => {});
      }
      setForeground(state === 'active');
    });
    return () => {
      active.current = false;
      listener.remove();
      const hold = videoHold.current;
      if (hold) {
        clearTimeout(hold.startTimer);
        clearTimeout(hold.retryStop);
        hold.view?.stopRecording();
      }
      videoHold.current = null;
      for (const uri of owningCapture.current) deleteCapture(uri);
      owningCapture.current.clear();
    };
  }, [refreshMicrophone, refreshPermission]);

  function close() {
    active.current = false;
    videoHold.current?.view?.stopRecording();
    onClose();
  }

  function reviewCapture(uri: string, video = false) {
    if (!active.current) {
      deleteCapture(uri);
      return;
    }
    owningCapture.current.add(uri);
    setReady(false);
    setCapture([...capture, fromCapture(uri, video)]);
    setReviewIndex(capture.length);
  }

  async function takePhoto() {
    const view = camera.current;
    if (!ready || !view || inFlight.current || captureMode !== 'picture') return;
    inFlight.current = true;
    setBusy('photo');
    setError('');
    try {
      const photo = await view.takePictureAsync({ quality: 0.84, base64: false, exif: false });
      if (!photo?.uri) throw new Error('空白照片');
      reviewCapture(photo.uri);
    } catch {
      if (active.current) setError('拍摄失败，请重试');
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(null);
    }
  }

  async function startVideoHold() {
    skipPhoto.current = true;
    if (inFlight.current || !ready || problem) return;
    setError('');
    if (!microphone?.granted) {
      if (microphone?.canAskAgain === false) {
        setError('请在系统设置中启用麦克风权限');
        return;
      }
      inFlight.current = true;
      setBusy('permission');
      try {
        const result = await requestMicrophone();
        if (active.current) setError(result.granted ? '再按住快门开始录像' : '录像需要麦克风权限');
      } catch {
        if (active.current) setError('请在系统设置中启用麦克风权限');
      } finally {
        inFlight.current = false;
        if (active.current) setBusy(null);
      }
      return;
    }
    const hold: VideoHold = {};
    videoHold.current = hold;
    inFlight.current = true;
    setReady(false);
    setBusy('video-start');
    setCaptureMode('video');
    hold.startTimer = setTimeout(() => {
      if (videoHold.current !== hold || hold.view) return;
      resetVideoHold(hold);
      if (active.current) setError('录像启动超时，请重试');
    }, 7000);
  }

  function resetVideoHold(hold: VideoHold) {
    clearTimeout(hold.startTimer);
    clearTimeout(hold.retryStop);
    if (videoHold.current !== hold) return;
    videoHold.current = null;
    inFlight.current = false;
    if (!active.current) return;
    setReady(false);
    setBusy(null);
    setCaptureMode('picture');
  }

  async function recordVideo(hold: VideoHold) {
    const view = camera.current;
    if (!active.current || hold.released || !view || hold.view) return;
    clearTimeout(hold.startTimer);
    hold.view = view;
    setBusy('video');
    try {
      const video = await view.recordAsync({ maxDuration: VIDEO_MAX_SECONDS, maxFileSize: VIDEO_MAX_BYTES });
      if (!video?.uri) throw new Error('空白视频');
      reviewCapture(video.uri, true);
    } catch {
      if (active.current) setError('未能保存视频，请稍长按住快门');
    } finally {
      resetVideoHold(hold);
    }
  }

  function stopVideo() {
    const hold = videoHold.current;
    if (!hold || hold.released) return;
    hold.released = true;
    if (!hold.view) {
      resetVideoHold(hold);
      return;
    }
    setBusy('stopping');
    hold.view.stopRecording();
    // Release may reach the native view before the asynchronous record call creates its recorder.
    hold.retryStop = setTimeout(() => {
      if (videoHold.current === hold) hold.view?.stopRecording();
    }, 250);
  }

  async function openGallery() {
    if (inFlight.current) return;
    const available = problem ? MAX_PROBLEM_PAGES - capture.length : 10;
    if (!available) return;
    inFlight.current = true;
    setReady(false);
    setBusy('gallery');
    setError('');
    try {
      const files = await pickImageAttachments({ imagesOnly: problem, multiple: available > 1, limit: available });
      if (files.length && active.current) {
        setReady(false);
        setCapture([...capture, ...files.slice(0, available)]);
        setReviewIndex(capture.length);
      }
    } catch {
      if (active.current) setError('无法打开相册，请重试');
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(null);
    }
  }

  function removeSelection() {
    if (reviewIndex === null) return;
    const removed = problem ? capture.slice(reviewIndex, reviewIndex + 1) : capture;
    for (const item of removed) {
      if (owningCapture.current.delete(item.uri)) deleteCapture(item.uri);
    }
    const remaining = problem ? capture.filter((_, index) => index !== reviewIndex) : [];
    setCapture(remaining);
    setReviewIndex(remaining.length ? Math.min(reviewIndex, remaining.length - 1) : null);
    setReady(false);
  }

  function submit() {
    if (!capture.length) return;
    owningCapture.current.clear();
    active.current = false;
    onSubmit(capture, mode);
  }

  const selected = reviewIndex === null ? undefined : capture[reviewIndex];
  const video = selected?.mimeType?.startsWith('video/');
  const usingCamera = permission?.granted && foreground && !selected && busy !== 'gallery';
  const canAddPage = !problem || capture.length < MAX_PROBLEM_PAGES;
  const holdingShutter = busy === 'video-start' || busy === 'video' || busy === 'stopping';
  return (
    <SafeAreaView style={styles.root}>
      {Platform.OS === 'android' ? <AndroidSystemBars dark /> : <StatusBar barStyle="light-content" />}
      <View style={styles.header}>
        <TextButton label="关闭" onPress={close} />
        {capture.length ? <Text style={styles.title}>{problem ? '拍题' : '相机'}</Text> : (
          <View style={styles.modeTabs}>
            <TextButton label="相机" selected={!problem} disabled={!!busy} onPress={() => onModeChange('camera')} />
            <TextButton label="拍题" selected={problem} disabled={!!busy} onPress={() => onModeChange('problem')} />
          </View>
        )}
        {usingCamera ? <TextButton label={torch ? '关闭补光' : '补光'} onPress={() => setTorch(!torch)} /> : <View style={styles.headerSpace} />}
      </View>
      <View style={styles.stage}>
        {usingCamera && (
          <CameraView
            key={`${captureMode}-${facing}`}
            ref={camera}
            style={StyleSheet.absoluteFill}
            facing={facing}
            mode={captureMode}
            pictureSize={Platform.OS === 'android' ? '2048x1536' : undefined}
            videoQuality="720p"
            enableTorch={torch}
            onCameraReady={() => {
              if (captureMode === 'picture') setReady(true);
              else if (videoHold.current) void recordVideo(videoHold.current);
            }}
            onMountError={() => {
              const hold = videoHold.current;
              if (hold) resetVideoHold(hold);
              setError('当前设备无法打开相机，可以从相册选择');
            }}
          />
        )}
        {selected && !video && <Image source={{ uri: selected.uri }} style={StyleSheet.absoluteFill} resizeMode="contain" resizeMethod="resize" />}
        {selected && video && <View style={styles.center}><Text style={styles.title}>视频已拍摄</Text><Text style={styles.hint}>{selected.name}</Text></View>}
        {!selected && !permission?.granted && busy !== 'gallery' && (
          <View style={styles.center}>
            <Text style={styles.hint}>启用相机权限后即可拍摄</Text>
            <TextButton label={permission?.canAskAgain === false ? '打开系统设置' : '启用相机'} onPress={() => {
              const action = permission?.canAskAgain === false ? Linking.openSettings() : requestPermission();
              void action.catch(() => setError('无法打开相机权限设置'));
            }} />
          </View>
        )}
        {!selected && problem && usingCamera && <Text pointerEvents="none" style={styles.problemHint}>请将完整题目拍清楚</Text>}
        {busy === 'video-start' && <Text pointerEvents="none" style={styles.recording}>正在启动录像</Text>}
        {busy === 'video' && <Text pointerEvents="none" style={styles.recording}>● 正在录制</Text>}
        {(busy === 'photo' || busy === 'stopping' || busy === 'gallery') && <ActivityIndicator color="#fff" style={StyleSheet.absoluteFill} />}
      </View>
      {error ? (
        <View style={styles.errorRow}>
          <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
          {error.includes('启用麦克风权限') && <TextButton label="打开设置" onPress={() => void Linking.openSettings().catch(() => {})} />}
        </View>
      ) : null}
      {selected && reviewIndex !== null ? (
        <View>
          {capture.length > 1 && (
            <View style={styles.pageControls}>
              <TextButton label="上一页" onPress={() => setReviewIndex(reviewIndex - 1)} disabled={reviewIndex === 0} />
              <Text style={styles.hint}>{reviewIndex + 1} / {capture.length}</Text>
              <TextButton label="下一页" onPress={() => setReviewIndex(reviewIndex + 1)} disabled={reviewIndex === capture.length - 1} />
            </View>
          )}
          <View style={styles.footer}>
            <TextButton label={problem ? '移除此页' : '重选'} onPress={removeSelection} />
            {problem && canAddPage && <TextButton label="继续拍摄" onPress={() => { setReviewIndex(null); setReady(false); }} />}
            <TextButton
              label={problem ? '解答此题' : capture.length > 1 ? `使用 ${capture.length} 个文件` : '使用'}
              onPress={submit}
              primary
            />
          </View>
        </View>
      ) : (
        <View style={styles.controls}>
          <View style={styles.footer}>
            <TextButton label="相册" disabled={!!busy || !canAddPage} onPress={() => void openGallery()} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="拍摄"
              accessibilityHint={problem ? '轻触拍照' : '轻触拍照，按住录像'}
              disabled={!holdingShutter && (!ready || !usingCamera || Boolean(busy) || !canAddPage)}
              onPressIn={() => { skipPhoto.current = false; }}
              onPress={() => { if (!skipPhoto.current) void takePhoto(); }}
              onLongPress={problem ? undefined : () => void startVideoHold()}
              onPressOut={stopVideo}
              delayLongPress={300}
              style={[styles.shutter, !holdingShutter && (!ready || !usingCamera || !canAddPage) && styles.disabled]}
            >
              <View style={[styles.shutterCenter, holdingShutter && styles.videoCenter, busy === 'video' && styles.recordingCenter]} />
            </Pressable>
            <TextButton label={problem && capture.length ? `查看 ${capture.length} 页` : '翻转'} disabled={!!busy || (!usingCamera && !capture.length)} onPress={() => {
              if (problem && capture.length) {
                setReviewIndex(capture.length - 1);
                setReady(false);
                return;
              }
              setReady(false);
              setFacing(facing === 'back' ? 'front' : 'back');
              setTorch(false);
            }} />
          </View>
          {!problem && <Text style={styles.videoHint}>{holdingShutter ? '松开结束 · 最长 30 秒' : '轻触拍照，按住录像'}</Text>}
        </View>
      )}
    </SafeAreaView>
  );
}

function TextButton({ label, onPress, disabled, primary, selected }: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
  selected?: boolean;
}) {
  return (
    <Pressable accessibilityRole={selected === undefined ? 'button' : 'tab'} accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.button, selected && styles.selected, primary && styles.primary, (disabled || pressed) && styles.disabled]}>
      <Text style={[styles.buttonText, primary && styles.primaryText]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#111214' },
  header: { minHeight: 54, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerSpace: { width: 62 },
  modeTabs: { flexDirection: 'row', gap: 2 },
  stage: { flex: 1, backgroundColor: '#08090b', overflow: 'hidden' },
  title: { color: '#fff', fontSize: 16, fontWeight: '600' },
  hint: { color: '#c7c9cd', fontSize: 14, textAlign: 'center' },
  center: { flex: 1, padding: 24, alignItems: 'center', justifyContent: 'center', gap: 12 },
  problemHint: { position: 'absolute', bottom: 20, alignSelf: 'center', color: '#fff', backgroundColor: '#1a1b1fcc', overflow: 'hidden', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 7 },
  controls: { gap: 6, paddingTop: 10 },
  pageControls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 },
  footer: { minHeight: 80, flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', paddingHorizontal: 16 },
  button: { minWidth: 58, minHeight: 44, paddingHorizontal: 10, justifyContent: 'center', alignItems: 'center', borderRadius: 12 },
  buttonText: { color: '#f4f4f5', fontSize: 14, fontWeight: '600' },
  selected: { backgroundColor: '#27292d' },
  primary: { backgroundColor: '#f5f5f6', paddingHorizontal: 22 },
  primaryText: { color: '#151618' },
  shutter: { width: 66, height: 66, borderRadius: 33, borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  shutterCenter: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#fff' },
  videoCenter: { backgroundColor: '#fb585d' },
  recordingCenter: { width: 28, height: 28, borderRadius: 8 },
  recording: { position: 'absolute', top: 14, alignSelf: 'center', color: '#fff', backgroundColor: '#ad272b', overflow: 'hidden', borderRadius: 10, paddingHorizontal: 9, paddingVertical: 4, fontSize: 12 },
  videoHint: { textAlign: 'center', color: '#c7c9cd', fontSize: 12, paddingBottom: 10 },
  errorRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap' },
  error: { textAlign: 'center', color: '#ff9a96', margin: 10, fontSize: 13 },
  disabled: { opacity: 0.45 },
});
