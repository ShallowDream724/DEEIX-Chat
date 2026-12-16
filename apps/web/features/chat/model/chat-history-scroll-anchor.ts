// The scroller primitive detects prepends from the first direct child. Chat
// content also contains branding nodes, so history anchoring must identify the
// stable message shells explicitly instead of treating that first child as a row.
export function createChatHistoryScrollAnchor(viewport: HTMLElement, content: HTMLElement) {
  let followingBottom = true;
  let scrollTop = viewport.scrollTop;
  let firstMessage: HTMLElement | null = null;
  let anchor: { element: HTMLElement; top: number } | null = null;
  const messages = () => Array.from(content.children).filter((child): child is HTMLElement => (
    child instanceof HTMLElement && Boolean(child.dataset.chatMessageId)
  ));
  let rows = messages();
  const bottomPosition = () => Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  const atEnd = () => bottomPosition() - viewport.scrollTop <= 1;
  const stopFollowing = () => { followingBottom = false; };
  const isFollowingBottom = () => {
    // Native scrolling can change scrollTop before its scroll event is delivered.
    if (Math.abs(viewport.scrollTop - scrollTop) > 0.5 && !atEnd()) stopFollowing();
    return followingBottom;
  };
  const writeScrollTop = (top: number) => {
    if (Math.abs(viewport.scrollTop - top) > 0.5) viewport.scrollTop = top;
  };
  const syncPosition = () => { scrollTop = viewport.scrollTop; };
  const syncAfterNavigation = () => {
    followingBottom = atEnd();
    syncPosition();
  };
  const bottom = () => {
    followingBottom = true;
    writeScrollTop(bottomPosition());
    syncPosition();
  };
  const remember = () => {
    const bounds = viewport.getBoundingClientRect();
    let start = 0;
    let end = rows.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      if (rows[middle].getBoundingClientRect().bottom > bounds.top) end = middle;
      else start = middle + 1;
    }
    const candidate = rows[start];
    const visible = candidate && candidate.getBoundingClientRect().top < bounds.bottom ? candidate : rows[0];
    firstMessage = rows[0] ?? null;
    anchor = visible ? { element: visible, top: visible.getBoundingClientRect().top - bounds.top + viewport.scrollTop } : null;
  };
  const onScroll = () => {
    const moved = Math.abs(viewport.scrollTop - scrollTop) > 0.5;
    if (moved) followingBottom = atEnd();
    syncPosition();
    remember();
    return moved;
  };
  const adjustBy = (delta: number) => {
    const previous = viewport.scrollTop;
    writeScrollTop(previous + delta);
    scrollTop += viewport.scrollTop - previous;
  };
  const restoreAfterChildrenChange = () => {
    rows = messages();
    const prepended = firstMessage !== null && rows.indexOf(firstMessage) > 0;
    if (isFollowingBottom()) {
      bottom();
    } else if (prepended && anchor && rows.includes(anchor.element)) {
      // Compare document coordinates so a native scroll preceding this callback
      // keeps its displacement when older messages are inserted.
      const top = anchor.element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
      adjustBy(top - anchor.top);
    }
    remember();
    return prepended;
  };
  return { remember, onScroll, syncPosition, syncAfterNavigation, restoreAfterChildrenChange, isFollowingBottom, stopFollowing, bottom, adjustBy };
}
