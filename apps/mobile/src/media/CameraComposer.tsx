import { requireOptionalNativeModule } from 'expo';
import { CameraView, useCameraPermissions, useMicrophonePermissions, type CameraType } from 'expo-camera';
import { Flashlight, Images, RefreshCw, X } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, findNodeHandle, Image, Linking, Modal, Platform, Pressable, StatusBar, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { AndroidSystemBars } from '../system/android-system-bars';
import { useMobileTheme } from '../theme/mobile-theme';
import { CameraPhotoReview } from '../vision/camera-photo-review';
import { CameraQuestionReview, type CameraQuestionViewState } from '../vision/camera-question-review';
import { CAMERA_PAGE_LIMIT, type CameraFollowUpInput, type CameraSubmitDetails, type CameraVisionOptions } from '../vision/camera-vision-api';
import { useCameraVision } from '../vision/use-camera-vision';
import { deleteCapture, fromCapture, pickImageAttachments, type CameraMode, type ChatLocalAttachment } from './attachments';

type Props = {
  visible: boolean;
  mode: CameraMode;
  onClose: () => void;
  onSubmit: (attachments: ChatLocalAttachment[], mode: CameraMode, details?: CameraSubmitDetails) => void;
  options?: CameraVisionOptions;
};

const VIDEO_MAX_SECONDS = 30;
const VIDEO_MAX_BYTES = 20 * 1024 * 1024;
const cameraBackground = '#000';
const cameraForeground = '#fff';
const cameraAccent = '#ffda65';
const zoomSteps = [1, 2, 3, 4];
const singleFrame = { x: 0.045, y: 0.335, width: 0.91, height: 0.33 };
const albumFrame = { x: 0, y: 0, width: 1, height: 1 };
const captureModes = [{ id: 'camera', label: '相机' }, { id: 'problem', label: '拍题' }] as const;

type CameraCapabilities = { maxZoomRatio: number; hasFlash: boolean };

function singlePhotoFrame(viewRatio: number, imageRatio: number) {
  const horizontal = Math.min(1, viewRatio / imageRatio);
  const vertical = Math.min(1, imageRatio / viewRatio);
  const width = singleFrame.width * horizontal;
  const height = singleFrame.height * vertical;
  return { x: (1 - width) / 2, y: (1 - height) / 2, width, height };
}
const nativeCamera = Platform.OS === 'android' ? requireOptionalNativeModule<{
  getCapabilities(viewTag: number): Promise<CameraCapabilities | null>;
}>('DeeixCamera') : null;

type VideoHold = {
  view?: CameraView;
  released?: boolean;
  startTimer?: ReturnType<typeof setTimeout>;
  retryStop?: ReturnType<typeof setTimeout>;
};

export function CameraComposer({ visible, ...props }: Props) {
  const requestClose = useRef<(() => void) | undefined>(undefined);
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" statusBarTranslucent navigationBarTranslucent
      supportedOrientations={['portrait', 'landscape']}
      onRequestClose={() => (requestClose.current ?? props.onClose)()}>
      {visible && (
        <SafeAreaProvider style={styles.fill}>
          <CameraSession {...props} requestClose={requestClose} />
        </SafeAreaProvider>
      )}
    </Modal>
  );
}

type CameraScreenProps = Omit<Props, 'visible'> & { requestClose: { current: (() => void) | undefined } };

function CameraSession(props: CameraScreenProps) {
  const [activeMode, setActiveMode] = useState(props.mode);
  return <CameraScreen key={activeMode} {...props} mode={activeMode} onModeChange={setActiveMode} />;
}

function CameraScreen({ mode, options, requestClose, onClose, onSubmit, onModeChange }: CameraScreenProps & { onModeChange: (mode: CameraMode) => void }) {
  const [permission, requestPermission, refreshPermission] = useCameraPermissions();
  const [microphone, requestMicrophone, refreshMicrophone] = useMicrophonePermissions();
  const [foreground, setForeground] = useState(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  const [facing, setFacing] = useState<CameraType>('back');
  const [captureMode, setCaptureMode] = useState<'picture' | 'video'>('picture');
  const [ready, setReady] = useState(false);
  const [torch, setTorch] = useState(false);
  const [capabilities, setCapabilities] = useState<CameraCapabilities | null>(null);
  const [zoomRatio, setZoomRatio] = useState(1);
  const [single, setSingle] = useState(false);
  const [galleryThumbnail, setGalleryThumbnail] = useState<string>();
  const [previewSpace, setPreviewSpace] = useState({ width: 0, height: 0 });
  const [busy, setBusy] = useState<'photo' | 'video-start' | 'video' | 'stopping' | 'gallery' | 'permission' | null>(null);
  const [reviewIndex, setReviewIndex] = useState<number | null>(null);
  const [photoDraft, setPhotoDraft] = useState('');
  const [error, setError] = useState('');
  const [keyboardInset, setKeyboardInset] = useState(0);
  const camera = useRef<CameraView>(null);
  const cameraHost = useRef<View>(null);
  const active = useRef(true);
  const owningCapture = useRef(new Set<string>());
  const inFlight = useRef(false);
  const videoHold = useRef<VideoHold | null>(null);
  const skipPhoto = useRef(false);
  const requestedCamera = useRef(false);
  const replaceIndex = useRef<number | undefined>(undefined);
  const reviewBack = useRef<(() => boolean) | undefined>(undefined);
  const workspace = useRef<CameraQuestionViewState>({ picks: {}, sources: {}, reading: {}, offsets: {} });
  const problem = mode === 'problem';
  const vision = useCameraVision(problem, options);
  const capture = vision.pages;
  const { dark, colors } = useMobileTheme();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const compact = height < 620;
  const landscape = width > height && width >= 520;
  const previewRatio = landscape ? 4 / 3 : 3 / 4;
  const previewWidth = Math.min(previewSpace.width, previewSpace.height * previewRatio);

  requestClose.current = () => { if (!reviewBack.current?.()) close(); };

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
    vision.stop();
    videoHold.current?.view?.stopRecording();
    onClose();
  }

  function reviewCapture(uri: string, video = false, imageRatio = previewRatio) {
    if (!active.current) {
      deleteCapture(uri);
      return;
    }
    owningCapture.current.add(uri);
    setReady(false);
    const index = replaceIndex.current ?? capture.length;
    replaceIndex.current = undefined;
    workspace.current.position = 'split';
    const frame = problem && single ? singlePhotoFrame(previewSpace.height ? previewSpace.width / previewSpace.height : previewRatio, imageRatio) : undefined;
    vision.addAttachments([fromCapture(uri, video)], index, frame);
    setReviewIndex(index);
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
      reviewCapture(photo.uri, false, photo.width > 0 && photo.height > 0 ? photo.width / photo.height : previewRatio);
    } catch {
      if (active.current) setError('拍摄失败，请重试');
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(null);
    }
  }

  function readCameraCapabilities(view: CameraView) {
    if (!nativeCamera) return;
    const tag = findNodeHandle(cameraHost.current);
    if (tag === null) return;
    void nativeCamera.getCapabilities(tag).then((result) => {
      if (camera.current !== view || !active.current || !result) return;
      setCapabilities(result);
      setZoomRatio((ratio) => ratio <= result.maxZoomRatio ? ratio : 1);
      if (!result.hasFlash) setTorch(false);
    }).catch(() => {});
  }

  function flipCamera() {
    setReady(false);
    setCapabilities(null);
    setZoomRatio(1);
    setTorch(false);
    setFacing(facing === 'back' ? 'front' : 'back');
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
    const available = problem ? CAMERA_PAGE_LIMIT - capture.length : 10;
    if (!available) return;
    inFlight.current = true;
    setReady(false);
    setBusy('gallery');
    setError('');
    try {
      const files = await pickImageAttachments({ imagesOnly: problem, multiple: available > 1, limit: available });
      if (files.length && active.current) {
        const image = files.find((file) => file.mimeType?.startsWith('image/'));
        if (image) setGalleryThumbnail(image.uri);
        setReady(false);
        const index = replaceIndex.current ?? capture.length;
        replaceIndex.current = undefined;
        workspace.current.position = 'split';
        vision.addAttachments(files.slice(0, available), index, problem && single ? albumFrame : undefined);
        setReviewIndex(index);
      }
    } catch {
      if (active.current) setError('无法打开相册，请重试');
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(null);
    }
  }

  function removeSelection(retake = false) {
    if (reviewIndex === null) return;
    const removed = problem ? capture.slice(reviewIndex, reviewIndex + 1) : capture;
    vision.removePages(removed.map((page) => page.id));
    for (const { attachment } of removed) {
      if (owningCapture.current.delete(attachment.uri)) deleteCapture(attachment.uri);
    }
    const remaining = capture.length - removed.length;
    if (!problem) setPhotoDraft('');
    if (retake && problem) replaceIndex.current = reviewIndex;
    setReviewIndex(!retake && remaining ? Math.min(reviewIndex, remaining - 1) : null);
    setReady(false);
  }

  function submit(prompt?: string) {
    if (!capture.length || !active.current) return;
    const details = vision.submitDetails(prompt);
    owningCapture.current.clear();
    active.current = false;
    vision.stop();
    onSubmit(capture.map(({ attachment }) => attachment), mode, details);
  }

  function followUp(context: Omit<CameraFollowUpInput, 'pages'>) {
    const pages = vision.followUpPages(context.pageIds ?? context.regions.map(({ pageId }) => pageId));
    if (!options?.onFollowUp?.({ ...context, pages })) return false;
    for (const { attachment } of pages) owningCapture.current.delete(attachment.uri);
    active.current = false;
    vision.stop();
    return true;
  }

  const selected = reviewIndex === null ? undefined : capture[reviewIndex];
  const video = selected?.attachment.mimeType?.startsWith('video/');
  const usingCamera = permission?.granted && foreground && !selected && busy !== 'gallery';
  const canAddPage = !problem || capture.length < CAMERA_PAGE_LIMIT;
  const holdingShutter = busy === 'video-start' || busy === 'video' || busy === 'stopping';
  const showTorch = usingCamera && (capabilities?.hasFlash ?? (Platform.OS === 'ios' && facing === 'back'));
  const maxZoomRatio = capabilities?.maxZoomRatio ?? 1;
  const availableZoomSteps = zoomSteps.filter((ratio) => ratio <= maxZoomRatio);
  const shutterDisabled = !holdingShutter && (!ready || !usingCamera || Boolean(busy) || !canAddPage);
  const latestPage = capture.at(-1)?.attachment;
  const thumbnail = galleryThumbnail ?? (latestPage?.mimeType?.startsWith('image/') ? latestPage.uri : undefined);
  if (selected && reviewIndex !== null && (problem || !video)) return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.root, { backgroundColor: colors.background }]}>
      {Platform.OS === 'android' ? <AndroidSystemBars dark={dark} backgroundColor={colors.background} onKeyboardInset={setKeyboardInset} /> : <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />}
      <View style={[styles.fill, { marginBottom: keyboardInset }]}>
        {problem ? (
          <CameraQuestionReview page={selected} index={reviewIndex} vision={vision} options={options} colors={colors} reviewBack={reviewBack} workspace={workspace}
            onClose={close} onPage={setReviewIndex} onRemove={() => removeSelection()} onRetake={() => removeSelection(true)}
            onAdd={canAddPage ? () => { replaceIndex.current = undefined; setReviewIndex(null); setReady(false); } : undefined}
            onSendOriginal={() => submit()} onFollowUp={options?.onFollowUp ? followUp : undefined} />
        ) : (
          <CameraPhotoReview page={selected} count={capture.length} index={reviewIndex} colors={colors} draft={photoDraft} onDraft={setPhotoDraft}
            onPage={setReviewIndex} onClose={close} onRetake={() => removeSelection(true)} onSubmit={submit} />
        )}
      </View>
    </SafeAreaView>
  );
  return (
    <SafeAreaView edges={problem ? ['bottom', 'left', 'right'] : ['top', 'bottom', 'left', 'right']} style={styles.root}>
      {Platform.OS === 'android' ? <AndroidSystemBars dark backgroundColor={cameraBackground} /> : <StatusBar barStyle="light-content" />}
      <View pointerEvents="box-none" style={[styles.header, problem && [styles.floatingHeader, { top: insets.top + 4 }]]}>
        <CameraIconButton label="关闭相机" onPress={close}><X color={cameraForeground} size={29} strokeWidth={2.2} /></CameraIconButton>
        {!problem && <Text accessibilityRole="header" style={styles.headerTitle}>智能相机</Text>}
        {showTorch ? (
          <CameraIconButton label={torch ? '关闭手电筒' : '开启手电筒'} selected={torch} disabled={!ready && !holdingShutter}
            onPress={() => setTorch((enabled) => !enabled)}>
            <Flashlight color={torch ? cameraAccent : cameraForeground} size={26} strokeWidth={2} />
          </CameraIconButton>
        ) : <View style={styles.iconButton} />}
      </View>
      <View style={[styles.cameraBody, landscape && styles.landscapeBody]}>
        <View style={styles.stageSlot} onLayout={({ nativeEvent: { layout } }) => {
          setPreviewSpace((current) => current.width === layout.width && current.height === layout.height
            ? current : { width: layout.width, height: layout.height });
        }}>
          <View style={[styles.stage, problem ? styles.questionStage : { width: previewWidth, height: previewWidth / previewRatio }]}>
            {usingCamera && previewWidth > 0 && (
              <View ref={cameraHost} collapsable={false} style={StyleSheet.absoluteFill}>
                <CameraView
                  key={`${captureMode}-${facing}`}
                  ref={camera}
                  style={StyleSheet.absoluteFill}
                  facing={facing}
                  mode={captureMode}
                  pictureSize={Platform.OS === 'android' ? '2048x1536' : undefined}
                  videoQuality="720p"
                  enableTorch={torch}
                  zoom={zoomRatio === 1 ? 0 : zoomRatio / maxZoomRatio}
                  onCameraReady={() => {
                    if (camera.current) readCameraCapabilities(camera.current);
                    if (captureMode === 'picture') setReady(true);
                    else if (videoHold.current) void recordVideo(videoHold.current);
                  }}
                  onMountError={() => {
                    const hold = videoHold.current;
                    if (hold) resetVideoHold(hold);
                    setError('当前设备无法打开相机，可以从相册选择');
                  }}
                />
              </View>
            )}
            {selected && video && <View style={styles.center}><Text style={styles.title}>视频已拍摄</Text><Text style={styles.hint}>{selected.attachment.name}</Text></View>}
            {!selected && !permission?.granted && busy !== 'gallery' && (
              <View style={styles.center}>
                <Text style={styles.hint}>启用相机权限后即可拍摄</Text>
                <TextButton label={permission?.canAskAgain === false ? '打开系统设置' : '启用相机'} onPress={() => {
                  const action = permission?.canAskAgain === false ? Linking.openSettings() : requestPermission();
                  void action.catch(() => setError('无法打开相机权限设置'));
                }} />
              </View>
            )}
            {problem && usingCamera && ready && <ProblemViewfinder single={single} />}
            {problem && <View pointerEvents="none" style={[styles.statusShade, { height: insets.top + 80 }]}>
              <Svg width="100%" height="100%"><Defs><LinearGradient id="shade" x1="0" x2="0" y1="0" y2="1">
                <Stop offset="0" stopColor="#000" stopOpacity={0.55} /><Stop offset="1" stopColor="#000" stopOpacity={0} />
              </LinearGradient></Defs><Rect width="100%" height="100%" fill="url(#shade)" /></Svg>
            </View>}
            {problem && !selected && capture.length > 0 && (
              <Pressable accessibilityRole="button" accessibilityLabel={`查看已拍摄的 ${capture.length} 页`} disabled={!!busy}
                onPress={() => { setReviewIndex(capture.length - 1); setReady(false); }}
                style={({ pressed }) => [styles.pageBadge, { top: insets.top + 64 }, (pressed || busy) && styles.disabled]}>
                <Text style={styles.pageBadgeText}>已拍 {capture.length} 页</Text>
              </Pressable>
            )}
            {usingCamera && ready && availableZoomSteps.length > 1 && (
              <View style={[styles.zoomStops, problem && styles.questionZoom]}>
                {availableZoomSteps.map((ratio) => (
                  <Pressable key={ratio} accessibilityRole="button" accessibilityLabel={`${ratio} 倍`}
                    accessibilityState={{ selected: ratio === zoomRatio, disabled: !!busy }} disabled={!!busy}
                    onPress={() => setZoomRatio(ratio)}
                    style={({ pressed }) => [styles.zoomStop, ratio === zoomRatio && styles.zoomSelected, pressed && styles.disabled]}>
                    <Text style={[styles.zoomLabel, ratio === zoomRatio && styles.activeLabel]}>{ratio}x</Text>
                  </Pressable>
                ))}
              </View>
            )}
            {problem && !selected && <View style={styles.scopeTabs} accessibilityRole="tablist">
              {[true, false].map((one) => <Pressable key={String(one)} accessibilityRole="tab" disabled={!!busy}
                accessibilityState={{ selected: one === single }} onPress={() => setSingle(one)}
                style={[styles.scopeTab, one === single && styles.activeScopeTab]}>
                <Text style={[styles.scopeLabel, one === single && styles.activeScopeLabel]}>{one ? '搜单题' : '搜整页'}</Text>
              </Pressable>)}
            </View>}
            {busy === 'video-start' && <Text pointerEvents="none" style={styles.recording}>正在启动录像</Text>}
            {busy === 'video' && <Text pointerEvents="none" style={styles.recording}>● 正在录制</Text>}
            {(busy === 'photo' || busy === 'stopping' || busy === 'gallery') && <ActivityIndicator color={cameraForeground} style={StyleSheet.absoluteFill} />}
          </View>
        </View>
        <View style={landscape && styles.landscapePanel}>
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
                <TextButton label="重选" onPress={() => removeSelection(true)} />
                <TextButton label={capture.length > 1 ? `使用 ${capture.length} 个文件` : '使用'}
                  onPress={() => submit(photoDraft.trim() || undefined)} primary />
              </View>
            </View>
          ) : (
            <View style={styles.controls}>
              <View style={styles.modeTabs} accessibilityRole="tablist">
                {captureModes.map(({ id, label }) => {
                  const selected = mode === id;
                  const disabled = !!busy || (capture.length > 0 && !selected);
                  return (
                    <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected, disabled }}
                      disabled={disabled} onPress={() => onModeChange(id)}
                      style={({ pressed }) => [styles.modeTab, (pressed || (disabled && !selected)) && styles.disabled]}>
                      <Text style={[styles.modeLabel, selected && styles.activeLabel]}>{label}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <View style={[styles.footer, compact && styles.compactFooter, landscape && styles.landscapeFooter]}>
                <CameraIconButton label="从相册选择" tile disabled={!!busy || !canAddPage} onPress={() => void openGallery()}>
                  <Images size={24} color={cameraForeground} strokeWidth={1.7} />
                  {thumbnail && <Image key={thumbnail} source={{ uri: thumbnail }} resizeMode="cover" style={StyleSheet.absoluteFill} />}
                </CameraIconButton>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="拍摄"
                  accessibilityHint={problem ? '轻触拍照' : '轻触拍照，按住录像'}
                  accessibilityState={{ disabled: shutterDisabled }}
                  disabled={shutterDisabled}
                  onPressIn={() => { skipPhoto.current = false; }}
                  onPress={() => { if (!skipPhoto.current) void takePhoto(); }}
                  onLongPress={problem ? undefined : () => void startVideoHold()}
                  onPressOut={stopVideo}
                  delayLongPress={300}
                  style={({ pressed }) => [styles.shutter, compact && styles.compactShutter,
                    (shutterDisabled || (pressed && !holdingShutter)) && styles.disabled]}
                >
                  <View style={[styles.shutterCenter, compact && styles.compactShutterCenter,
                    problem && styles.questionShutter, holdingShutter && styles.videoCenter, busy === 'video' && styles.recordingCenter]} />
                </Pressable>
                <CameraIconButton label="翻转相机" tile disabled={!!busy || !usingCamera} onPress={flipCamera}>
                  <RefreshCw size={25} color={cameraForeground} strokeWidth={2.15} />
                </CameraIconButton>
              </View>
              {!problem && <Text style={styles.videoHint}>{holdingShutter ? '松开结束 · 最长 30 秒' : '轻触拍照，按住录像'}</Text>}
            </View>
          )}
        </View>
      </View>
    </SafeAreaView>
  );
}

function CameraIconButton({ label, onPress, disabled, selected, tile, children }: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
  tile?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected }}
      disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.iconButton, tile && styles.controlTile, (disabled || pressed) && styles.disabled]}>
      {children}
    </Pressable>
  );
}

function ProblemViewfinder({ single }: { single: boolean }) {
  if (!single) return <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.grid]}>
    {(['33.333%', '66.667%'] as const).map((position) => <View key={position} style={StyleSheet.absoluteFill}>
      <View style={[styles.guideVertical, { left: position }]} /><View style={[styles.guideHorizontal, { top: position }]} />
    </View>)}
    <Text style={styles.viewfinderHint}>平行纸面，文字对齐参考线{'\n'}请尽量包含题号</Text>
  </View>;
  return (
    <View pointerEvents="none" style={styles.viewfinderSlot}>
      <View style={styles.viewfinder}>
        <View style={[styles.viewfinderCorner, styles.topLeft]} />
        <View style={[styles.viewfinderCorner, styles.topRight]} />
        <View style={[styles.viewfinderCorner, styles.bottomLeft]} />
        <View style={[styles.viewfinderCorner, styles.bottomRight]} />
        <Text style={styles.viewfinderHint}>平行纸面拍照{'\n'}题目放在框内，识别更准</Text>
      </View>
    </View>
  );
}

function TextButton({ label, onPress, disabled, primary }: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.button, primary && styles.primary, (disabled || pressed) && styles.disabled]}>
      <Text style={[styles.buttonText, primary && styles.primaryText]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: cameraBackground },
  fill: { flex: 1 },
  header: { minHeight: 60, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerTitle: { color: cameraForeground, fontSize: 23, fontWeight: '700' },
  floatingHeader: { position: 'absolute', left: 0, right: 0, minHeight: 44, zIndex: 2 },
  questionStage: { height: '100%', width: '100%', borderBottomLeftRadius: 20, borderBottomRightRadius: 20 },
  statusShade: { position: 'absolute', top: 0, left: 0, right: 0 },
  iconButton: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  controlTile: { width: 52, height: 52, borderRadius: 14, backgroundColor: '#1b1b1b', overflow: 'hidden' },
  cameraBody: { flex: 1 },
  landscapeBody: { flexDirection: 'row' },
  landscapePanel: { width: 196, justifyContent: 'center' },
  stageSlot: { flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  stage: { backgroundColor: '#08090b', overflow: 'hidden' },
  title: { color: cameraForeground, fontSize: 16, fontWeight: '600' },
  hint: { color: '#c7c9cd', fontSize: 14, textAlign: 'center' },
  center: { flex: 1, padding: 24, alignItems: 'center', justifyContent: 'center', gap: 12 },
  viewfinderSlot: { ...StyleSheet.absoluteFill, justifyContent: 'center', alignItems: 'center' },
  viewfinder: { width: '91%', height: '33%', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18 },
  grid: { alignItems: 'center', justifyContent: 'center' },
  guideVertical: { position: 'absolute', top: 0, bottom: 0, width: StyleSheet.hairlineWidth, backgroundColor: '#ffffff65' },
  guideHorizontal: { position: 'absolute', left: 0, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: '#ffffff65' },
  scopeTabs: { position: 'absolute', bottom: 12, alignSelf: 'center', flexDirection: 'row', padding: 3, borderRadius: 24, backgroundColor: '#15151599' },
  scopeTab: { minWidth: 78, minHeight: 36, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  activeScopeTab: { backgroundColor: '#fff' },
  scopeLabel: { fontSize: 14, color: '#fff' },
  activeScopeLabel: { fontWeight: '700', color: '#171717' },
  questionZoom: { bottom: 60 },
  viewfinderCorner: { position: 'absolute', borderColor: cameraForeground, width: '13.5%', height: '28%' },
  topLeft: { top: 0, left: 0, borderTopWidth: 2, borderLeftWidth: 2, borderTopLeftRadius: 24 },
  topRight: { top: 0, right: 0, borderTopWidth: 2, borderRightWidth: 2, borderTopRightRadius: 24 },
  bottomLeft: { bottom: 0, left: 0, borderBottomWidth: 2, borderLeftWidth: 2, borderBottomLeftRadius: 24 },
  bottomRight: { bottom: 0, right: 0, borderBottomWidth: 2, borderRightWidth: 2, borderBottomRightRadius: 24 },
  viewfinderHint: { color: cameraForeground, fontSize: 16, lineHeight: 25, textAlign: 'center',
    textShadowColor: '#000a', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 4 },
  pageBadge: { position: 'absolute', top: 8, left: 8, minHeight: 44, justifyContent: 'center', paddingHorizontal: 12,
    borderRadius: 10, backgroundColor: '#0009' },
  pageBadgeText: { color: cameraForeground, fontSize: 13, fontWeight: '600' },
  zoomStops: { position: 'absolute', bottom: 10, alignSelf: 'center', flexDirection: 'row', gap: 4 },
  zoomStop: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  zoomSelected: { backgroundColor: '#0007' },
  zoomLabel: { color: cameraForeground, fontSize: 15, fontWeight: '700', textShadowColor: '#000c',
    textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 4 },
  controls: { gap: 5, paddingTop: 5, paddingBottom: 10 },
  modeTabs: { flexDirection: 'row', justifyContent: 'center', gap: 2 },
  modeTab: { minHeight: 44, minWidth: 68, justifyContent: 'center', alignItems: 'center' },
  modeLabel: { color: cameraForeground, fontSize: 15, fontWeight: '700' },
  activeLabel: { color: cameraAccent },
  pageControls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 },
  footer: { minHeight: 86, flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', paddingHorizontal: 16 },
  compactFooter: { minHeight: 66 },
  landscapeFooter: { paddingHorizontal: 6 },
  button: { minWidth: 58, minHeight: 44, paddingHorizontal: 10, justifyContent: 'center', alignItems: 'center', borderRadius: 12 },
  buttonText: { color: '#f4f4f5', fontSize: 14, fontWeight: '600' },
  primary: { backgroundColor: '#f5f5f6', paddingHorizontal: 22 },
  primaryText: { color: '#151618' },
  shutter: { width: 78, height: 78, borderRadius: 39, borderWidth: 3.5, borderColor: cameraForeground, alignItems: 'center', justifyContent: 'center' },
  shutterCenter: { width: 65, height: 65, borderRadius: 33, backgroundColor: cameraForeground },
  questionShutter: { backgroundColor: '#129bf3' },
  compactShutter: { width: 64, height: 64, borderRadius: 32 },
  compactShutterCenter: { width: 52, height: 52, borderRadius: 26 },
  videoCenter: { backgroundColor: '#fb585d' },
  recordingCenter: { width: 28, height: 28, borderRadius: 8 },
  recording: { position: 'absolute', top: 14, alignSelf: 'center', color: cameraForeground, backgroundColor: '#ad272b', overflow: 'hidden', borderRadius: 10, paddingHorizontal: 9, paddingVertical: 4, fontSize: 12 },
  videoHint: { textAlign: 'center', color: '#c7c9cd', fontSize: 12 },
  errorRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap' },
  error: { textAlign: 'center', color: '#ff9a96', margin: 10, fontSize: 13 },
  disabled: { opacity: 0.45 },
});
