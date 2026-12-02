import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { ArrowRight, Camera } from 'lucide-react-native';
import { MessageMarkdown } from '../chat/ui/message-markdown';
import { RichReader } from '../chat/ui/rich-reader';
import { isQuestionCropAvailable } from '../question-crop';
import { prepareQuestionBankFollowupImages, QuestionBankBinding, QuestionBankResults, questionBankFollowupContext } from '../question-bank';
import { useMobileTheme, type ChatTheme } from '../theme/mobile-theme';
import { questionLabel, questionVersion, type CameraProblem } from './camera-problems';
import { ReviewButton } from './camera-review-controls';
import type { CameraFollowUpInput, CameraVisionOptions } from './camera-vision-api';
import type { useCameraVision } from './use-camera-vision';

export type AnswerSource = 'bank' | 'model';
export type AnswerReading = { offset?: number; candidate?: number; workingPrompt?: string; asking?: boolean };
type Vision = ReturnType<typeof useCameraVision>;
type FollowUp = Omit<CameraFollowUpInput, 'pages'>;

export function CameraQuestionReading({ problem, source, reading, onReading, onExpand, onCollapse, colors, vision, options, onFollowUp, onAdd }: {
  problem: CameraProblem;
  source: AnswerSource;
  reading: AnswerReading;
  onReading: (reading: Partial<AnswerReading>) => void;
  onExpand: () => void;
  onCollapse: () => void;
  colors: ChatTheme;
  vision: Vision;
  options?: CameraVisionOptions;
  onFollowUp?: (input: FollowUp) => boolean;
  onAdd?: () => void;
}) {
  const { dark } = useMobileTheme();
  const [richContent, setRichContent] = useState('');
  const [followError, setFollowError] = useState('');
  const [preparingFollowUp, setPreparingFollowUp] = useState(false);
  const followWork = useRef<AbortController | null>(null);
  const [binding, setBinding] = useState(false);
  const scroll = useRef<ScrollView>(null);
  const scrollY = useRef(reading.offset ?? 0);
  const beginTouch = useRef<{ x: number; y: number; atTop: boolean } | null>(null);
  const restored = useRef(false);
  const result = vision.results[problem.id];
  const answer = source === 'model' && result?.model?.kind === 'answer' ? result.model.answer : undefined;
  const candidates = source === 'bank' && result?.bank?.kind === 'answer' ? result.bank.candidates : undefined;
  const candidate = candidates?.[Math.max(0, Math.min(reading.candidate ?? 0, candidates.length - 1))];

  useEffect(() => () => { followWork.current?.abort(); }, []);

  async function sendFollowup() {
    const parts = candidate && questionBankFollowupContext(candidate);
    const prompt = reading.workingPrompt?.trim() ?? '';
    if (!prompt || !onFollowUp || followWork.current) return;
    const controller = new AbortController();
    followWork.current = controller;
    const { signal } = controller;
    let images: Awaited<ReturnType<typeof prepareQuestionBankFollowupImages>> | undefined;
    let transferred = false;
    try {
      if (parts?.imageURLs.length) {
        setPreparingFollowUp(true);
        images = await prepareQuestionBankFollowupImages(parts.imageURLs, signal);
      }
      if (signal.aborted) return;
      transferred = onFollowUp({
        source, questionId: problem.id, label: problem.label, regions: problem.regions, prompt,
        pageIds: problem.pageWithoutFrame ? [problem.pageWithoutFrame] : undefined,
        question: parts?.questionContent ?? problem.text, answer: parts?.questionAnswer ?? answer?.answer ?? '',
        analysis: parts?.questionAnalysis ?? answer?.analysis ?? '', imageURLs: parts?.imageURLs,
        relatedAttachments: images?.attachments,
      });
      if (!transferred) setFollowError('当前对话暂时无法接收追问。');
    } catch {
      if (!signal.aborted) setFollowError('无法准备题库配图，请重试。');
    } finally {
      if (!transferred) images?.dispose();
      if (followWork.current === controller) {
        followWork.current = null;
        if (!signal.aborted) setPreparingFollowUp(false);
      }
    }
  }

  function cancelFollowUp() {
    followWork.current?.abort();
    followWork.current = null;
    setPreparingFollowUp(false);
    setFollowError('');
    onReading({ asking: false });
  }

  const bankSection = () => {
    if (!options?.bankOwner || !isQuestionCropAvailable) return <ReadingStatus colors={colors} message="当前设备无法裁图查题，可以切换到 AI。" />;
    if (binding || result?.bank?.kind === 'binding') {
      return <QuestionBankBinding owner={options.bankOwner} onUnbound={vision.clearBankResults} onBound={() => {
        setBinding(false);
        if (result?.bank?.kind === 'binding') void vision.lookup(problem.id, true);
      }} />;
    }
    if (!problem.regions.length) return <ReadingStatus colors={colors} message="题库需要题框。展开卷面后可以手选。" action="展开卷面" onAction={onExpand} />;
    switch (result?.bank?.kind) {
      case 'answer': return <QuestionBankResults candidates={result.bank.candidates} selectedIndex={reading.candidate ?? 0}
        onIndexChange={(candidate) => { onReading({ candidate, offset: 0 }); scroll.current?.scrollTo({ y: 0, animated: false }); }} />;
      case 'loading': return <ReadingStatus loading colors={colors} message="在题库中查找原题" />;
      case 'error': return <ReadingStatus colors={colors} message={result.bank.message} action="重试查题" onAction={() => void vision.lookup(problem.id, true)} />;
      case 'empty': return <ReadingStatus colors={colors} message="题库未找到匹配题目。" />;
      default: return <ReadingStatus colors={colors} message={problem.provisional ? '正在定位题目' : '正在准备题目'} />;
    }
  };

  const modelSection = () => {
    if (!options?.onSolve) return <ReadingStatus colors={colors} message="当前会话无法用 AI 解题。" />;
    if (answer) return <View style={styles.solution}>
      {[["答案", answer.answer], ["解析", answer.analysis]].filter(([, value]) => value.trim()).map(([label, value]) => <View key={label} style={styles.field}>
        <Text accessibilityRole="header" style={[styles.section, { color: colors.foreground }]}>{label}</Text>
        <MessageMarkdown content={value} colors={colors} origin={options.origin} onOpenRich={() => setRichContent(value)}
          onImage={(uri) => void Linking.openURL(uri).catch(() => {})} />
      </View>)}
    </View>;
    if (result?.model?.kind === 'loading') return <ReadingStatus loading colors={colors} message="正在生成解答" action="停止" onAction={vision.cancelSolve} />;
    return <ReadingStatus colors={colors}
      message={result?.model?.kind === 'error' ? result.model.message : `让当前对话模型解答${questionLabel(problem.label)}。`}
      action={result?.model?.kind === 'error' ? '重试解答' : '解答本题'} disabled={vision.busySolving}
      onAction={() => void vision.solve('selected', problem.id)} />;
  };

  return <View style={styles.body}>
    <ScrollView ref={scroll} style={styles.scroll} contentContainerStyle={styles.reading} keyboardShouldPersistTaps="handled"
      onContentSizeChange={() => {
        if (restored.current) return;
        restored.current = true;
        if (scrollY.current > 0) scroll.current?.scrollTo({ y: scrollY.current, animated: false });
      }}
      scrollEventThrottle={32} onScroll={(event) => {
        const offset = Math.max(0, event.nativeEvent.contentOffset.y);
        if (offset > 14 && offset > scrollY.current + 1) onCollapse();
        scrollY.current = offset;
        onReading({ offset });
      }} onTouchStart={({ nativeEvent }) => { beginTouch.current = { x: nativeEvent.pageX, y: nativeEvent.pageY, atTop: scrollY.current <= 2 }; }}
      onTouchCancel={() => { beginTouch.current = null; }}
      onTouchEnd={(event) => {
        const start = beginTouch.current;
        beginTouch.current = null;
        if (!start) return;
        const dy = event.nativeEvent.pageY - start.y;
        if (Math.abs(dy) < 44 || Math.abs(dy) <= Math.abs(event.nativeEvent.pageX - start.x)) return;
        if (dy < 0) onCollapse();
        else if (start.atTop && scrollY.current <= 2) onExpand();
      }}>
      {source === 'bank' ? <View style={styles.solution}>
        {bankSection()}
        {options?.bankOwner && result?.bank?.kind !== 'binding' ? <View style={styles.binding}>
          <ReviewButton label={binding ? '返回题库结果' : '管理题库绑定'} colors={colors} onPress={() => setBinding(!binding)} />
        </View> : null}
      </View> : modelSection()}
    </ScrollView>
    {(onAdd || onFollowUp) && !binding ? <View style={[styles.followup, { borderColor: colors.border }]}>
      {reading.asking ? <>
        <TextInput value={reading.workingPrompt ?? ''} editable={!preparingFollowUp} onChangeText={(workingPrompt) => { setFollowError(''); onReading({ workingPrompt }); }}
          autoFocus multiline placeholder="想继续问什么？" placeholderTextColor={colors.muted} accessibilityLabel="追问题目"
          style={[styles.followInput, { color: colors.foreground, borderColor: colors.border }]} />
        {followError ? <Text accessibilityRole="alert" style={[styles.note, { color: colors.danger }]}>{followError}</Text> : null}
        <View style={styles.followActions}>
          <ReviewButton label="取消" colors={colors} onPress={cancelFollowUp} />
          {preparingFollowUp ? <ActivityIndicator accessibilityLabel="正在准备题库配图" color={colors.accent} size="small" /> : null}
          <ReviewButton label="在对话中继续" colors={colors} kind="primary" disabled={preparingFollowUp || !reading.workingPrompt?.trim()}
            onPress={() => void sendFollowup()} />
        </View>
      </> : <View style={styles.footerRow}>
        {onAdd ? <Pressable accessibilityRole="button" onPress={onAdd} style={styles.retake}>
          <Camera size={22} color={colors.foreground} /><Text style={[styles.caption, { color: colors.muted }]}>再拍一页</Text>
        </Pressable> : null}
        {onFollowUp ? <Pressable accessibilityRole="button" accessibilityLabel="追问这道题"
          style={[styles.ask, { backgroundColor: colors.surface, borderColor: colors.border }]}
          onPress={() => { onCollapse(); onReading({ asking: true }); }}>
          <Text style={[styles.askLabel, { color: colors.muted }]}>继续问这道题</Text><ArrowRight size={19} color={colors.accent} />
        </Pressable> : null}
      </View>}
    </View> : null}
    {richContent ? <RichReader content={richContent} colors={colors} dark={dark} onClose={() => setRichContent('')} /> : null}
  </View>;
}

export function readingKey(problem: CameraProblem, source: AnswerSource) {
  return JSON.stringify([problem.id, questionVersion(problem), source]);
}

export function ReadingStatus({ colors, loading, message, action, disabled, onAction }: {
  colors: ChatTheme; message: string; loading?: boolean; action?: string; disabled?: boolean; onAction?: () => void;
}) {
  return <View style={styles.status}>
    <View style={styles.statusLine}>
      {loading ? <ActivityIndicator color={colors.accent} size="small" /> : null}
      <Text accessibilityLiveRegion="polite" style={[styles.note, { color: colors.muted }]}>{message}</Text>
    </View>
    {action && onAction ? <ReviewButton colors={colors} label={action} kind={loading ? 'outline' : 'primary'} disabled={disabled} onPress={onAction} /> : null}
  </View>;
}

const styles = StyleSheet.create({
  body: { flex: 1, minHeight: 0 },
  scroll: { flex: 1, minHeight: 0 },
  reading: { paddingHorizontal: 17, paddingTop: 14, paddingBottom: 24 },
  solution: { gap: 20 },
  field: { gap: 7 },
  section: { fontSize: 15, fontWeight: '700' },
  status: { alignItems: 'flex-start', gap: 13, paddingVertical: 7 },
  statusLine: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  note: { flexShrink: 1, fontSize: 14, lineHeight: 22 },
  followup: { gap: 6, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingVertical: 8 },
  footerRow: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  retake: { alignItems: 'center', justifyContent: 'center', minWidth: 46, minHeight: 44, gap: 2 },
  caption: { fontSize: 11 },
  ask: { flex: 1, minHeight: 43, borderWidth: StyleSheet.hairlineWidth, borderRadius: 13, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  askLabel: { fontSize: 15 },
  followInput: { minHeight: 44, maxHeight: 96, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, fontSize: 15, paddingHorizontal: 10 },
  followActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 5 },
  binding: { alignItems: 'flex-start' },
});
