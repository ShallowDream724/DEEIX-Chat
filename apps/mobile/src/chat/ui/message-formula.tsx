import { memo, useMemo } from 'react';
import { ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import type { ChatTheme } from './theme';

type EquationProps = {
  source: string; colors: ChatTheme; inline?: boolean; maxInlineWidth?: number; fontSize?: number; capture?: boolean; onOpenRich?: () => void;
};
// MathJax's TeX font x-height with the web KaTeX font size of 1.21em.
const formulaExPerEm = 0.442 * 1.21;
let svgEngine: typeof import('./math-svg') | undefined;

export function clearDisplayedFormulas() { svgEngine?.clearFormulaCache(); }

export const MessageFormula = memo(function MessageFormula({ source, colors, inline, maxInlineWidth, fontSize = 16, capture, onOpenRich }: EquationProps) {
  const { fontScale, width: windowWidth } = useWindowDimensions();
  const formula = useMemo(() => {
    svgEngine ??= require('./math-svg') as typeof import('./math-svg');
    return svgEngine.formulaSVG(source, !inline);
  }, [inline, source]);
  const fallback = <Text selectable={!capture} style={{ color: colors.foreground, fontFamily: 'monospace', fontSize }}>{source.trim()}</Text>;
  if (formula?.kind !== 'svg') {
    if (formula?.kind !== 'reader' || capture || !onOpenRich) return fallback;
    const action = <Text accessibilityRole="button" onPress={onOpenRich}
      style={{ color: colors.accent, fontSize, textDecorationLine: 'underline' }}>查看公式</Text>;
    return inline ? <Text>{fallback}{' '}{action}</Text> : <View style={{ alignItems: 'flex-start', gap: 6 }}>{fallback}{action}</View>;
  }

  const textSize = fontSize * fontScale;
  const desired = textSize * formulaExPerEm;
  const availableWidth = Math.max(1, Math.floor(maxInlineWidth ?? windowWidth - 48));
  const inlineScale = Math.min(desired, textSize * 1.5625 / formula.height);
  const scale = inline ? (capture ? Math.min(inlineScale, availableWidth / formula.width) : inlineScale) : desired;
  const scaledWidth = Math.max(1, Math.ceil(formula.width * scale));
  const width = inline && capture ? Math.min(scaledWidth, availableWidth) : scaledWidth;
  const height = Math.max(1, Math.ceil(formula.height * scale));
  const capturedBlock = capture && !inline;
  // Native inline attachments sit on the baseline. Restore the depth of the TeX glyphs.
  const baseline = inline ? Math.min(formula.depth * scale, textSize / 4) : 0;
  const label = `公式 ${source.trim()}`;
  const equation = <View accessibilityRole="image" accessibilityLabel={label} accessible style={capturedBlock
    ? { alignSelf: 'center', width, maxWidth: '100%', aspectRatio: width / height }
    : { width, height, flexShrink: 0 }}>
    <SvgXml xml={formula.xml} width={capturedBlock ? '100%' : width} height={capturedBlock ? '100%' : height}
      color={colors.foreground} fallback={fallback} />
  </View>;
  if (capturedBlock) return equation;
  if (inline) return <View collapsable={false} style={{ width: Math.min(width, availableWidth), height, transform: baseline ? [{ translateY: baseline }] : undefined }}>
    {width <= availableWidth ? equation : <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false}
      style={{ height }}>{equation}</ScrollView>}
  </View>;
  return <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator style={{ width: '100%', flexGrow: 0 }}
    contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingVertical: 6 }}>{equation}</ScrollView>;
});
