type TitledConversation = { title: string };

export function reconcileConversationTitle<T extends TitledConversation>(
  incoming: T,
  titleAtRequest: TitledConversation | undefined,
  latestSavedTitle: TitledConversation | undefined,
): T {
  if (!latestSavedTitle || latestSavedTitle === titleAtRequest || latestSavedTitle.title === incoming.title) return incoming;
  return { ...incoming, title: latestSavedTitle.title };
}

export function reconcileConversationTitles<T extends TitledConversation & { publicID: string }>(
  incoming: T[],
  titlesAtRequest: ReadonlyMap<string, TitledConversation>,
  latestSavedTitles: ReadonlyMap<string, TitledConversation>,
): T[] {
  return incoming.map((item) => reconcileConversationTitle(item, titlesAtRequest.get(item.publicID), latestSavedTitles.get(item.publicID)));
}
