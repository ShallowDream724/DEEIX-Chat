import type { PromptPresetDataResponse, PromptPresetResponse, SkillDataResponse, SkillResponse, SkillSummaryResponse, WritePromptPresetRequest, WriteSkillRequest } from "@deeix/api-contract";
import { Box, Plus, ScrollText, Trash2 } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import { IconButton } from "../../chat/ui/controls";
import type { MobileSession } from "../../session/types";
import { SettingDialog, SettingInput, SettingSwitch, SettingsLocale } from "../../settings/controls";
import { useMobileTheme } from "../../theme/mobile-theme";
import { ResourcePageAction, ResourcePageHeader, ResourceSearch, ResourceTabs } from "./resource-page";
import { CollectionState, ResourceEmpty, ResourceText, resourceQuery, resourceRequest, useCollection, useResourceAction, type Page } from "./resource-ui";

type Kind = "skills" | "prompt-presets";
type Entry = PromptPresetResponse | SkillResponse | SkillSummaryResponse;
type LibraryPage = Page<Entry> & { kind: Kind };
type Form = { id?: number; name: string; description: string; content: string; enabled: boolean; readonly?: boolean; sortOrder: number };
const empty: Form = { name: "", description: "", content: "", enabled: true, sortOrder: 0 };
const pageSize = 50;
const entryKey = (item: Entry) => item.scope + "-" + item.id;
const nameOf = (item: Entry) => item.trigger || item.title;
const contentOf = (item: Entry) => "content" in item ? item.content : "markdown" in item ? item.markdown : "";
const entryRank = (item: Entry) => !item.enabled ? 2 : item.scope === "builtin" ? 1 : 0;

function filteredEntries(kind: Kind, owned: Entry[], visible: Entry[], edits: ReadonlyMap<number, Entry | null>, query: string) {
  const ownEntries = new Map(owned.map((item) => [item.id, item]));
  for (const [id, edited] of edits) {
    if (edited) ownEntries.set(id, edited);
    else ownEntries.delete(id);
  }
  const records = [...ownEntries.values(), ...visible.filter((item) => item.scope === "builtin")];
  const term = query.trim().toLowerCase();
  const result = term ? records.filter((item) => {
    const labels = [item.title, item.trigger, item.description];
    if (kind === "skills") return labels.join(" ").toLowerCase().includes(term);
    return [...labels, contentOf(item)].some((value) => String(value ?? "").toLowerCase().includes(term));
  }) : records;
  return result.sort((left, right) => entryRank(left) - entryRank(right) ||
    (kind === "skills" ? left.sortOrder - right.sortOrder || right.id - left.id : 0));
}

async function writeEntry(session: MobileSession, kind: Kind, id: number | undefined, signal: AbortSignal,
  payload: WritePromptPresetRequest | WriteSkillRequest | { enabled: boolean }): Promise<Entry> {
  const path = "/" + kind + "/mine" + (id ? "/" + id : "");
  const method = id ? "PATCH" : "POST";
  if (kind === "skills") return (await resourceRequest<SkillDataResponse>(session, path, signal, method, payload)).skill;
  return (await resourceRequest<PromptPresetDataResponse>(session, path, signal, method, payload)).promptPreset;
}

function LibraryCard({ item, kind, wide, busy, english, onOpen, onDelete, onToggle }: {
  item: Entry; kind: Kind; wide: boolean; busy: boolean; english: boolean;
  onOpen: () => void; onDelete: () => void; onToggle: (enabled: boolean) => void;
}) {
  const { colors } = useMobileTheme();
  const Icon = kind === "skills" ? Box : ScrollText;
  const name = nameOf(item);
  const builtin = item.scope === "builtin";
  const label = english ? "Enable " + name : "启用 " + name;
  return <View style={[styles.card, { width: wide ? "49%" : "100%", backgroundColor: colors.bubble + "65" }]}>
    <Pressable accessibilityRole="button" disabled={busy} onPress={onOpen}
      style={({ pressed }) => [styles.cardMain, { opacity: pressed ? .6 : 1 }]}>
      <Icon size={19} strokeWidth={1.75} color={colors.subtle} accessible={false} />
      <View style={styles.cardCopy}>
        <View style={styles.cardName}>
          <Text numberOfLines={1} style={[styles.cardTitle, { color: item.enabled ? colors.foreground : colors.subtle }]}>{name}</Text>
          {builtin && <Text numberOfLines={1} style={[styles.badge, { color: colors.subtle, backgroundColor: colors.bubble }]}>
            {english ? "Built-in" : "内置"}
          </Text>}
        </View>
        {!!(item.description || contentOf(item)) && <Text numberOfLines={1} style={[styles.cardSummary, { color: colors.subtle }]}>
          {item.description || contentOf(item)}
        </Text>}
      </View>
    </Pressable>
    {item.scope === "user" && <View style={styles.cardTools}>
      <IconButton label={english ? "Delete " + name : "删除 " + name} icon={Trash2} colors={colors} size={36} iconSize={15}
        disabled={busy} onPress={onDelete} />
      <Pressable accessibilityRole="switch" accessibilityState={{ checked: item.enabled, disabled: busy }} accessibilityLabel={label}
        disabled={busy} onPress={() => onToggle(!item.enabled)}
        style={({ pressed }) => [styles.switch, { opacity: pressed ? .75 : 1 }]}>
        <View style={[styles.track, { backgroundColor: item.enabled ? colors.foreground : colors.border }]}>
          <View style={[styles.thumb, { backgroundColor: colors.background, alignSelf: item.enabled ? "flex-end" : "flex-start" }]} />
        </View>
      </Pressable>
    </View>}
  </View>;
}

export function NativeLibrary({ session }: { session: MobileSession }) {
  const { width } = useWindowDimensions();
  const { colors } = useMobileTheme();
  const english = session.user.locale === "en-US";
  const t = (zh: string, en: string) => english ? en : zh;
  const wide = width >= 768;
  const [kind, setKind] = useState<Kind>("skills");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [form, setForm] = useState<Form>();
  const [edits, setEdits] = useState<Record<Kind, Map<number, Entry | null>>>(() => ({
    skills: new Map(), "prompt-presets": new Map(),
  }));
  const action = useResourceAction();
  const title = t("指令库", "Library");
  const skills = kind === "skills";
  const noun = skills ? t("技能", "skill") : t("提示词", "prompt");
  const fieldName = skills ? "SKILL.md" : t("内容", "Content");
  const queryLabel = skills ? t("搜索技能", "Search skills") : t("搜索提示词", "Search prompts");
  const base = "/" + kind;
  const ownPath = base + "/mine";
  const loadOwn = useCallback((page: number, signal: AbortSignal) => resourceRequest<Page<Entry>>(
    session, ownPath + resourceQuery({ page, page_size: pageSize, q: search }), signal,
  ).then((data) => ({ ...data, kind })), [session, kind, ownPath, search]);
  const loadVisible = useCallback((page: number, signal: AbortSignal) => resourceRequest<Page<Entry>>(
    session, base + resourceQuery({ page, page_size: pageSize, q: search }), signal,
  ).then((data) => ({ ...data, kind })), [session, kind, base, search]);
  const own = useCollection<Entry, LibraryPage>(loadOwn);
  const visible = useCollection<Entry, LibraryPage>(loadVisible);
  const rows = useMemo(() => filteredEntries(kind, own.data?.kind === kind ? own.rows : [],
    visible.data?.kind === kind ? visible.rows : [], edits[kind], query),
  [kind, own.data?.kind, own.rows, visible.data?.kind, visible.rows, edits, query]);
  const trigger = form?.name.trim().replace(/^\/+/, "").trim() ?? "";
  const loading = own.busy || visible.busy;
  const hasMore = own.hasMore || visible.hasMore;
  const loadError = own.error || visible.error;
  useEffect(() => {
    const timeout = setTimeout(() => setSearch(query.trim()), 250);
    return () => clearTimeout(timeout);
  }, [query]);

  function updateEntry(id: number, data: Entry | null | undefined) {
    setEdits((previous) => {
      const next = new Map(previous[kind]);
      if (data === undefined) next.delete(id);
      else next.set(id, data);
      return { ...previous, [kind]: next };
    });
  }

  async function open(item: Entry) {
    if (action.busy) return;
    const show = (entry: Entry) => setForm({ id: entry.id, name: nameOf(entry), description: entry.description,
      content: contentOf(entry), enabled: entry.enabled, readonly: entry.scope !== "user", sortOrder: entry.sortOrder });
    action.clearError();
    if (skills && !("markdown" in item)) {
      await action.run(async (signal) => {
        const { skill } = await resourceRequest<SkillDataResponse>(session, `${base}/${item.id}`, signal);
        if (!signal.aborted) show(skill);
      });
    } else show(item);
  }

  async function save() {
    if (!form || form.readonly || !trigger || !form.content.trim()) return;
    const common = { title: trigger, trigger, description: form.description.trim(), enabled: form.enabled, sortOrder: form.sortOrder };
    const payload = skills ? { ...common, markdown: form.content.trim() } : { ...common, content: form.content.trim() };
    await action.run(async (signal) => {
      const item = await writeEntry(session, kind, form.id, signal, payload);
      if (signal.aborted) return;
      updateEntry(item.id, item);
      setForm(undefined);
    });
  }

  function toggle(item: Entry, enabled: boolean) {
    if (item.scope !== "user") return;
    void action.run(async (signal) => {
      const previous = edits[kind].get(item.id);
      updateEntry(item.id, { ...item, enabled });
      try {
        const updated = await writeEntry(session, kind, item.id, signal, { enabled });
        if (!signal.aborted) updateEntry(item.id, updated);
      } catch (reason) {
        if (!signal.aborted) updateEntry(item.id, previous);
        throw reason;
      }
    });
  }

  function deleteEntry(id: number, name: string) {
    Alert.alert(t(`删除${noun}`, `Delete ${noun}`), t(`删除“${name}”？`, `Delete “${name}”?`), [
      { text: t("取消", "Cancel"), style: "cancel" },
      { text: t("删除", "Delete"), style: "destructive", onPress: () => void action.run(async (signal) => {
        await resourceRequest(session, `${ownPath}/${id}`, signal, "DELETE");
        if (signal.aborted) return;
        updateEntry(id, null);
        if (form?.id === id) setForm(undefined);
      }) },
    ]);
  }

  function loadMore() {
    if (!own.error) own.more();
    if (!visible.error) visible.more();
  }

  const close = () => { if (!action.busy) setForm(undefined); };
  const noResults = !!query.trim();
  const emptyTitle = noResults ? t(`没有匹配的${noun}`, `No matching ${noun}s`) : t(`暂无自定义${noun}`, `No custom ${noun}s yet`);
  const emptyDetail = noResults ? t("换个关键词试试。", "Try a different keyword.") :
    skills ? t("创建后，在对话输入 / 即可按需装载为上下文。", "Type / in a conversation to load your skill.")
      : t("创建后，在对话输入 / 即可插入。", "Type / in a conversation to insert your prompt.");
  const dialogTitle = form?.readonly ? form.name : form?.id ? t(`编辑自定义${noun}`, `Edit custom ${noun}`) : t(`新增${noun}`, `Add ${noun}`);
  const dialogDescription = skills
    ? form?.readonly
      ? t("平台维护的技能，可查看并在对话中装载。", "A built-in skill available to load as conversation context.")
      : t("每个技能由一份 SKILL.md 定义，装载后作为本轮对话上下文。", "A skill uses a SKILL.md file as context for the current turn.")
    : form?.readonly
      ? t("平台维护的提示词，可在对话中快速插入。", "A built-in prompt available to insert into a conversation.")
      : t("自定义提示词可在对话中快速插入。", "Save a prompt to insert it into a conversation.");

  return <SettingsLocale.Provider value={english}>
    <View style={[styles.page, wide && styles.widePage]}>
      <View style={styles.header}>
        <ResourcePageHeader title={title} actions={<ResourcePageAction icon={Plus} label={t("新增", "Add")} primary
          disabled={action.busy} onPress={() => { action.clearError(); setForm(empty); }} />} />
        <ResourceTabs label={title} value={kind} disabled={action.busy} onChange={(value) => { action.clearError(); setKind(value); }}
          items={[{ value: "skills", label: t("技能", "Skills") }, { value: "prompt-presets", label: t("提示词", "Prompts") }]} />
        <ResourceSearch label={queryLabel} value={query} onChange={setQuery} onSubmit={() => setSearch(query.trim())} />
      </View>
      {!form && !!action.error && <ResourceText error>{action.error}</ResourceText>}
      <FlatList key={kind + (wide ? "-wide" : "-compact")} data={rows} keyExtractor={entryKey} numColumns={wide ? 2 : 1}
        keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={styles.list}
        contentContainerStyle={styles.cards} columnWrapperStyle={wide ? styles.column : undefined}
        renderItem={({ item }) => <LibraryCard item={item} kind={kind} english={english} wide={wide} busy={action.busy}
          onOpen={() => void open(item)} onDelete={() => deleteEntry(item.id, nameOf(item))} onToggle={(enabled) => toggle(item, enabled)} />}
        onEndReached={hasMore && !loading && !loadError ? loadMore : undefined} onEndReachedThreshold={.35}
        ListEmptyComponent={!loading && !loadError && !hasMore ? <ResourceEmpty title={emptyTitle} description={emptyDetail} /> : undefined}
        ListFooterComponent={loading || loadError || hasMore ? <CollectionState busy={loading} error={loadError} empty={false}
          emptyLabel={emptyTitle} retry={() => { if (own.error) own.retry(); if (visible.error) visible.retry(); }}
          hasMore={hasMore} loadMore={loadMore} /> : undefined} />
    </View>
    {form && <SettingDialog title={dialogTitle} onClose={close}>
      <ResourceText muted>{dialogDescription}</ResourceText>
      {form.readonly ? <SettingInput label={t("名称", "Name")} value={form.name} editable={false} /> : <View style={styles.nameField}>
        <Text style={[styles.nameLabel, { color: colors.foreground }]}>{t("名称", "Name")}</Text>
        <View style={[styles.nameInput, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Text style={{ color: colors.subtle }}>/</Text>
          <TextInput accessibilityLabel={t("名称", "Name")} value={form.name} onChangeText={(name) => setForm({ ...form, name: name.replace(/^\/+/, "") })}
            editable={!action.busy} maxLength={64} autoCapitalize="none" autoCorrect={false}
            style={[styles.nameText, { color: colors.foreground }]} />
        </View>
      </View>}
      <SettingInput label={t("说明", "Description")} value={form.description} editable={!form.readonly && !action.busy} maxLength={256}
        onChangeText={(description) => setForm({ ...form, description })} />
      {form.readonly ? <View style={[styles.readOnly, { borderColor: colors.border }]}>
        <ResourceText muted>{fieldName}</ResourceText>
        <ResourceText>{form.content}</ResourceText>
      </View> : <>
        <SettingInput label={fieldName} value={form.content} maxLength={10000} multiline style={styles.editor} editable={!action.busy}
          onChangeText={(content) => setForm({ ...form, content })} />
        <SettingSwitch label={t("启用", "Enabled")} value={form.enabled} disabled={action.busy}
          onChange={(enabled) => setForm({ ...form, enabled })} />
      </>}
      {!!action.error && <ResourceText error>{action.error}</ResourceText>}
      <View style={styles.dialogActions}>
        <ResourcePageAction label={form.readonly ? t("关闭", "Close") : t("取消", "Cancel")} disabled={action.busy} onPress={close} />
        {!form.readonly && <ResourcePageAction label={action.busy ? t("保存中", "Saving") : t("保存", "Save")} primary
          disabled={action.busy || !trigger || !form.content.trim()} onPress={() => void save()} />}
      </View>
    </SettingDialog>}
  </SettingsLocale.Provider>;
}

const styles = StyleSheet.create({
  page: { flex: 1, minHeight: 0, alignSelf: "center", width: "100%", maxWidth: 912, paddingTop: 22, paddingHorizontal: 14, gap: 16 },
  widePage: { paddingTop: 30, paddingHorizontal: 24, gap: 20 },
  header: { gap: 16 },
  list: { flex: 1, minHeight: 0 },
  cards: { gap: 12, flexGrow: 1, paddingBottom: 24 },
  column: { justifyContent: "space-between" },
  card: { minHeight: 64, flexDirection: "row", alignItems: "center", borderRadius: 8 },
  cardMain: { flex: 1, minWidth: 0, minHeight: 64, flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 13, paddingVertical: 9 },
  cardCopy: { flex: 1, minWidth: 0, gap: 2 },
  cardName: { flexDirection: "row", alignItems: "center", gap: 5 },
  cardTitle: { fontSize: 14, fontWeight: "500", flexShrink: 1 },
  cardSummary: { fontSize: 12, lineHeight: 17, paddingRight: 4 },
  badge: { fontSize: 10, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 2 },
  cardTools: { flexDirection: "row", alignItems: "center", marginRight: 3 },
  switch: { minWidth: 40, minHeight: 42, alignItems: "center", justifyContent: "center" },
  track: { width: 28, height: 16, borderRadius: 8, padding: 2 },
  thumb: { width: 12, height: 12, borderRadius: 6 },
  nameField: { gap: 5 },
  nameLabel: { fontSize: 14, fontWeight: "500" },
  nameInput: { minHeight: 42, flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12 },
  nameText: { flex: 1, minWidth: 0, fontSize: 14, paddingVertical: 8 },
  editor: { minHeight: 200 },
  readOnly: { borderWidth: 1, borderRadius: 7, padding: 9, gap: 6 },
  dialogActions: { flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: 8 },
});
