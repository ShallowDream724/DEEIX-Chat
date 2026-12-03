import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { useState, type ComponentProps } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import type { ChatDisplay } from '../../settings/display';
import { MessageMarkdown, messageBodyFontSize, messageBodyLineHeight } from './message-markdown';

const collapsedLines = 6;
const sampleLines = Array(collapsedLines).fill('0').join('\n');

type UserBubbleProps = Pick<ComponentProps<typeof MessageMarkdown>,
  'content' | 'colors' | 'previewEnabled' | 'onOpenRich' | 'onImage' | 'onFile' | 'attachments'
> & {
  session: NonNullable<ComponentProps<typeof MessageMarkdown>['session']>;
  display: ChatDisplay;
};

export function MessageUserBubble({ display, ...props }: UserBubbleProps) {
  const { width, scale, fontScale } = useWindowDimensions();
  const [contentHeight, setContentHeight] = useState(0);
  const [expandedContent, setExpandedContent] = useState<string>();
  const [measurement, setMeasurement] = useState<{ key: string; height: number }>();
  const { fontDelta, fontFamily, fontWeight } = display;
  const lineHeight = messageBodyLineHeight(fontDelta);
  const measureKey = `${scale}:${fontScale}:${fontDelta}:${fontFamily ?? ''}:${fontWeight ?? ''}`;
  const estimatedHeight = Math.ceil(lineHeight * fontScale * scale) / scale * collapsedLines;
  const collapsedHeight = measurement?.key === measureKey ? measurement.height : estimatedHeight;
  const canCollapse = contentHeight > collapsedHeight + 1;
  const expanded = canCollapse && expandedContent === props.content;
  const ToggleIcon = expanded ? ChevronUp : ChevronDown;
  const { colors } = props;

  return (
    <View style={[styles.bubble, { backgroundColor: colors.bubble, maxWidth: width < 640 ? '88%' : '70%' }]}>
      {/* Android's accessibility font scaling is nonlinear, so use the native line heights. */}
      {fontScale !== 1 && (
        <Text key={measureKey} accessibilityElementsHidden importantForAccessibility="no"
          style={[styles.lineSample, { fontSize: messageBodyFontSize(fontDelta), lineHeight, fontFamily, fontWeight }]}
          onLayout={({ nativeEvent }) => setMeasurement({ key: measureKey, height: nativeEvent.layout.height })}>
          {sampleLines}
        </Text>
      )}
      <View style={[styles.clip, !expanded && { maxHeight: collapsedHeight }]}>
        <View onLayout={({ nativeEvent }) => setContentHeight(nativeEvent.layout.height)}>
          <MessageMarkdown {...props} origin={props.session.origin} variant="user" fontDelta={fontDelta}
            fontFamily={fontFamily} fontWeight={fontWeight} />
        </View>
        {canCollapse && !expanded && (
          <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.fade}>
            <Svg width="100%" height="100%">
              <Defs>
                <LinearGradient id="user-message-fade" x1="0%" y1="0%" x2="0%" y2="100%">
                  <Stop offset="0%" stopColor={colors.bubble} stopOpacity={0} />
                  <Stop offset="100%" stopColor={colors.bubble} />
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" fill="url(#user-message-fade)" />
            </Svg>
          </View>
        )}
      </View>
      {canCollapse && (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} hitSlop={4} style={styles.toggle}
          onPress={() => setExpandedContent(expanded ? undefined : props.content)}>
          {({ pressed }) => {
            const color = pressed ? colors.foreground : colors.subtle;
            return <>
              <ToggleIcon size={16} strokeWidth={1.75} color={color} />
              <Text style={[styles.toggleLabel, { color }]}>{expanded ? '收起' : '展开'}</Text>
            </>;
          }}
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bubble: { minWidth: 0, borderRadius: 12, padding: 12 },
  lineSample: { position: 'absolute', top: 0, left: 0, opacity: 0, pointerEvents: 'none', includeFontPadding: false },
  // Yoga measures the child without a vertical limit when overflow is scroll.
  clip: { overflow: 'scroll' },
  fade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 56 },
  toggle: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2, minHeight: 28 },
  toggleLabel: { flexShrink: 1, fontSize: 14, fontWeight: '500', lineHeight: 22 },
});
