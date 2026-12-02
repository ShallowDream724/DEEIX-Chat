import { randomUUID } from 'expo-crypto';
import { Camera, ChevronLeft, Crop, Ellipsis } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Animated, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { QuestionBankBinding } from '../question-bank';
import { isQuestionCropAvailable } from '../question-crop';
import type { ChatTheme } from '../theme/mobile-theme';
import { detectedProblemId, questionVersion, type CameraProblem, type QuestionRegion } from './camera-problems';
import { CameraQuestionCanvas } from './camera-question-canvas';
import { CameraQuestionReading, ReadingStatus, readingKey, type AnswerReading, type AnswerSource } from './camera-question-reading';
import { ReviewButton, ReviewPager } from './camera-review-controls';
import type { CameraFollowUpInput, CameraVisionOptions } from './camera-vision-api';
import { bankQuestionVersion, type CameraPage, type useCameraVision } from './use-camera-vision';
import { useQuestionSheet, type PaperPosition } from './use-question-sheet';

type DraftPage = { pageId: string; start: CameraProblem[]; problems: CameraProblem[]; active?: string };
export type CameraQuestionViewState = {
  position?: PaperPosition;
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
  const wide = width >= 760 && width > height && height >= 420;
  const [bodyHeight, setBodyHeight] = useState(height);
  const sheet = useQuestionSheet(bodyHeight, workspace.current.position ?? 'split');
  const [menu, setMenu] = useState(false);
  const [times, setTimes] = useState(false);
  const [draft, setDraft] = useState<DraftPage>();
  const [inline, setInline] = useState(false);
  const [lastRelease, setLastRelease] = useState(0);
  const dragging = useRef(false);
  const [numberEntry, setNumberEntry] = useState<string>();
  const [managingBinding, setManagingBinding] = useState(false);
  const [picks, setPicks] = useState(workspace.current.picks);
  const [sources, setSources] = useState(workspace.current.sources);
  const wantedSolve = useRef<string | undefined>(undefined);
  const [reading, setReading] = useState(workspace.current.reading);
  workspace.current = { ...workspace.current, position: sheet.position, picks, sources, reading };
  const editing = draft?.pageId === page.id;
  const edit = editing ? draft : undefined;
  const editingPanel = editing && !inline;
  const finalized = onlyOnPage(vision.problems, page.id);
  const onPage = edit?.problems.filter((problem) => problem.regions.length || problem.pageWithoutFrame === page.id) ?? finalized;
  const activeId = picks[page.id] ?? '';
  const activeFrame = onPage.find((problem) => problem.id === activeId) ?? onPage[0];
  const rail = useRef<ScrollView>(null);
  const railWidth = useRef(0);
  const frameIndex = activeFrame ? onPage.findIndex((item) => item.id === activeFrame.id) : 0;
  useEffect(() => {
    if (railWidth.current > 0) rail.current?.scrollTo({ x: Math.max(0, 14 + frameIndex * 41 - (railWidth.current - 34) / 2), animated: true });
  }, [frameIndex, page.id]);
  const activeProblem = activeFrame && vision.problems.find((problem) => problem.id === activeFrame.id);
  const frameChanged = activeProblem && editing && activeFrame && questionVersion(activeFrame) !== questionVersion(onlyOnPage([activeProblem], page.id)[0] ?? activeProblem);
  const bankOwner = vision.questionBankEnabled && isQuestionCropAvailable ? options?.bankOwner : undefined;
  const source = bankOwner ? (activeFrame && sources[activeFrame.id]) ?? 'bank' : 'model';
  const showBinding = source === 'bank' && (managingBinding || vision.bankBindingRequired);
  const activeReading = activeProblem ? readingKey(activeProblem, source) : '';
  const currentRegion = activeFrame?.regions.find(({ id }) => id === edit?.active) ?? activeFrame?.regions[0];
  const previous = vision.pages[index - 1];
  const previousQuestion = previous && onlyOnPage(vision.problems, previous.id).filter((item) => item.regions.length).at(-1);
  const bankVersion = activeProblem && bankQuestionVersion(activeProblem);
  const lookup = useRef(vision.lookup);
  lookup.current = vision.lookup;
  const cancelLookup = useRef(vision.cancelLookup);
  cancelLookup.current = vision.cancelLookup;
  useEffect(() => {
    if (editing || source !== 'bank' || !bankVersion || !bankOwner || showBinding) return;
    void lookup.current(bankVersion);
    return () => cancelLookup.current(bankVersion);
  }, [bankVersion, editing, source, showBinding, bankOwner?.origin, bankOwner?.userId]);
  useEffect(() => {
    if (!activeProblem || wantedSolve.current !== activeProblem.id || source !== 'model' || editing || vision.busySolving) return;
    wantedSolve.current = undefined;
    if (!vision.results[activeProblem.id]?.model) void vision.solve('selected', activeProblem.id);
  });

  useEffect(() => {
    reviewBack.current = () => {
      if (editing) { setDraft(undefined); return true; }
      if (numberEntry !== undefined) { setNumberEntry(undefined); return true; }
      if (times) { setTimes(false); return true; }
      if (menu) { setMenu(false); return true; }
      if (managingBinding) { setManagingBinding(false); return true; }
      return false;
    };
    return () => { reviewBack.current = undefined; };
  }, [editing, managingBinding, menu, numberEntry, reviewBack, times]);

  function pick(id: string, region?: string) {
    setTimes(false);
    if (activeFrame?.id !== id) {
      wantedSolve.current = undefined;
      setManagingBinding(false);
    }
    setPicks((current) => current[page.id] === id ? current : { ...current, [page.id]: id });
    vision.freezeProblem(id);
    if (region && editing) setDraft((current) => current && current.active !== region ? { ...current, active: region } : current);
  }

  function beginEdit() {
    if (editingPanel) return;
    setInline(false);
    sheet.snap('overview');
    if (editing) return;
    setDraft({ pageId: page.id, start: finalized, problems: finalized, active: activeFrame?.regions[0]?.id });
  }

  function beginDrag(id: string, region: string) {
    dragging.current = true;
    setLastRelease(0);
    pick(id, region);
    if (!editing) {
      setInline(true);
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
    setInline(false);
  }

  const applyEdits = useRef(finishEdit);
  applyEdits.current = finishEdit;
  useEffect(() => {
    if (!inline || !editing || !lastRelease) return;
    const timer = setTimeout(() => { if (!dragging.current) applyEdits.current(); }, 1000);
    return () => clearTimeout(timer);
  }, [inline, editing, lastRelease, page.id]);

  function useWholePage(run = false) {
    if (editing) finishEdit();
    const id = vision.wholePage(page.id);
    pick(id);
    if (run) {
      setSources((current) => ({ ...current, [id]: 'model' }));
      void vision.solve('page', page.id);
    }
  }

  function solvePage() {
    if (editing) finishEdit();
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

  function moveToPage(next: number) {
    if (editing) finishEdit();
    setMenu(false);
    setTimes(false);
    setManagingBinding(false);
    props.onPage(next);
  }
  const addPage = props.onAdd && (() => { if (editing) finishEdit(); props.onAdd?.(); });

  function updateReading(update: Partial<AnswerReading>) {
    if (!activeReading) return;
    if (update.offset !== undefined) workspace.current.offsets[activeReading] = update.offset;
    if (Object.keys(update).some((key) => key !== 'offset')) setReading((current) => ({ ...current, [activeReading]: { ...current[activeReading], ...update } }));
  }

  const inspectText = onPage.length ? undefined : page.inspection === 'loading' ? '正在识别题目，可以先手选。'
    : page.inspection === 'timeout' ? '识别超时，可以手选题框或使用整页。'
      : page.inspection === 'error' ? '无法识别这张照片，可以手选题框。'
        : page.inspection === 'disabled' ? '可以手选题框，或使用整页。' : '未找到题框，可以手选。';

  const numberRail = <ScrollView ref={rail} onLayout={({ nativeEvent }) => { railWidth.current = nativeEvent.layout.width; }}
    horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.questionList}
    keyboardShouldPersistTaps="always">
    {onPage.map((item, i) => <Pressable key={item.id} accessibilityRole="tab" accessibilityLabel={`第 ${i + 1} 题，${item.label}`}
      accessibilityState={{ selected: item.id === activeFrame?.id }} onPress={() => pick(item.id)}
      style={[styles.number, item.id === activeFrame?.id && styles.selectedNumber]}>
      <Text style={[styles.numberText, item.id === activeFrame?.id && styles.selectedNumberText]}>{i + 1}</Text>
    </Pressable>)}
  </ScrollView>;
  const photoHeader = <View pointerEvents="box-none" style={styles.header}>
      <View style={styles.overlayButton}><ReviewButton colors={colors} label="返回" icon={<ChevronLeft size={23} color="#fff" />} onPress={props.onClose} /></View>
      <View style={styles.headerActions}>
        {editingPanel ? <ReviewButton colors={colors} label="完成" kind="primary" onPress={finishEdit} /> : <>
          <View style={styles.overlayButton}><ReviewButton colors={colors} label="调整题框" icon={<Crop size={19} color="#fff" />} onPress={beginEdit} /></View>
          <View style={styles.overlayButton}><ReviewButton colors={colors} label="照片操作" icon={<Ellipsis size={21} color="#fff" />} onPress={() => { setMenu(!menu); setTimes(false); }} /></View>
        </>}
      </View>
    </View>;
  const menuContent = menu && !editingPanel ? <View style={[styles.menu, { backgroundColor: colors.surface, borderColor: colors.border }]}>
    {times && activeProblem && vision.results[activeProblem.id]?.bank?.timing
      ? <QueryTiming timing={vision.results[activeProblem.id].bank!.timing!} colors={colors} onBack={() => setTimes(false)} /> : <>
      <ReviewButton colors={colors} label="重拍本页" onPress={() => { setMenu(false); props.onRetake(); }} />
      <ReviewButton colors={colors} label="移除本页" onPress={() => { setMenu(false); props.onRemove(); }} />
      <ReviewButton colors={colors} label="发送原图" onPress={props.onSendOriginal} />
      <ReviewButton colors={colors} label={bankOwner ? '用整页查题' : '使用整页'} onPress={() => { setMenu(false); useWholePage(); }} />
      {options?.onSolve && finalized.length > 0 ? <ReviewButton colors={colors} label="整页 AI 解答" disabled={vision.busySolving} onPress={() => { setMenu(false); solvePage(); }} /> : null}
      {options?.onSolve ? <ReviewButton colors={colors} label="按题号解答" onPress={() => { setMenu(false); setNumberEntry(''); }} /> : null}
      {bankOwner && activeProblem && vision.results[activeProblem.id]?.bank?.timing ? <ReviewButton colors={colors} label="查题用时" onPress={() => setTimes(true)} /> : null}
    </>}
    </View> : null;
  return <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    {numberEntry !== undefined ? <View style={[styles.numberEntry, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <TextInput autoFocus maxLength={32} value={numberEntry} onChangeText={setNumberEntry} accessibilityLabel="待解答的题号" placeholder="输入题号"
        placeholderTextColor={colors.muted} onSubmitEditing={solveByNumber} returnKeyType="go"
        style={[styles.numberInput, styles.grow, { color: colors.foreground, borderColor: colors.border }]} />
      <ReviewButton colors={colors} label="取消" onPress={() => setNumberEntry(undefined)} />
      <ReviewButton colors={colors} label="AI 解答" kind="primary" disabled={vision.busySolving || !numberEntry.trim()} onPress={solveByNumber} />
    </View> : null}
    <View style={[styles.workspace, wide && styles.columns]} onLayout={(event) => setBodyHeight(event.nativeEvent.layout.height)}>
      <View style={[styles.paper, wide ? styles.paperWide : editingPanel ? styles.paperEditing : styles.paperPhone,
        wide && { borderRightWidth: StyleSheet.hairlineWidth, borderColor: colors.border }]}>
        <CameraQuestionCanvas page={page} colors={colors} problems={onPage} selected={activeFrame?.id}
          visibleHeight={wide || editingPanel ? undefined : Math.max(35, sheet.visible - 32)} selectedRegion={currentRegion?.id}
          editing={editingPanel} holdViewport={editing} onPick={pick} onStart={beginDrag} onChange={changeRegion}
          onRelease={() => { dragging.current = false; setLastRelease(Date.now()); }} />
        {editingPanel || wide ? <SafeAreaView edges={['bottom']} style={[styles.paperTools, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          {editingPanel ? <>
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
            <ReviewPager index={index} count={vision.pages.length} onPage={moveToPage} colors={colors} />
            {wide ? numberRail : null}
          </>}
        </SafeAreaView> : null}
      </View>
      {(!editingPanel || wide) ? <Animated.View style={[wide ? styles.reader : styles.sheet, !wide && { top: onPage.length ? Animated.subtract(sheet.top, 45) : sheet.top }]}>
        {!wide && onPage.length > 0 ? <View style={styles.numberRail}>{numberRail}</View> : null}
        <SafeAreaView edges={['bottom']} style={[styles.reader, !wide && styles.readerRound, { backgroundColor: colors.background }]}>
        {!wide ? <View {...sheet.gesture.panHandlers}>
          <Pressable style={styles.dock} accessibilityRole="button" accessibilityLabel={sheet.position === 'overview' ? '展开答案' : '查看整页'}
            onPress={() => sheet.snap(sheet.position === 'overview' ? 'split' : 'overview')}>
            <View style={[styles.grab, { backgroundColor: colors.border }]} /></Pressable></View> : null}
        {!wide && vision.pages.length > 1 ? <ReviewPager colors={colors} index={index} count={vision.pages.length} onPage={moveToPage} /> : null}
        {bankOwner && activeProblem && !editingPanel ? (
          <View style={[styles.sourceTabs, { backgroundColor: colors.bubble }]}>
            <SourceTab selected={source === 'bank'} label="搜题库" colors={colors} onPress={() => { wantedSolve.current = undefined; setSources((current) => ({ ...current, [activeProblem.id]: 'bank' })); }} />
            <SourceTab selected={source === 'model'} label="AI 答" colors={colors} onPress={() => {
              wantedSolve.current = activeProblem.id;
              setManagingBinding(false);
              if (editing) finishEdit();
              setSources((current) => ({ ...current, [activeProblem.id]: 'model' }));
            }} />
          </View>
        ) : null}
        {editingPanel ? null : showBinding && bankOwner ? <ScrollView contentContainerStyle={styles.bindingPanel}>
          <QuestionBankBinding owner={bankOwner} promptedOwners={vision.promptedBankOwners} openWhenRequired={vision.bankBindingRequired && !managingBinding} onUnbound={vision.requireBankBinding} onBound={() => {
            setManagingBinding(false);
            vision.resumeBankLookup();
          }} />
          {managingBinding && !vision.bankBindingRequired ? <ReviewButton label="返回题库结果" colors={colors} onPress={() => setManagingBinding(false)} /> : null}
        </ScrollView> : activeProblem ? frameChanged ? <View style={styles.empty}><ReadingStatus colors={colors} message="正在调整题框" /></View> :
          <CameraQuestionReading key={activeReading} problem={activeProblem} source={source}
            reading={{ ...reading[activeReading], offset: workspace.current.offsets[activeReading] }} onReading={updateReading}
            onExpand={() => sheet.snap('overview')} onCollapse={() => { if (sheet.position !== 'reading') sheet.snap('reading'); }}
            colors={colors} vision={vision} options={options} onFollowUp={props.onFollowUp} onAdd={addPage}
            onSolve={() => {
              setSources((current) => ({ ...current, [activeProblem.id]: 'model' }));
              void vision.solve('selected', activeProblem.id);
            }}
            onManageBinding={bankOwner && (() => setManagingBinding(true))} /> : <View style={styles.empty}>
          <ReadingStatus colors={colors} loading={page.inspection === 'loading'} message={inspectText ?? '选一个题框查看答案。'} />
          <ReviewButton colors={colors} label="使用整页" kind="outline" onPress={() => useWholePage()} />
          {options?.onSolve ? <ReviewButton colors={colors} label="按题号解答" onPress={() => setNumberEntry('')} /> : null}
          <ReviewButton colors={colors} label="手动框题" onPress={beginEdit} />
          {addPage ? <ReviewButton colors={colors} label="再拍一页" icon={<Camera color={colors.foreground} size={20} />} onPress={addPage} /> : null}
        </View>}
        </SafeAreaView></Animated.View> : null}
      {menu ? <Pressable accessibilityRole="button" accessibilityLabel="收起照片操作" onPress={() => { setMenu(false); setTimes(false); }} style={StyleSheet.absoluteFill} /> : null}
      <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, wide && { right: '49%' }]}>{photoHeader}{menuContent}</View>
    </View>
  </KeyboardAvoidingView>;
}

function QueryTiming({ timing, colors, onBack }: {
  timing: import('../question-bank/client').QuestionBankTiming & { cropMs: number; elapsedMs: number };
  colors: ChatTheme; onBack: () => void;
}) {
  const rows: [string, number | undefined][] = [
    ['裁图', timing.cropMs], ['检查图片', timing.inspectMs], ['创建目录', timing.createTempMs], ['准备上传', timing.prepareUploadMs],
    ['上传裁图', timing.uploadMs], ['确认上传', timing.completeUploadMs], ['查询往返', timing.lookupMs], ['合计', timing.elapsedMs],
  ];
  return <View style={styles.timing}><Pressable accessibilityLabel="返回照片操作" onPress={onBack} style={styles.timingHeader}>
    <ChevronLeft size={16} color={colors.foreground} /><Text style={[styles.sourceLabel, { color: colors.foreground }]}>查题用时</Text>
  </Pressable>{rows.map(([name, ms]) => ms === undefined ? null : <View key={name} style={styles.timingLine}>
    <Text style={{ color: colors.muted }}>{name}</Text><Text style={{ color: colors.foreground, fontVariant: ['tabular-nums'] }}>{(ms / 1000).toFixed(2)} 秒</Text>
  </View>)}{timing.uploadMode === 'rapid' || timing.uploadMode === 'existing' ? <Text style={{ color: colors.muted }}>已复用云盘文件</Text> : null}</View>;
}

function SourceTab({ selected, label, colors, onPress }: { selected: boolean; label: string; colors: ChatTheme; onPress: () => void }) {
  return <Pressable accessibilityRole="tab" accessibilityState={{ selected }} onPress={onPress}
    style={[styles.sourceTab, { backgroundColor: selected ? colors.surface : 'transparent' }]}>
    <Text style={[styles.sourceLabel, { color: selected ? colors.accent : colors.foreground }]}>{label}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  header: { position: 'absolute', top: 8, left: 12, right: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  overlayButton: { backgroundColor: '#22252abc', borderRadius: 24 },
  menu: { position: 'absolute', top: 56, right: 12, zIndex: 4, borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, minWidth: 146, padding: 4, elevation: 4 },
  timing: { minWidth: 166, gap: 5, paddingHorizontal: 9, paddingBottom: 8 },
  timingLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14 },
  timingHeader: { minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 4 },
  workspace: { flex: 1, minHeight: 0, overflow: 'hidden' },
  columns: { flexDirection: 'row' },
  paper: { minHeight: 0 },
  paperPhone: { position: 'absolute', top: 0, bottom: '17%', left: 0, right: 0 },
  paperWide: { flex: 1.04, minWidth: 0 },
  paperEditing: { flex: 1 },
  paperTools: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 9, paddingVertical: 2 },
  editRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingVertical: 3 },
  numberInput: { borderWidth: StyleSheet.hairlineWidth, minWidth: 66, maxWidth: 125, borderRadius: 8, fontSize: 14, paddingHorizontal: 8, paddingVertical: 6, minHeight: 38 },
  numberEntry: { alignItems: 'center', flexDirection: 'row', gap: 7, padding: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  grow: { flex: 1, maxWidth: undefined },
  dock: { height: 29, alignItems: 'center', justifyContent: 'center' },
  grab: { height: 4, width: 35, borderRadius: 3 },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  readerRound: { borderTopLeftRadius: 21, borderTopRightRadius: 21, overflow: 'hidden' },
  reader: { flex: 1, minWidth: 0, minHeight: 0 },
  numberRail: { height: 45 },
  questionList: { gap: 7, alignItems: 'center', paddingHorizontal: 14 },
  number: { minWidth: 34, height: 34, borderRadius: 18, paddingHorizontal: 5, justifyContent: 'center', alignItems: 'center', backgroundColor: '#fff' },
  selectedNumber: { backgroundColor: '#167ce4' },
  numberText: { fontSize: 16, fontWeight: '700', color: '#16181a', includeFontPadding: false },
  selectedNumberText: { color: '#fff' },
  sourceTabs: { flexDirection: 'row', marginHorizontal: 15, marginTop: 4, marginBottom: 4, borderRadius: 10, padding: 3 },
  sourceTab: { flex: 1, minHeight: 33, borderRadius: 8, justifyContent: 'center', alignItems: 'center' },
  sourceLabel: { fontSize: 14, fontWeight: '700' },
  bindingPanel: { paddingHorizontal: 17, paddingTop: 14, paddingBottom: 24, gap: 16 },
  empty: { paddingHorizontal: 17, paddingVertical: 12, alignItems: 'flex-start', gap: 8 },
});
