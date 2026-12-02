import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { useEffect, useEffectEvent, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { IconButton } from '../chat/ui/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { QuestionBankContent } from './bank-content';
import type { QuestionBankCandidate } from './client';

type Props = {
  candidates: readonly QuestionBankCandidate[];
  onSelectionChange?: (candidate: QuestionBankCandidate | undefined) => void;
  selectedIndex?: number;
  onIndexChange?: (index: number) => void;
};

export function QuestionBankResults({ candidates, onSelectionChange, selectedIndex, onIndexChange }: Props) {
  const { colors } = useMobileTheme();
  const [selection, setSelection] = useState({ candidates, index: 0 });
  const requestedIndex = selectedIndex ?? (selection.candidates === candidates ? selection.index : 0);
  const index = Math.max(0, Math.min(requestedIndex, candidates.length - 1));
  const candidate = candidates[index];
  const reportSelection = useEffectEvent((value: QuestionBankCandidate | undefined) => onSelectionChange?.(value));
  useEffect(() => { reportSelection(candidate); }, [candidate]);
  const select = (value: number) => {
    if (selectedIndex === undefined) setSelection({ candidates, index: value });
    onIndexChange?.(value);
  };

  if (!candidate) return <Text accessibilityLiveRegion="polite" style={{ color: colors.muted, fontSize: 14, lineHeight: 21 }}>题库未找到匹配题目。</Text>;

  const fields = [
    ['题目', candidate.questionContent],
    ['答案', candidate.questionAnswer],
    ['解析', candidate.questionAnalysis],
  ] as const;

  return <View style={styles.result}>
    <View style={[styles.header, { borderBottomColor: colors.border }]}>
      <Text accessibilityRole="header" style={[styles.source, { color: colors.muted }]}>{candidate.source}</Text>
      {candidates.length > 1 ? <View style={styles.navigation}>
        <IconButton icon={ChevronLeft} label="上一条题库候选" colors={colors} disabled={index <= 0}
          onPress={() => select(index - 1)} />
        <Text accessibilityLiveRegion="polite" accessibilityLabel={`第 ${index + 1} 条，共 ${candidates.length} 条候选`} style={[styles.position, { color: colors.muted }]}>
          {index + 1} / {candidates.length}
        </Text>
        <IconButton icon={ChevronRight} label="下一条题库候选" colors={colors} disabled={index + 1 >= candidates.length}
          onPress={() => select(index + 1)} />
      </View> : null}
    </View>
    {fields.map(([label, content]) => content ? <View key={`${index}-${label}`} style={styles.field}>
      <Text accessibilityRole="header" style={[styles.fieldLabel, { color: colors.foreground }]}>{label}</Text>
      <QuestionBankContent content={content} colors={colors} />
    </View> : null)}
  </View>;
}

const styles = StyleSheet.create({
  result: { gap: 14 },
  header: { minHeight: 40, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  source: { flex: 1, fontSize: 13, lineHeight: 19 },
  navigation: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  position: { fontSize: 13, lineHeight: 19, fontVariant: ['tabular-nums'] },
  field: { gap: 4 },
  fieldLabel: { fontSize: 14, lineHeight: 21, fontWeight: '600' },
});
