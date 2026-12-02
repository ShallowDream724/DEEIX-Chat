import { randomUUID } from 'expo-crypto';
import { ChevronDown, ChevronUp, Ellipsis, Plus, X } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { ChatTheme } from '../theme/mobile-theme';
import { detectedProblemId, questionLabel, questionVersion, type CameraProblem, type QuestionRegion } from './camera-problems';
import { CameraQuestionCanvas } from './camera-question-canvas';
import { CameraQuestionReading, ReadingStatus, readingKey, type AnswerReading, type AnswerSource } from './camera-question-reading';
import { ReviewButton, ReviewPager } from './camera-review-controls';
import type { CameraFollowUpInput, CameraVisionOptions } from './camera-vision-api';
import type { CameraPage, useCameraVision } from './use-camera-vision';

type DraftPage = { pageId: string; start: CameraProblem[]; problems: CameraProblem[]; active?: string };
export type CameraQuestionViewState = {
  expanded: boolean;
  picks: Record<string, string>;
  sources: Record<string, AnswerSource>;
  reading: Record<string, AnswerReading>;
  offsets: Record<string, number>;
};
type Props = {
  page: CameraPage;
  index: number;
  colors: ChatTheme;
  options?: CameraVisionOptions;
  vision: ReturnType<typeof useCameraVision>;
  reviewBack: { current: (() => boolean) | undefined };
  workspace: { current: CameraQuestionViewState };
  onClose: () => void;
  onPage: (index: number) => void;
  onRetake: () => void;
  onRemove: () => void;
  onAdd?: () => void;
  onSendOriginal: () => void;
  onFollowUp?: (input: Omit<CameraFollowUpInput, 'pages'>) => boolean;
};

function onlyOnPage(problems: CameraProblem[], pageId: string) {
  return problems.flatMap((problem) => {
    const regions = problem.regions.filter((region) => region.pageId === pageId);
    return regions.length || problem.pageWithoutFrame === pageId ? [{ ...problem, regions }] : [];
  }).sort((a, b) => (a.regions[0]?.y ?? 1) - (b.regions[0]?.y ?? 1) || (a.regions[0]?.x ?? 1) - (b.regions[0]?.x ?? 1));
}

export function CameraQuestionReview(props: Props) {
  const { page, index, colors, vision, options, reviewBack, workspace } = props;
  const { width, height } = useWindowDimensions();
  const wide = width >= 760 && height >= 420;
  const [expanded, setExpanded] = useState(workspace.current.expanded);
  const [menu, setMenu] = useState(false);
  const [draft, setDraft] = useState<DraftPage>();
  const [numberEntry, setNumberEntry] = useState<string>();
  const [picks, setPicks] = useState(workspace.current.picks);
  const [sources, setSources] = useState(workspace.current.sources);
  const [reading, setReading] = useState(workspace.current.reading);
  workspace.current = { ...workspace.current, expanded, picks, sources, reading };
  const expandedRef = useRef(expanded);
  const editing = draft?.pageId === page.id;
  const edit = editing ? draft : undefined;
  const paperOpen = wide || expanded || editing;
  expandedRef.current = paperOpen;
  const collapseAllowed = useRef(!wide && !editing);
  collapseAllowed.current = !wide && !editing;
  const dockGesture = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => collapseAllowed.current && Math.abs(gesture.dy) > 9 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
    onPanResponderRelease: (_, gesture) => {
      if (gesture.dy > 30 && !expandedRef.current) setExpanded(true);
      if (gesture.dy < -30 && expandedRef.current) setExpanded(false);
    },
  })).current;
  const finalized = onlyOnPage(vision.problems, page.id);
  const onPage = edit?.problems.filter((problem) => problem.regions.length || problem.pageWithoutFrame === page.id) ?? finalized;
  const activeId = picks[page.id] ?? '';
  const activeFrame = onPage.find((problem) => problem.id === activeId) ?? onPage[0];
  const activeProblem = activeFrame && vision.problems.find((problem) => problem.id === activeFrame.id);
  const source = activeFrame ? sources[activeFrame.id] ?? 'bank' : 'bank';
  const activeReading = activeProblem ? readingKey(activeProblem, source) : '';
  const currentRegion = activeFrame?.regions.find(({ id }) => id === edit?.active) ?? activeFrame?.regions[0];
  const previous = vision.pages[index - 1];
  const previousQuestion = previous && onlyOnPage(vision.problems, previous.id).filter((item) => item.regions.length).at(-1);

  useEffect(() => {
    reviewBack.current = () => {
      if (editing) { setDraft(undefined); return true; }
      if (numberEntry !== undefined) { setNumberEntry(undefined); return true; }
      if (menu) { setMenu(false); return true; }
      return false;
    };
    return () => { reviewBack.current = undefined; };
  }, [editing, menu, numberEntry, reviewBack]);

  function pick(id: string, region?: string) {
    setPicks((current) => current[page.id] === id ? current : { ...current, [page.id]: id });
    vision.freezeProblem(id);
    if (region && editing) setDraft((current) => current && current.active !== region ? { ...current, active: region } : current);
  }

  function beginEdit() {
    if (editing) return;
    setExpanded(true);
    setDraft({ pageId: page.id, start: finalized, problems: finalized, active: activeFrame?.regions[0]?.id });
  }

  function beginDrag(id: string, region: string) {
    pick(id, region);
    if (!editing) {
      setExpanded(true);
      setDraft({ pageId: page.id, start: finalized, problems: finalized, active: region });
    }
  }

  function changeProblem(id: string, change: (problem: CameraProblem) => CameraProblem) {
    setDraft((current) => current ? { ...current, problems: current.problems.map((item) => item.id === id ? change(item) : item) } : current);
  }

  function changeRegion(id: string, region: QuestionRegion) {
    changeProblem(id, (problem) => ({ ...problem, regions: problem.regions.map((entry) => entry.id === region.id ? region : entry) }));
  }

  function addRegion(figure: boolean) {
    const id = randomUUID();
    const base: QuestionRegion = { id, pageId: page.id, kind: figure ? 'figure' : 'stem', x: 0.16, y: figure ? 0.38 : 0.22, width: 0.68, height: figure ? 0.28 : 0.24 };
    if (activeFrame && (figure || !activeFrame.regions.length)) {
      changeProblem(activeFrame.id, (problem) => ({ ...problem, regions: [...problem.regions, base] }));
      pick(activeFrame.id, id);
    } else if (!figure) {
      const problem: CameraProblem = { id: `manual:${id}`, label: `${onPage.length + 1}`, regions: [base], editedPages: new Set([page.id]) };
      setDraft((current) => current ? { ...current, active: id, problems: [...current.problems, problem] } : current);
      pick(problem.id, id);
    }
  }

  function attachToPrevious() {
    if (!previousQuestion || !activeFrame || activeFrame.id === previousQuestion.id || !currentRegion) return;
    setDraft((current) => {
      if (!current) return current;
      const destination = current.problems.find((item) => item.id === previousQuestion.id);
      const problems = current.problems.map((item) => {
        if (item.id === activeFrame.id) return { ...item, regions: item.regions.filter((region) => region.id !== currentRegion.id) };
        if (item.id === previousQuestion.id) return { ...item, regions: [...item.regions, currentRegion] };
        return item;
      });
      if (!destination) problems.push({ ...previousQuestion, regions: [currentRegion] });
      return { ...current, active: currentRegion.id, problems };
    });
    pick(previousQuestion.id, currentRegion.id);
  }

  function finishEdit() {
    if (!edit) return;
    const before = new Map(edit.start.map((problem) => [problem.id, problem]));
    const changed = edit.problems.filter((problem) => {
      const original = before.get(problem.id);
      return !original || original.label !== problem.label || questionVersion(original) !== questionVersion(problem);
    }).map((problem) => ({ ...problem, label: problem.label.trim() || '手选题' }));
    if (changed.length) vision.editPage(page.id, changed);
    setDraft(undefined);
  }

  function useWholePage(run = false) {
    const id = vision.wholePage(page.id);
    pick(id);
    if (run) {
      setSources((current) => ({ ...current, [id]: 'model' }));
      void vision.solve('page', page.id);
    }
  }

  function solvePage() {
    if (!finalized.length) { useWholePage(true); return; }
    if (activeFrame) setSources((current) => ({ ...current, [activeFrame.id]: 'model' }));
    void vision.solve('page', page.id);
  }

  function solveByNumber() {
    const number = numberEntry?.trim();
    if (!number) return;
    const key = detectedProblemId(number, number);
    const known = finalized.find((item) => detectedProblemId(item.label, item.label) === key);
    const id = known?.id ?? vision.questionByNumber(page.id, number);
    pick(id);
    setSources((current) => ({ ...current, [id]: 'model' }));
    setNumberEntry(undefined);
    void vision.solve('selected', id);
  }

  function updateReading(update: Partial<AnswerReading>) {
    if (!activeReading) return;
    if (update.offset !== undefined) workspace.current.offsets[activeReading] = update.offset;
    if (Object.keys(update).some((key) => key !== 'offset')) setReading((current) => ({ ...current, [activeReading]: { ...current[activeReading], ...update } }));
  }

  const inspectText = onPage.length ? undefined : page.inspection === 'loading' ? '正在识别题目，可以先手选。'
    : page.inspection === 'timeout' ? '识别超时，可以手选题框或使用整页。'
      : page.inspection === 'error' ? '无法识别这张照片，可以手选题框。'
        : page.inspection === 'disabled' ? '可以手选题框，或使用整页。' : '未找到题框，可以手选。';

  return <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <View style={[styles.header, { borderColor: colors.border }]}>
      <ReviewButton colors={colors} label="关闭拍题" icon={<X size={21} color={colors.foreground} />} onPress={props.onClose} />
      <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>{editing ? '调整题框' : '拍题'}</Text>
      <View style={styles.headerActions}>
        {editing ? <ReviewButton colors={colors} label="完成" kind="primary" onPress={finishEdit} /> : <>
          {props.onAdd ? <ReviewButton colors={colors} label="继续拍" icon={<Plus size={21} color={colors.foreground} />} onPress={props.onAdd} /> : null}
          <ReviewButton colors={colors} label={menu ? '关闭照片操作' : '照片操作'} icon={<Ellipsis size={21} color={colors.foreground} />} onPress={() => setMenu(!menu)} />
        </>}
      </View>
    </View>
    {menu && !editing ? <View style={[styles.menu, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <ReviewButton colors={colors} label="重拍本页" onPress={() => { setMenu(false); props.onRetake(); }} />
      <ReviewButton colors={colors} label="移除本页" onPress={() => { setMenu(false); props.onRemove(); }} />
      <ReviewButton colors={colors} label="发送原图" onPress={props.onSendOriginal} />
      <ReviewButton colors={colors} label="用整页查题" onPress={() => { setMenu(false); useWholePage(); }} />
      {options?.onSolve ? <ReviewButton colors={colors} label="按题号解答" onPress={() => { setMenu(false); setNumberEntry(''); }} /> : null}
    </View> : null}
    {numberEntry !== undefined ? <View style={[styles.numberEntry, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <TextInput autoFocus maxLength={32} value={numberEntry} onChangeText={setNumberEntry} accessibilityLabel="待解答的题号" placeholder="输入题号"
        placeholderTextColor={colors.muted} onSubmitEditing={solveByNumber} returnKeyType="go"
        style={[styles.numberInput, styles.grow, { color: colors.foreground, borderColor: colors.border }]} />
      <ReviewButton colors={colors} label="取消" onPress={() => setNumberEntry(undefined)} />
      <ReviewButton colors={colors} label="AI 解答" kind="primary" disabled={vision.busySolving || !numberEntry.trim()} onPress={solveByNumber} />
    </View> : null}
    <View style={[styles.workspace, wide && styles.columns]}>
      {paperOpen ? <View style={[styles.paper, wide ? styles.paperWide : editing ? styles.paperEditing : styles.paperPhone,
        wide && { borderRightWidth: StyleSheet.hairlineWidth, borderColor: colors.border }]}>
        <CameraQuestionCanvas page={page} colors={colors} problems={onPage} selected={activeFrame?.id}
          selectedRegion={currentRegion?.id} editing={editing} onPick={pick} onStart={beginDrag} onChange={changeRegion} />
        <SafeAreaView edges={wide || editing ? ['bottom'] : []} style={[styles.paperTools, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          {editing ? <>
            {activeFrame ? <View style={styles.editRow}>
              <TextInput accessibilityLabel="题号" value={activeFrame.label} maxLength={32} placeholder="题号" placeholderTextColor={colors.muted}
                onChangeText={(label) => changeProblem(activeFrame.id, (item) => ({ ...item, label }))}
                style={[styles.numberInput, { color: colors.foreground, borderColor: colors.border }]} />
              <ReviewButton colors={colors} label="移除选框" disabled={!currentRegion} onPress={() => changeProblem(activeFrame.id, (item) => ({
                ...item, regions: item.regions.filter((region) => region.id !== currentRegion?.id),
              }))} />
              {previousQuestion && activeFrame.id !== previousQuestion.id ? <ReviewButton colors={colors} label="接上一页" onPress={attachToPrevious} /> : null}
            </View> : null}
            <View style={styles.editRow}>
              <ReviewButton colors={colors} label="新题框" kind="outline" onPress={() => addRegion(false)} />
              <ReviewButton colors={colors} label="加配图框" kind="outline" onPress={() => addRegion(true)} disabled={!activeFrame?.regions.length} />
              <ReviewButton colors={colors} label="取消" onPress={() => setDraft(undefined)} />
            </View>
          </> : <>
            <ReviewPager index={index} count={vision.pages.length} onPage={props.onPage} colors={colors} />
            <View style={styles.paperActions}>
              <ReviewButton colors={colors} label={finalized.length ? '调框' : '手动框题'} kind="outline" onPress={beginEdit} />
              {options?.onSolve ? <ReviewButton colors={colors} label="整页 AI 解答" disabled={vision.busySolving} onPress={solvePage} /> : null}
            </View>
          </>}
        </SafeAreaView>
      </View> : null}
      {!wide && !editing ? <View {...dockGesture.panHandlers}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} accessibilityLabel={expanded ? '收起卷面' : '展开卷面'}
          onPress={() => setExpanded(!expanded)} style={[styles.dock, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={[styles.grab, { backgroundColor: colors.border }]} />
          {expanded ? <ChevronUp size={15} color={colors.muted} /> : <ChevronDown size={15} color={colors.muted} />}
          <Text style={[styles.dockLabel, { color: colors.muted }]}>{expanded ? '收起卷面' : `展开卷面 · 第 ${index + 1} 页`}</Text>
        </Pressable>
      </View> : null}
      {(!editing || wide) ? <SafeAreaView edges={['bottom']} style={[styles.reader, { backgroundColor: colors.background }]}>
        {onPage.length ? <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[styles.questions, { borderColor: colors.border }]}
          contentContainerStyle={styles.questionList} keyboardShouldPersistTaps="always">
          {onPage.map((item) => <ReviewButton key={item.id} colors={colors} label={questionLabel(item.label)}
            kind={item.id === activeFrame?.id ? 'selected' : 'quiet'} onPress={() => pick(item.id)} />)}
        </ScrollView> : null}
        {activeProblem && !editing ? <>
          <View style={[styles.sourceTabs, { borderColor: colors.border }]}>
            <SourceTab selected={source === 'bank'} label="题库" colors={colors} onPress={() => { pick(activeProblem.id); setSources((current) => ({ ...current, [activeProblem.id]: 'bank' })); }} />
            <SourceTab selected={source === 'model'} label="AI" colors={colors} onPress={() => { pick(activeProblem.id); setSources((current) => ({ ...current, [activeProblem.id]: 'model' })); }} />
          </View>
          <CameraQuestionReading key={activeReading} problem={activeProblem} source={source}
            reading={{ ...reading[activeReading], offset: workspace.current.offsets[activeReading] }} onReading={updateReading}
            onExpand={() => setExpanded(true)} onCollapse={() => { if (collapseAllowed.current) setExpanded(false); }}
            colors={colors} vision={vision} options={options} onFollowUp={props.onFollowUp} />
        </> : !editing ? <View style={styles.empty}>
          <ReadingStatus colors={colors} loading={page.inspection === 'loading'} message={inspectText ?? '选一个题框查看答案。'} />
          <ReviewButton colors={colors} label="使用整页" kind="outline" onPress={() => useWholePage()} />
          {options?.onSolve ? <ReviewButton colors={colors} label="按题号解答" onPress={() => setNumberEntry('')} /> : null}
          {!paperOpen ? <ReviewButton colors={colors} label="手动框题" onPress={beginEdit} /> : null}
        </View> : null}
      </SafeAreaView> : null}
    </View>
  </KeyboardAvoidingView>;
}

function SourceTab({ selected, label, colors, onPress }: { selected: boolean; label: string; colors: ChatTheme; onPress: () => void }) {
  return <Pressable accessibilityRole="tab" accessibilityState={{ selected }} onPress={onPress}
    style={[styles.sourceTab, { borderBottomColor: selected ? colors.accent : 'transparent' }]}>
    <Text style={[styles.sourceLabel, { color: selected ? colors.foreground : colors.muted }]}>{label}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  header: { minHeight: 52, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  headerActions: { minWidth: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end' },
  title: { position: 'absolute', left: 100, right: 100, textAlign: 'center', fontSize: 16, fontWeight: '600' },
  menu: { paddingHorizontal: 11, paddingVertical: 3, flexDirection: 'row', flexWrap: 'wrap', gap: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  workspace: { flex: 1, minHeight: 0 },
  columns: { flexDirection: 'row' },
  paper: { minHeight: 0 },
  paperPhone: { flex: 0.96, maxHeight: '57%' },
  paperWide: { flex: 1.04, minWidth: 0 },
  paperEditing: { flex: 1 },
  paperTools: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 9, paddingVertical: 2 },
  paperActions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  editRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingVertical: 3 },
  numberInput: { borderWidth: StyleSheet.hairlineWidth, minWidth: 66, maxWidth: 125, borderRadius: 8, fontSize: 14, paddingHorizontal: 8, paddingVertical: 6, minHeight: 38 },
  numberEntry: { alignItems: 'center', flexDirection: 'row', gap: 7, padding: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  grow: { flex: 1, maxWidth: undefined },
  dock: { minHeight: 36, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 4, alignItems: 'center', justifyContent: 'center', paddingTop: 3 },
  grab: { height: 3, width: 26, borderRadius: 3, position: 'absolute', top: 3 },
  dockLabel: { fontSize: 12, fontWeight: '600' },
  reader: { flex: 1, minWidth: 0, minHeight: 0 },
  questions: { minHeight: 46, maxHeight: 52, flexGrow: 0, borderBottomWidth: StyleSheet.hairlineWidth },
  questionList: { gap: 3, alignItems: 'center', paddingHorizontal: 11 },
  sourceTabs: { flexDirection: 'row', paddingHorizontal: 16, gap: 20, borderBottomWidth: StyleSheet.hairlineWidth },
  sourceTab: { minWidth: 56, minHeight: 42, borderBottomWidth: 2, justifyContent: 'center', alignItems: 'center' },
  sourceLabel: { fontSize: 14, fontWeight: '700' },
  empty: { paddingHorizontal: 17, paddingVertical: 12, alignItems: 'flex-start', gap: 8 },
});
