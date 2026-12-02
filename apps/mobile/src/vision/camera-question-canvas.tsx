import { useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View, type GestureResponderEvent, type LayoutRectangle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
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
  visibleHeight?: number;
  holdViewport?: boolean;
  onRelease: () => void;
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

export function CameraQuestionCanvas({ page, problems, selected, selectedRegion, editing, visibleHeight, holdViewport, onRelease, onPick, onStart, onChange }: Props) {
  const [layout, setLayout] = useState({ width: 0, height: 0 });
  const [size, setSize] = useState<{ id: string; width: number; height: number }>();
  const dimensions = page.preview ?? (size?.id === page.id ? size : undefined);
  const scale = dimensions ? Math.min(layout.width / dimensions.width, layout.height / dimensions.height) : 0;
  const selectedRegions = problems.find((problem) => problem.id === selected)?.regions.filter((region) => region.pageId === page.id) ?? [];
  const photoHeight = (dimensions?.height ?? 0) * scale;
  const visible = Math.min(layout.height, visibleHeight ?? layout.height);
  const focusRegion = selectedRegions.find(({ id }) => id === selectedRegion) ?? selectedRegions[0];
  const previousTop = useRef(0);
  const resolvedTop = !editing && focusRegion && visible < photoHeight
    ? -clamp(photoHeight * (focusRegion.y + focusRegion.height / 2) - visible / 2, 0, photoHeight - visible)
    : Math.max(0, (visible - photoHeight) / 2);
  const top = !editing && holdViewport ? previousTop.current : resolvedTop;
  previousTop.current = top;
  const fit = dimensions ? {
    width: dimensions.width * scale, height: dimensions.height * scale,
    left: (layout.width - dimensions.width * scale) / 2, top,
  } : undefined;
  const frames = problems.flatMap((problem, index) => problem.regions.filter((region) => region.pageId === page.id).map((region) => ({ problem, region, number: index + 1 })));
  frames.sort((a, b) => b.region.width * b.region.height - a.region.width * a.region.height);
  return <View style={[styles.canvas, { backgroundColor: '#27282a' }]} onLayout={(event) => setLayout(event.nativeEvent.layout)}>
    <Image key={page.id} accessibilityLabel="试卷照片" source={{ uri: page.preview?.uri ?? page.attachment.uri }}
      style={fit && scale > 0 ? [styles.frames, fit] : StyleSheet.absoluteFill} resizeMethod="resize" resizeMode="contain" onLoad={(event) => {
        const { width, height } = event.nativeEvent.source;
        if (width > 0 && height > 0) setSize({ id: page.id, width, height });
      }} />
    {fit && scale > 0 ? <View pointerEvents="box-none" style={[styles.frames, fit]}>
      {selectedRegions.length > 0 ? <Svg pointerEvents="none" width={fit.width} height={fit.height} style={StyleSheet.absoluteFill}>
        <Path fill="#080a10" opacity={0.27} fillRule="evenodd" d={`M0 0H${fit.width}V${fit.height}H0Z ` + selectedRegions.map((r) => {
          const x = r.x * fit.width, y = r.y * fit.height, w = r.width * fit.width, h = r.height * fit.height;
          return `M${x} ${y}h${w}v${h}h-${w}Z`;
        }).join(' ')} />
      </Svg> : null}
      {frames.map(({ problem, region, number }) => <Frame key={region.id} problem={problem} region={region} number={number}
        plane={{ ...fit, x: fit.left, y: fit.top }} editing={editing} selected={selected === problem.id}
        active={selectedRegion === region.id} onPick={() => onPick(problem.id, region.id)}
        onStart={() => onStart(problem.id, region.id)} onRelease={onRelease} onChange={(next) => onChange(problem.id, next)} />)}
    </View> : null}
  </View>;
}

function Frame({ problem, region, plane, number, selected, active, editing, onPick, onStart, onChange, onRelease }: {
  problem: CameraProblem;
  region: QuestionRegion;
  plane: LayoutRectangle;
  number: number;
  onRelease: () => void;
  selected: boolean;
  active: boolean;
  editing: boolean;
  onPick: () => void;
  onStart: () => void;
  onChange: (region: QuestionRegion) => void;
}) {
  const drag = useRef<{ handle: Handle; region: QuestionRegion; x: number; y: number; width: number; height: number } | null>(null);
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
    onResponderRelease: () => { drag.current = null; onRelease(); },
    onResponderTerminate: () => { drag.current = null; onRelease(); },
    onResponderTerminationRequest: () => false,
  });
  return <View pointerEvents="box-none" style={[styles.frame, {
    left: region.x * plane.width, top: region.y * plane.height,
    width: region.width * plane.width, height: region.height * plane.height,
    borderColor: '#fff', borderWidth: selected ? 2 : StyleSheet.hairlineWidth,
  }]}>
    {editing ? <View accessible accessibilityLabel={`移动${label}框`} style={StyleSheet.absoluteFill} {...gesture('move')} />
      : <Pressable accessibilityRole="button" accessibilityLabel={`查看 ${problem.label}${region.kind === 'figure' ? '的配图' : ''}`}
        accessibilityState={{ selected }} onPress={onPick} style={StyleSheet.absoluteFill} />}
    <View pointerEvents="none" style={[styles.frameLabel, { backgroundColor: selected ? '#167ce4' : '#242529a8' }]}>
      <Text numberOfLines={1} style={styles.frameText}>{number}</Text>
    </View>
    {active ? corners.map((handle) => <View key={handle} style={[styles.handle, styles[handle]]} {...gesture(handle)}>
      <View style={[styles.knob, cornerStyles[handle]]} />
    </View>) : null}
  </View>;
}

const styles = StyleSheet.create({
  canvas: { flex: 1, minHeight: 0, overflow: 'hidden' },
  frames: { position: 'absolute' },
  frame: { position: 'absolute', borderRadius: 6 },
  frameLabel: { position: 'absolute', bottom: 1, right: 1, minWidth: 17, height: 17, paddingHorizontal: 3, alignItems: 'center', justifyContent: 'center', borderRadius: 9 },
  frameText: { color: '#fff', fontSize: 10, fontWeight: '700' },
  handle: { position: 'absolute', width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  knob: { width: 14, height: 14, borderColor: '#fff' },
  topLeft: { top: -18, left: -18 }, topRight: { top: -18, right: -18 },
  bottomLeft: { bottom: -18, left: -18 }, bottomRight: { bottom: -18, right: -18 },
});

const cornerStyles = StyleSheet.create({
  topLeft: { borderLeftWidth: 4, borderTopWidth: 4, borderTopLeftRadius: 7, transform: [{ translateX: 5 }, { translateY: 5 }] },
  topRight: { borderRightWidth: 4, borderTopWidth: 4, borderTopRightRadius: 7, transform: [{ translateX: -5 }, { translateY: 5 }] },
  bottomLeft: { borderLeftWidth: 4, borderBottomWidth: 4, borderBottomLeftRadius: 7, transform: [{ translateX: 5 }, { translateY: -5 }] },
  bottomRight: { borderRightWidth: 4, borderBottomWidth: 4, borderBottomRightRadius: 7, transform: [{ translateX: -5 }, { translateY: -5 }] },
});
