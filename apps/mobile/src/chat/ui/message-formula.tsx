import { memo, useMemo } from 'react';
import { ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import type { ChatTheme } from './theme';

type EquationProps = { source: string; colors: ChatTheme; inline?: boolean; maxInlineWidth?: number };
let svgEngine: typeof import('./math-svg') | undefined;

export function clearDisplayedFormulas() { svgEngine?.clearFormulaCache(); }

export const MessageFormula = memo(function MessageFormula({ source, colors, inline, maxInlineWidth = 180 }: EquationProps) {
  const { fontScale } = useWindowDimensions();
  const formula = useMemo(() => {
    svgEngine ??= require('./math-svg') as typeof import('./math-svg');
    return svgEngine.formulaSVG(source, !inline);
  }, [inline, source]);
  const fallback = <Text selectable style={{ color: colors.foreground, fontFamily: 'monospace', fontSize: 14 }}>{source.trim()}</Text>;
  if (!formula) return fallback;

  const desired = (inline ? 8 : 9) * fontScale;
  const scale = inline ? Math.min(desired, maxInlineWidth / formula.width, 25 * fontScale / formula.height) : desired;
  const width = Math.max(1, Math.ceil(formula.width * scale));
  const height = Math.max(1, Math.ceil(formula.height * scale));
  const equation = <View accessibilityRole="image" accessibilityLabel={`公式 ${source.trim()}`} accessible
    style={{ width, height, paddingTop: 0 }}>
    <SvgXml xml={formula.xml} width={width} height={height} color={colors.foreground} fallback={fallback} />
  </View>;
  if (inline) return equation;
  return <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator style={{ flexGrow: 0 }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingVertical: 4 }}>{equation}</ScrollView>;
});
