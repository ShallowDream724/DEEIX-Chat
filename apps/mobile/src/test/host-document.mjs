// Minimal host document for React DOM tests: React supplies reconciliation and effect ordering,
// the host nodes only record what the tests inspect.
export class HostNode extends EventTarget {
  constructor(ownerDocument, nodeType, name) {
    super();
    Object.assign(this, { ownerDocument, nodeType, nodeName: name.toUpperCase(), tagName: name.toUpperCase(),
      childNodes: [], namespaceURI: 'http://www.w3.org/1999/xhtml' });
  }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get textContent() { return this.nodeValue ?? this.childNodes.map((child) => child.textContent).join(''); }
  set textContent(value) {
    this.childNodes.forEach((child) => this.removeChild(child));
    if (value) this.appendChild(this.ownerDocument.createTextNode(value));
  }
  insertBefore(child, before) {
    child.parentNode?.removeChild(child);
    const index = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(index, 0, child);
    child.parentNode = this;
    return child;
  }
  appendChild(child) { return this.insertBefore(child, null); }
  removeChild(child) {
    this.childNodes = this.childNodes.filter((entry) => entry !== child);
    child.parentNode = null;
    return child;
  }
}

export function makeDocument() {
  const document = new HostNode(null, 9, '#document');
  document.createElement = (name) => new HostNode(document, 1, name);
  document.createTextNode = (value) => Object.assign(new HostNode(document, 3, '#text'), { nodeValue: value });
  document.createComment = (value) => Object.assign(new HostNode(document, 8, '#comment'), { nodeValue: value });
  document.body = document.appendChild(document.createElement('deeix-root'));
  document.activeElement = document.body;
  document.defaultView = { document, HTMLElement: HostNode, HTMLIFrameElement: class {} };
  return document;
}
