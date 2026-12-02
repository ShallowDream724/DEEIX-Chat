import { useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View, type GestureResponderEvent, type LayoutRectangle } from 'react-native';
import type { ChatTheme } from '../theme/mobile-theme';
import type { CameraProblem, QuestionRegion } from './camera-problems';
import type { CameraPage } from './use-camera-vision';

type Props = {
  page: CameraPage;
  colors: ChatTheme;
  problems: CameraProblem[];
  selected?: string;
  selectedRegion?: string;
  editing: boolean;
  onPick: (question: string, region: string) => void;
  onStart: (question: string, region: string) => void;
  onChange: (question: string, region: QuestionRegion) => void;
};

type Handle = 'move' | 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight';
const corners = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'] as const;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function adjust(region: QuestionRegion, handle: Handle, dx: number, dy: number) {
  const { x, y, width, height } = region;
  if (handle === 'move') return { ...region, x: clamp(x + dx, 0, 1 - width), y: clamp(y + dy, 0, 1 - height) };
  let [left, top, right, bottom] = [x, y, x + width, y + height];
  const [minWidth, minHeight] = [Math.min(0.025, width), Math.min(0.025, height)];
  if (handle === 'topLeft' || handle === 'bottomLeft') left = clamp(x + dx, 0, right - minWidth);
  else right = clamp(right + dx, left + minWidth, 1);
  if (handle === 'topLeft' || handle === 'topRight') top = clamp(y + dy, 0, bottom - minHeight);
  else bottom = clamp(bottom + dy, top + minHeight, 1);
  return { ...region, x: left, y: top, width: right - left, height: bottom - top };
}

export function CameraQuestionCanvas({ page, colors, problems, selected, selectedRegion, editing, onPick, onStart, onChange }: Props) {
  const [layout, setLayout] = useState({ width: 0, height: 0 });
  const [size, setSize] = useState<{ id: string; width: number; height: number }>();
  const dimensions = page.preview ?? (size?.id === page.id ? size : undefined);
  const scale = dimensions ? Math.min(layout.width / dimensions.width, layout.height / dimensions.height) : 0;
  const fit = dimensions ? {
    width: dimensions.width * scale, height: dimensions.height * scale,
    left: (layout.width - dimensions.width * scale) / 2, top: (layout.height - dimensions.height * scale) / 2,
  } : undefined;
  const frames = problems.flatMap((problem) => problem.regions.filter((region) => region.pageId === page.id).map((region) => ({ problem, region })));
  frames.sort((a, b) => b.region.width * b.region.height - a.region.width * a.region.height);
  return <View style={[styles.canvas, { backgroundColor: colors.bubble }]} onLayout={(event) => setLayout(event.nativeEvent.layout)}>
    <Image key={page.id} accessibilityLabel="试卷照片" source={{ uri: page.preview?.uri ?? page.attachment.uri }}
      style={StyleSheet.absoluteFill} resizeMethod="resize" resizeMode="contain" onLoad={(event) => {
        const { width, height } = event.nativeEvent.source;
        if (width > 0 && height > 0) setSize({ id: page.id, width, height });
      }} />
    {fit && scale > 0 ? <View pointerEvents="box-none" style={[styles.frames, fit]}>
      {frames.map(({ problem, region }) => <Frame key={region.id} problem={problem} region={region}
        plane={{ ...fit, x: fit.left, y: fit.top }} colors={colors} editing={editing} selected={selected === problem.id}
        active={selectedRegion === region.id} onPick={() => onPick(problem.id, region.id)}
        onStart={() => onStart(problem.id, region.id)} onChange={(next) => onChange(problem.id, next)} />)}
    </View> : null}
  </View>;
}

function Frame({ problem, region, plane, colors, selected, active, editing, onPick, onStart, onChange }: {
  problem: CameraProblem;
  region: QuestionRegion;
  plane: LayoutRectangle;
  colors: ChatTheme;
  selected: boolean;
  active: boolean;
  editing: boolean;
  onPick: () => void;
  onStart: () => void;
  onChange: (region: QuestionRegion) => void;
}) {
  const drag = useRef<{ handle: Handle; region: QuestionRegion; x: number; y: number; width: number; height: number } | null>(null);
  const color = selected || active ? colors.accent : '#5a8a7e';
  const label = region.kind === 'figure' ? '配图' : region.kind === 'option' ? '选项' : problem.label;
  const gesture = (handle: Handle) => ({
    onStartShouldSetResponder: () => true,
    onResponderGrant: (event: GestureResponderEvent) => {
      drag.current = { handle, region, x: event.nativeEvent.pageX, y: event.nativeEvent.pageY, width: plane.width, height: plane.height };
      onStart();
    },
    onResponderMove: (event: GestureResponderEvent) => {
      const start = drag.current;
      if (!start || !start.width || !start.height) return;
      const dx = (event.nativeEvent.pageX - start.x) / start.width;
      const dy = (event.nativeEvent.pageY - start.y) / start.height;
      onChange(adjust(start.region, start.handle, dx, dy));
    },
    onResponderRelease: () => { drag.current = null; },
    onResponderTerminate: () => { drag.current = null; },
    onResponderTerminationRequest: () => false,
  });
  return <View pointerEvents="box-none" style={[styles.frame, {
    left: region.x * plane.width, top: region.y * plane.height,
    width: region.width * plane.width, height: region.height * plane.height,
    borderColor: color, borderWidth: selected ? 2 : 1, borderStyle: region.kind === 'figure' || problem.provisional ? 'dashed' : 'solid',
    backgroundColor: active ? '#2e9e8824' : selected ? '#2e9e8815' : 'transparent',
  }]}>
    {editing ? <View accessible accessibilityLabel={`移动${label}框`} style={StyleSheet.absoluteFill} {...gesture('move')} />
      : <Pressable accessibilityRole="button" accessibilityLabel={`查看 ${problem.label}${region.kind === 'figure' ? '的配图' : ''}`}
        accessibilityState={{ selected }} onPress={onPick} style={StyleSheet.absoluteFill} />}
    <View pointerEvents="none" style={[styles.frameLabel, { backgroundColor: color }]}>
      <Text numberOfLines={1} style={styles.frameText}>{label}</Text>
    </View>
    {active ? corners.map((handle) => <View key={handle} style={[styles.handle, styles[handle]]} {...gesture(handle)}>
      <View style={[styles.knob, { backgroundColor: color }]} />
    </View>) : null}
  </View>;
}

const styles = StyleSheet.create({
  canvas: { flex: 1, minHeight: 0, overflow: 'hidden' },
  frames: { position: 'absolute' },
  frame: { position: 'absolute', borderRadius: 3 },
  frameLabel: { position: 'absolute', top: 0, left: 0, maxWidth: '94%', paddingHorizontal: 4, borderBottomRightRadius: 4 },
  frameText: { color: '#fff', fontSize: 10, fontWeight: '700' },
  handle: { position: 'absolute', width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  knob: { width: 12, height: 12, borderColor: '#fff', borderWidth: 1.5, borderRadius: 6 },
  topLeft: { top: -18, left: -18 }, topRight: { top: -18, right: -18 },
  bottomLeft: { bottom: -18, left: -18 }, bottomRight: { bottom: -18, right: -18 },
});
