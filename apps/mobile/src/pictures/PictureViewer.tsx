import { Directory, EncodingType, File } from 'expo-file-system';
import { shareAsync } from 'expo-sharing';
import { ArrowUp, Check, Download, Pencil, Share2, Undo2, WandSparkles } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo, ActivityIndicator, Alert, Animated, Easing, Image, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable,
  StatusBar, StyleSheet, Text, TextInput, View, useWindowDimensions, type GestureResponderEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Image as SvgImage, Path } from 'react-native-svg';
import { IconButton, TextButton } from '../chat/ui/controls';
import type { ChatTheme } from '../chat/ui/theme';
import type { ComposerPictureFollowUp } from '../composer/composer-contract';
import { fileIDFromContentURL } from '../chat/ui/message-attachment-source';
import type { MobileSession } from '../session/types';
import { AndroidSystemBars } from '../system/android-system-bars';
import { createSessionCacheFile, discardSessionCacheFile } from '../workspace/session-cache';
import { copyNamedPicture, loadPicture, pictureAttachment, pictureName, type PictureSource } from './picture-file';
import { containPicture, pictureOrigin } from './picture-motion';

export type { PictureFrame, PictureSource } from './picture-file';

type LoadedPicture = Awaited<ReturnType<typeof loadPicture>> & { width: number; height: number };
type Stroke = { color: string; path: string; width: number };
type Action = 'share' | 'save' | 'send' | 'draft';

type PictureFollowUp = {
  temporary: boolean;
  busy: boolean;
  disabled: boolean;
  onSend: (input: ComposerPictureFollowUp, current: () => boolean) => Promise<boolean>;
  onDraft: (input: ComposerPictureFollowUp) => (() => void) | undefined;
};

const toolSize = 46;

const colors: ChatTheme = {
  background: '#131313', surface: '#222220', foreground: '#f7f6f1', muted: '#e3e2dc',
  subtle: '#a8a7a0', border: '#3d3c37', bubble: '#373633', accent: '#e3dac5', accentSurface: '#3b362d',
  danger: '#ffa59a', scrim: '#131313e8', inverse: '#171715',
};

const brushes = [
  { color: '#ffe05c', label: '黄色画笔' },
  { color: '#ff645b', label: '红色画笔' },
  { color: '#61a7ff', label: '蓝色画笔' },
  { color: '#ffffff', label: '白色画笔' },
];

function motion(value: Animated.Value, toValue: number, reduceMotion: boolean, duration: number) {
  return Animated.timing(value, { toValue, duration: reduceMotion ? 0 : duration, useNativeDriver: true, easing: Easing.bezier(0.2, 0.75, 0.25, 1) });
}

function captureCanvas(svg: Svg, width: number, height: number): Promise<string> {
  const scale = Math.min(1, 4096 / Math.max(width, height), Math.sqrt(4_000_000 / (width * height)));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('无法导出标注，请重试。')), 10_000);
    svg.toDataURL((base64) => {
      clearTimeout(timer);
      if (base64) resolve(base64);
      else reject(new Error('无法导出标注，请重试。'));
    }, { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
  });
}

export function PictureViewer({ source, session, onClose, followUp, onModelEdit }: {
  source: PictureSource; session: MobileSession; onClose: () => void; followUp?: PictureFollowUp;
  onModelEdit?: () => void;
}) {
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [available, setAvailable] = useState<{ width: number; height: number }>();
  const [reduceMotion, setReduceMotion] = useState<boolean>();
  const [picture, setPicture] = useState<LoadedPicture>();
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [error, setError] = useState('');
  const [action, setAction] = useState<Action>();
  const [prompt, setPrompt] = useState('');
  const [keyboardInset, setKeyboardInset] = useState(0);
  const [promptHeight, setPromptHeight] = useState(toolSize);
  const [followUpError, setFollowUpError] = useState('');
  const [footerHeight, setFooterHeight] = useState(0);
  const [painting, setPainting] = useState(false);
  const [ink, setInk] = useState(brushes[0].color);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [annotationSource, setAnnotationSource] = useState<File>();
  const [annotationReady, setAnnotationReady] = useState(false);
  const [imageReady, setImageReady] = useState(false);
  const [overlay] = useState(() => new Animated.Value(0));
  const [imageMotion] = useState(() => new Animated.Value(0));
  const closing = useRef(false);
  const onKeyboardInset = useCallback((height: number) => {
    if (!closing.current) setKeyboardInset(height);
  }, []);
  const mounted = useRef(true);
  const preparingAnnotation = useRef(false);
  const working = useRef(false);
  const canvas = useRef<Svg>(null);
  const livePath = useRef<Path>(null);
  const stroke = useRef<(Stroke & { previousX: number; previousY: number }) | null>(null);
  const markFile = useRef<File>(undefined);
  const initialLandscape = useRef(window.width > window.height);
  const frameSize = available ?? window;
  const top = insets.top + 52;
  const bottom = insets.bottom + 12 + (painting || followUp ? footerHeight || 54 : 0);
  const viewport = {
    x: insets.left + 10, y: top, width: Math.max(1, frameSize.width - insets.left - insets.right - 20),
    height: Math.max(1, frameSize.height - top - bottom),
  };
  const frame = picture ? containPicture(viewport, picture) : undefined;
  const sourceFrame = initialLandscape.current === (window.width > window.height) ? source.frame : undefined;
  const start = frame ? pictureOrigin(frame, sourceFrame, frameSize) : undefined;
  const toolbarOpacity = overlay.interpolate({ inputRange: [0, 0.56, 1], outputRange: [0, 1, 1] });
  const title = picture?.name ?? pictureName(source);
  const busy = Boolean(action);
  const toolsDisabled = !imageReady || busy;
  const followUpDisabled = toolsDisabled || followUp?.busy || followUp?.disabled;
  const sendDisabled = followUpDisabled || !prompt.trim();

  useEffect(() => {
    mounted.current = true;
    let cleared = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (!cleared) setReduceMotion(value); }, () => setReduceMotion(false));
    const setting = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      cleared = true;
      mounted.current = false;
      setting.remove();
      discardSessionCacheFile(markFile.current);
      overlay.stopAnimation();
      imageMotion.stopAnimation();
    };
  }, [overlay, imageMotion]);

  useEffect(() => {
    const controller = new AbortController();
    let loaded: Awaited<ReturnType<typeof loadPicture>> | undefined;
    void (async () => {
      try {
        loaded = await loadPicture(source, session, controller.signal);
        if (controller.signal.aborted) {
          if (loaded.owned) discardSessionCacheFile(loaded.file);
          return;
        }
        const size = await Image.getSize(loaded.file.uri);
        if (!size.width || !size.height) throw new Error('无法读取图片尺寸。');
        if (!controller.signal.aborted) setPicture({ ...loaded, ...size });
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '无法显示图片。');
      }
    })();
    return () => {
      controller.abort();
      if (loaded?.owned) discardSessionCacheFile(loaded.file);
    };
  }, [source, session, loadAttempt]);

  useEffect(() => {
    if (reduceMotion === undefined || closing.current) return;
    motion(overlay, imageReady || error ? 1 : 0.56, reduceMotion, 180).start();
  }, [error, imageReady, overlay, reduceMotion]);

  useEffect(() => {
    if (reduceMotion === undefined || !imageReady || closing.current) return;
    motion(imageMotion, 1, reduceMotion, 255).start();
  }, [imageMotion, imageReady, reduceMotion]);

  const close = useCallback((then?: () => void) => {
    if (closing.current) return;
    closing.current = true;
    Keyboard.dismiss();
    Animated.parallel([
      motion(imageMotion, 0, reduceMotion ?? true, 220),
      motion(overlay, 0, reduceMotion ?? true, 230),
    ]).start(({ finished }) => {
      if (!finished || !mounted.current) return;
      onClose();
      if (then) requestAnimationFrame(then);
    });
  }, [imageMotion, onClose, overlay, reduceMotion]);

  useEffect(() => {
    if (action === 'send' && followUp?.busy) close();
  }, [action, close, followUp?.busy]);

  async function startPainting() {
    if (!picture || !imageReady || preparingAnnotation.current || closing.current) return;
    setPainting(true);
    if (annotationSource) return;
    preparingAnnotation.current = true;
    try {
      // Use a fresh native image URI so the annotation surface receives the
      // decode completion event even when the preview image is already cached.
      const file = await copyNamedPicture(session.sessionID, picture.file, picture.name);
      if (!mounted.current) {
        discardSessionCacheFile(file);
        return;
      }
      markFile.current = file;
      setAnnotationSource(file);
    } catch {
      if (mounted.current) {
        setPainting(false);
        Alert.alert('无法标注图片', '请重试。');
      }
    } finally {
      preparingAnnotation.current = false;
    }
  }

  function point(event: GestureResponderEvent) {
    if (!frame || !picture) return null;
    const { locationX, locationY } = event.nativeEvent;
    return {
      x: Math.round(Math.max(0, Math.min(1, locationX / frame.width)) * picture.width * 10) / 10,
      y: Math.round(Math.max(0, Math.min(1, locationY / frame.height)) * picture.height * 10) / 10,
    };
  }

  function beginStroke(event: GestureResponderEvent) {
    const location = point(event);
    if (!location) return;
    const { x, y } = location;
    const path = `M${x} ${y}L${x + 0.05} ${y}`;
    stroke.current = { path, previousX: x, previousY: y, color: ink, width: frame && picture ? 4 * picture.width / frame.width : 4 };
    livePath.current?.setNativeProps({ d: path });
  }

  function moveStroke(event: GestureResponderEvent) {
    const current = stroke.current;
    const location = point(event);
    if (!current || !location || (Math.abs(location.x - current.previousX) < 0.5 && Math.abs(location.y - current.previousY) < 0.5)) return;
    current.path += `L${location.x} ${location.y}`;
    current.previousX = location.x;
    current.previousY = location.y;
    livePath.current?.setNativeProps({ d: current.path });
  }

  function endStroke(commit: boolean) {
    const completed = stroke.current;
    stroke.current = null;
    livePath.current?.setNativeProps({ d: '' });
    if (commit && completed) setStrokes((previous) => [...previous, { color: completed.color, path: completed.path, width: completed.width }]);
  }

  async function run(nextAction: Action) {
    if (!picture || !imageReady || working.current || closing.current) return;
    const asking = nextAction === 'send' || nextAction === 'draft';
    if (asking && (!followUp || followUpDisabled || (nextAction === 'send' && sendDisabled))) return;
    working.current = true;
    setAction(nextAction);
    if (asking) setFollowUpError('');
    let output: File | undefined;
    let keep = false;
    const current = () => mounted.current && !closing.current;
    try {
      let name = picture.name;
      let mimeType = picture.mimeType;
      const original = 'attachment' in source ? source.attachment : undefined;
      const fileURL = 'uri' in source ? source.uri : original?.fileURL;
      const fileID = asking && !followUp?.temporary && !strokes.length
        ? original?.fileID || (fileURL && fileIDFromContentURL(session.origin, fileURL)) : undefined;
      const saved = fileID ? {
        fileID,
        fileName: original?.fileName || name,
        mimeType: mimeType.startsWith('image/') ? mimeType : 'image/png',
        sizeBytes: original?.sizeBytes,
      } : undefined;
      if (strokes.length) {
        const draw = canvas.current;
        if (!draw || !annotationReady) throw new Error('标注正在准备，请稍后重试。');
        name = `${picture.name.replace(/\.[a-z\d]{1,9}$/i, '')}-标注.png`;
        mimeType = 'image/png';
        const encoded = await captureCanvas(draw, picture.width, picture.height);
        if (!current()) return;
        output = createSessionCacheFile(session.sessionID, name);
        output.create();
        output.write(encoded, { encoding: EncodingType.Base64 });
      } else if (!saved) {
        output = await copyNamedPicture(session.sessionID, picture.file, name);
      }
      if (!current()) return;
      if (asking && followUp) {
        const file = saved ?? (output && pictureAttachment(output, name, mimeType));
        if (!file) throw new Error('无法读取图片。');
        const input = { text: prompt, file };
        if (nextAction === 'draft') {
          const focus = followUp.onDraft(input);
          if (!focus) throw new Error('暂时无法加入草稿，请重试。');
          keep = true;
          close(focus);
        } else {
          const accepted = await followUp.onSend(input, current);
          if (!accepted) throw new Error('追问未发送，请重试。');
          keep = followUp.temporary;
          if (current()) close();
        }
      } else if (output && nextAction === 'save' && Platform.OS === 'android') {
        const directory = await Directory.pickDirectoryAsync();
        await output.copy(directory);
        if (mounted.current) Alert.alert('图片已保存');
      } else if (output) {
        await shareAsync(output.uri, { mimeType, dialogTitle: name });
        keep = true;
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '';
      if (current() && !/picker was cancel/i.test(message)) {
        if (asking) setFollowUpError(message || '图片追问失败，请重试。');
        else Alert.alert('图片操作失败', message || '请重试。');
      }
    } finally {
      if (!keep) discardSessionCacheFile(output);
      if (mounted.current) setAction(undefined);
      working.current = false;
    }
  }

  function showPictureActions() {
    if (toolsDisabled || closing.current) return;
    Keyboard.dismiss();
    Alert.alert(title, undefined, [
      { text: '取消', style: 'cancel' },
      { text: '保存图片', onPress: () => void run('save') },
      { text: '分享图片', onPress: () => void run('share') },
    ]);
  }

  return (
    <Modal transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={() => close()}>
      <View style={styles.full} collapsable={false}>
      {Platform.OS === 'android' ? <AndroidSystemBars dark onKeyboardInset={followUp ? onKeyboardInset : undefined} /> : <StatusBar barStyle="light-content" translucent />}
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.background, opacity: overlay }]} />
      <KeyboardAvoidingView style={[styles.full, { marginBottom: keyboardInset }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.full} accessibilityViewIsModal onLayout={({ nativeEvent }) => {
        if (!closing.current) setAvailable(nativeEvent.layout);
      }}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => close()} accessible={!imageReady || painting}
          accessibilityLabel="关闭图片" accessibilityRole="button" onAccessibilityEscape={() => close()} />

        {picture && frame && start && (
          <Animated.View style={[styles.picture, {
            left: frame.x, top: frame.y, width: frame.width, height: frame.height,
            opacity: imageMotion.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0, 0.86, 1] }),
            transform: [
              { translateX: imageMotion.interpolate({ inputRange: [0, 1], outputRange: [start.x, 0] }) },
              { translateY: imageMotion.interpolate({ inputRange: [0, 1], outputRange: [start.y, 0] }) },
              { scale: imageMotion.interpolate({ inputRange: [0, 1], outputRange: [start.scale, 1] }) },
            ],
          }]}>
            <Image source={{ uri: picture.file.uri }} style={StyleSheet.absoluteFill} resizeMode="contain"
              accessibilityIgnoresInvertColors onLoad={() => setImageReady(true)}
              onError={() => setError('无法显示图片。')} />
            {annotationSource && (
              <Svg ref={canvas} pointerEvents="none" width={frame.width} height={frame.height}
                viewBox={`0 0 ${picture.width} ${picture.height}`} preserveAspectRatio="none">
                <SvgImage href={annotationSource.uri} width={picture.width} height={picture.height} preserveAspectRatio="none"
                  onLoad={() => setAnnotationReady(true)} />
                {strokes.map((mark, i) => (
                  <Path key={i} d={mark.path} stroke={mark.color} fill="none" strokeLinecap="round" strokeLinejoin="round"
                    strokeWidth={mark.width} />
                ))}
                <Path ref={livePath} stroke={ink} fill="none" strokeLinecap="round" strokeLinejoin="round"
                  strokeWidth={4 * picture.width / frame.width} />
              </Svg>
            )}
            {painting ? (
              <View style={StyleSheet.absoluteFill} accessible accessibilityLabel="图片标注画布"
                onAccessibilityEscape={() => close()}
                onStartShouldSetResponder={() => Boolean(annotationReady && !busy)}
                onResponderGrant={beginStroke} onResponderMove={moveStroke}
                onResponderRelease={() => endStroke(true)} onResponderTerminate={() => endStroke(false)} />
            ) : (
              <Pressable style={StyleSheet.absoluteFill} accessibilityRole="imagebutton"
                accessibilityLabel={title} accessibilityHint="点按关闭，长按显示图片操作"
                onPress={() => close()} onLongPress={showPictureActions} onAccessibilityEscape={() => close()} />
            )}
          </Animated.View>
        )}

        {(!imageReady || error) && (
          <Animated.View pointerEvents={error ? 'box-none' : 'none'} style={[styles.notice, { top, bottom, opacity: overlay }]}>
            {error ? <>
              <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
              <TextButton colors={colors} label="重试" onPress={() => { setError(''); setImageReady(false); setPicture(undefined); setLoadAttempt((value) => value + 1); }} />
            </> : <ActivityIndicator color={colors.foreground} accessibilityLabel="正在加载原图" />}
          </Animated.View>
        )}

        <Animated.View pointerEvents="box-none" style={[styles.top, { top: insets.top, left: insets.left, right: insets.right, opacity: toolbarOpacity }]}>
          <Text numberOfLines={1} ellipsizeMode="middle" accessible={false} style={styles.title}>{title}</Text>
          {(action === 'share' || action === 'save') && <ActivityIndicator color={colors.muted} />}
          {onModelEdit && <IconButton colors={colors} icon={WandSparkles} label="在模型中编辑原图" size={toolSize} iconSize={22}
            disabled={toolsDisabled} onPress={() => close(onModelEdit)} />}
          <IconButton colors={colors} icon={Pencil} label={painting ? '结束标注' : '标注图片'} size={toolSize} iconSize={22}
            color={painting ? colors.foreground : undefined} accessibilityState={{ selected: painting }} disabled={toolsDisabled}
            onPress={() => painting ? setPainting(false) : void startPainting()} />
          <IconButton colors={colors} icon={Download} label="保存图片" size={toolSize} iconSize={22} disabled={toolsDisabled} onPress={() => void run('save')} />
          <IconButton colors={colors} icon={Share2} label="分享图片" size={toolSize} iconSize={22} disabled={toolsDisabled} onPress={() => void run('share')} />
        </Animated.View>

        {(painting || followUp) && <Animated.View pointerEvents="box-none"
          style={[styles.bottom, { bottom: insets.bottom + 6, left: insets.left, right: insets.right, opacity: toolbarOpacity }]}
          onLayout={({ nativeEvent }) => { if (!closing.current) setFooterHeight(nativeEvent.layout.height); }}>
          {painting ? <View style={styles.palette}>
            {brushes.map((brush) => (
              <Pressable key={brush.color} accessibilityRole="button" accessibilityLabel={brush.label}
                accessibilityState={{ selected: brush.color === ink }} onPress={() => setInk(brush.color)} style={styles.brush}>
                <View style={[styles.swatch, { borderColor: brush.color === ink ? colors.foreground : 'transparent' }]}>
                  <View style={[styles.swatchColor, { backgroundColor: brush.color }]} />
                </View>
              </Pressable>
            ))}
            <IconButton colors={colors} icon={Undo2} label="撤销上一笔" disabled={!strokes.length || busy} onPress={() => setStrokes((previous) => previous.slice(0, -1))} />
            <IconButton colors={colors} icon={Check} label="完成标注" disabled={busy} onPress={() => setPainting(false)} />
          </View> : <View style={styles.composer}>
            {followUpError ? <Text accessibilityRole="alert" style={styles.followUpError}>{followUpError}</Text> : null}
            <View style={styles.composerRow}>
              <TextInput multiline style={[styles.prompt, { height: promptHeight }]} accessibilityLabel="就这张图追问"
                placeholder="就这张图追问" placeholderTextColor={colors.subtle} selectionColor={colors.accent}
                keyboardAppearance="dark" editable={!busy && !followUp?.disabled} value={prompt}
                onContentSizeChange={({ nativeEvent }) => setPromptHeight(Math.max(toolSize, Math.min(100, nativeEvent.contentSize.height)))}
                onChangeText={(text) => { setPrompt(text); setFollowUpError(''); }} />
              <TextButton colors={colors} label="加入草稿" disabled={followUpDisabled} onPress={() => void run('draft')} />
              <Pressable accessibilityRole="button" accessibilityLabel="发送追问" accessibilityState={{ disabled: sendDisabled, busy: action === 'send' }}
                disabled={sendDisabled} onPress={() => void run('send')}
                style={({ pressed }) => [styles.send, { opacity: sendDisabled && action !== 'send' ? 0.4 : pressed ? 0.8 : 1 }]}>
                {action === 'send' ? <ActivityIndicator color={colors.inverse} /> : <ArrowUp size={20} strokeWidth={2} color={colors.inverse} />}
              </Pressable>
            </View>
          </View>}
        </Animated.View>}
      </View>
      </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  full: { flex: 1 },
  picture: { position: 'absolute' },
  notice: { position: 'absolute', left: 20, right: 20, justifyContent: 'center', alignItems: 'center', gap: 8 },
  error: { color: colors.foreground, textAlign: 'center', fontSize: 14 },
  top: { position: 'absolute', height: 50, paddingLeft: 14, paddingRight: 6, flexDirection: 'row', alignItems: 'center' },
  title: { flex: 1, minWidth: 0, paddingRight: 8, fontSize: 12, color: colors.subtle },
  bottom: { position: 'absolute', alignItems: 'center', paddingHorizontal: 12 },
  palette: { minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  composer: { alignSelf: 'stretch', maxWidth: 600, width: '100%', marginHorizontal: 'auto', borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, backgroundColor: colors.surface, paddingHorizontal: 6, paddingVertical: 3 },
  composerRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 3 },
  prompt: { flex: 1, minWidth: 0, color: colors.foreground, fontSize: 16, lineHeight: 22, paddingHorizontal: 7, paddingVertical: 10, textAlignVertical: 'center' },
  followUpError: { fontSize: 13, color: colors.danger, paddingHorizontal: 7, paddingTop: 5 },
  send: { backgroundColor: colors.foreground, width: 42, height: 42, marginBottom: 2, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  brush: { width: 43, height: 44, alignItems: 'center', justifyContent: 'center' },
  swatch: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5 },
  swatchColor: { width: 19, height: 19, borderRadius: 10 },
});
