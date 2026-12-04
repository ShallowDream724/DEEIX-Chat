import { Image as ImageIcon } from 'lucide-react-native';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { pictureThumbnailIdentity, type PictureSource } from '../../pictures/picture-file';
import { watchPictureThumbnail } from '../../pictures/thumbnail-cache';
import type { MobileSession } from '../../session/types';
import type { ChatMessageAttachment } from '../runtime/types';
import type { PanelAnchor } from './controls';
import { inlinePictureURI } from './message-attachment-source';
import { useVisibleMessageResource } from './timeline-visibility';
import type { ChatTheme } from './theme';

const maxInlineURILength = 8 * 1024 * 1024;

type ThumbnailProps = {
  label: string; session: MobileSession; colors: ChatTheme; enabled: boolean;
  attachment?: ChatMessageAttachment; uri?: string;
  onPress?: (frame?: PanelAnchor) => void;
  style: StyleProp<ViewStyle>; fit?: 'cover' | 'contain';
};

export function MessageImageThumbnail({ attachment, uri, label, session, colors, enabled: allowed, onPress, style, fit = 'cover' }: ThumbnailProps) {
  const enabled = useVisibleMessageResource(allowed);
  const frame = useRef<View>(null);
  const input = uri ?? attachment?.fileURL;
  const directURI = input && input.length <= maxInlineURILength && inlinePictureURI.test(input) ? input : undefined;
  const source: PictureSource | undefined = attachment ? { attachment } : uri ? { uri, name: label } : undefined;
  const identity = source && !directURI ? pictureThumbnailIdentity(source, session.origin) : undefined;
  const sessionID = session.sessionID;
  const readSource = useEffectEvent(() => source);
  const [preview, setPreview] = useState<{ identity: string; sessionID: string; uri: string | null }>();
  const [imageState, setImageState] = useState<{ uri: string; ready: boolean }>();

  useEffect(() => {
    if (!enabled || !identity) return;
    const currentSource = readSource();
    if (!currentSource) return;
    setPreview(undefined);
    return watchPictureThumbnail(identity, currentSource, session, (uri) => setPreview({ identity, sessionID, uri }));
  }, [enabled, identity, session, sessionID]);

  const settled = preview?.identity === identity && preview?.sessionID === sessionID;
  const imageURI = enabled ? directURI ?? (settled ? preview?.uri : undefined) : undefined;
  const stableImageState = imageState?.uri === imageURI ? imageState : undefined;
  const unavailable = (!imageURI && !directURI && (!identity || (enabled && settled))) || stableImageState?.ready === false;
  const loading = !unavailable && (Boolean(imageURI && !stableImageState) || enabled && !imageURI);
  const open = () => {
    if (!onPress) return;
    if (!frame.current || !stableImageState?.ready) { onPress(); return; }
    frame.current.measureInWindow((x, y, width, height) => onPress(width > 0 && height > 0 ? { x, y, width, height } : undefined));
  };

  return <Pressable disabled={!onPress} accessibilityRole={onPress ? 'imagebutton' : 'image'} accessibilityLabel={label}
    accessibilityState={{ busy: loading }} onPress={open} style={[styles.card, style, { backgroundColor: colors.bubble, borderColor: colors.border }]}>
    <View ref={frame} collapsable={false} style={styles.content}>
      {!stableImageState?.ready && <View style={styles.placeholder}>
        {loading ? <ActivityIndicator size="small" color={colors.muted} /> : <ImageIcon size={22} strokeWidth={1.6} color={colors.muted} />}
        {unavailable && <Text style={[styles.caption, { color: colors.muted }]}>{onPress ? '查看原图' : '预览不可用'}</Text>}
      </View>}
      {imageURI && !unavailable && <Image key={imageURI === directURI ? 'local-image' : imageURI}
        source={{ uri: imageURI }} style={StyleSheet.absoluteFill} accessibilityIgnoresInvertColors resizeMethod="resize" resizeMode={fit} fadeDuration={120}
        onLoad={() => setImageState({ uri: imageURI, ready: true })} onError={() => setImageState({ uri: imageURI, ready: false })} />}
    </View>
  </Pressable>;
}

const styles = StyleSheet.create({
  card: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  content: { flex: 1 },
  placeholder: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', gap: 7 },
  caption: { fontSize: 11 },
});
