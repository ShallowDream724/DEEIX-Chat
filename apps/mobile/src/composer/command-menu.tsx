import { BookOpen, Check, Cpu, FileText, Sparkles, WandSparkles, Wrench, X } from "lucide-react-native";
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { commandLabels, commandTabs, type CommandTab, type ComposerCommand } from "./composer-commands";
import type { ComposerTrigger } from "./draft-selection";
import { ModelMark } from "./model-controls";
import type { ComposerPalette as Palette } from "./composer-theme";

const icons = { model: Cpu, file: FileText, knowledge: BookOpen, tool: Wrench, skill: Sparkles, prompt: WandSparkles };

export function CommandMenu({ origin, palette, kind, temporary, knowledgeEnabled, results, tab, selected, onTab, onSelect, onClose, onMore }: {
  origin: string;
  palette: Palette;
  kind: ComposerTrigger["kind"];
  temporary: boolean;
  knowledgeEnabled: boolean;
  results: { items: ComposerCommand[]; loading: boolean; more: boolean; failed: boolean };
  tab: CommandTab;
  selected: ReadonlySet<string>;
  onTab: (tab: CommandTab) => void;
  onSelect: (command: ComposerCommand) => void;
  onClose: () => void;
  onMore: () => void;
}) {
  return (
    <View style={[styles.menu, { backgroundColor: palette.surface, borderColor: palette.line }]}>
      <View style={styles.header}>
        <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}>
          {commandTabs(kind, temporary, knowledgeEnabled).map((candidate) => (
            <Pressable key={candidate} accessibilityRole="tab" accessibilityState={{ selected: tab === candidate }} onPress={() => onTab(candidate)}
              style={[styles.tab, tab === candidate && { backgroundColor: palette.chip }]}>
              <Text style={[styles.tag, { color: tab === candidate ? palette.ink : palette.quiet }]}>{commandLabels[candidate]}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭快捷命令" onPress={onClose} style={styles.close}><X size={17} color={palette.quiet} strokeWidth={1.7} /></Pressable>
      </View>
      <FlatList keyboardShouldPersistTaps="always" nestedScrollEnabled style={styles.results} showsVerticalScrollIndicator={false}
        data={results.items} extraData={selected} keyExtractor={(command) => command.key} initialNumToRender={8}
        renderItem={({ item: command }) => {
          const Icon = icons[command.kind];
          const checked = selected.has(command.key);
          return (
            <Pressable accessibilityRole="button" accessibilityState={{ selected: checked }}
              accessibilityLabel={`${commandLabels[command.kind]}：${command.label}`} onPress={() => onSelect(command)}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: palette.chip }]}>
              {command.kind === "model"
                ? <ModelMark icon={command.item.icon || command.item.providerIcon || command.item.vendorIcon} origin={origin} color={palette.quiet} />
                : <Icon size={16} strokeWidth={1.7} color={palette.quiet} />}
              <View style={styles.rowCopy}>
                <Text numberOfLines={1} style={[styles.label, { color: palette.ink }]}>{command.label}</Text>
                {command.description ? <Text numberOfLines={1} style={[styles.muted, { color: palette.quiet }]}>{command.description}</Text> : null}
              </View>
              {checked ? <Check size={16} color={palette.active} /> : <Text style={[styles.muted, { color: palette.quiet }]}>{commandLabels[command.kind]}</Text>}
            </Pressable>
          );
        }}
        ListFooterComponent={<>
          {results.loading ? <ActivityIndicator style={styles.status} color={palette.quiet} /> : null}
          {!results.loading && results.more ? (
            <Pressable accessibilityRole="button" onPress={onMore} style={styles.status}><Text style={[styles.label, { color: palette.active }]}>加载更多</Text></Pressable>
          ) : null}
          {!results.loading && results.failed ? <Text accessibilityRole="alert" style={[styles.status, styles.muted, { color: palette.danger }]}>部分快捷命令加载失败，可关闭后重试。</Text> : null}
          {!results.loading && !results.failed && !results.items.length && !results.more ? <Text style={[styles.status, styles.muted, { color: palette.quiet }]}>未找到匹配项</Text> : null}
        </>} />
    </View>
  );
}

const styles = StyleSheet.create({
  menu: { paddingHorizontal: 6, paddingBottom: 4, borderRadius: 13, borderWidth: 1, marginBottom: 5, maxWidth: 510 },
  header: { flexDirection: "row", alignItems: "center" },
  tabs: { minHeight: 40, gap: 3, alignItems: "center" },
  tab: { minHeight: 28, paddingHorizontal: 8, justifyContent: "center", borderRadius: 6 },
  close: { width: 34, height: 36, alignItems: "center", justifyContent: "center" },
  tag: { fontSize: 12, fontWeight: "600", includeFontPadding: false },
  results: { maxHeight: 210 },
  row: { minHeight: 37, borderRadius: 7, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 7, paddingVertical: 4 },
  rowCopy: { flex: 1, minWidth: 0, gap: 4 },
  label: { fontSize: 13, fontWeight: "500", includeFontPadding: false },
  muted: { fontSize: 11, includeFontPadding: false },
  status: { minHeight: 32, justifyContent: "center", textAlignVertical: "center", paddingHorizontal: 8, paddingVertical: 7 },
});
