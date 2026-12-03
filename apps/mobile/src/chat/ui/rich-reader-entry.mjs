import DOMPurify from 'dompurify';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { Marked } from 'marked';
import { UI_WIDGET_MAX_BYTES, widgetTitle } from '@deeix/core';
import { SANDBOX_IFRAME_PERMISSIONS, sandboxDocumentHead } from '../../../../web/shared/lib/sandbox-document.ts';
import { mathFenceLanguage, messageMathExtensions, messageMathTables } from './message-math-tokens.ts';

const state = window.deeixReaderContent;
const main = document.querySelector('main');
const blocks = [];
const display = (kind, source, title, inline = false) => {
  blocks.push({ kind, source, title, inline });
  const tag = inline ? 'span' : 'div';
  return `<${tag} data-reader-block="${blocks.length - 1}"></${tag}>`;
};

const markdown = new Marked({ gfm: true, renderer: {
  code({ text, lang }) {
    const language = lang?.trim().split(/\s+/, 1)[0]?.toLowerCase();
    if (language === 'mermaid') return display('diagram', text, 'Mermaid');
    if (mathFenceLanguage.test(language || '')) return display('math', text, '数学公式');
    if (language === 'html-visual' || language === 'html') return display('html', text, 'HTML');
    if (language === 'deeix-widget' && new TextEncoder().encode(text).length <= UI_WIDGET_MAX_BYTES) return display('html', text, widgetTitle(text) || 'HTML');
    return false;
  },
  html({ raw, block }) {
    if (block && /<(?:!doctype\b|html\b|script\b|style\b|svg\b|[a-z][\w-]*\b[^>]*\bon\w+\s*=)/i.test(raw)) return display('html', raw, 'HTML');
    return raw;
  },
}, extensions: messageMathExtensions((text, inline) => display('math', text, '数学公式', inline)) }, messageMathTables);

main.innerHTML = DOMPurify.sanitize(markdown.parse(state.content), {
  FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'base', 'meta', 'link'],
  FORBID_ATTR: ['style', 'srcset', 'ping', 'target'],
  ALLOW_DATA_ATTR: false,
  ADD_ATTR: ['data-reader-block'],
});

if (window.deeixReaderMermaid) window.deeixReaderMermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: state.dark ? 'dark' : 'neutral' });
for (const node of main.querySelectorAll('[data-reader-block]')) {
  const id = Number(node.getAttribute('data-reader-block'));
  const block = blocks[id];
  if (!block) continue;
  if (block.kind === 'math') {
    katex.render(block.source, node, { displayMode: !block.inline, trust: false, throwOnError: false });
  } else if (block.kind === 'html') {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const frame = document.createElement('iframe');
    const source = document.createElement('pre');
    const code = document.createElement('code');
    summary.textContent = 'HTML 预览';
    frame.title = 'HTML 预览';
    frame.className = 'artifact';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('allow', SANDBOX_IFRAME_PERMISSIONS);
    frame.referrerPolicy = 'no-referrer';
    details.append(summary, frame);
    details.addEventListener('toggle', () => {
      if (!details.open || frame.hasAttribute('srcdoc')) return;
      const head = sandboxDocumentHead(block.title, { colorScheme: state.dark ? 'dark' : 'light', variables: Object.entries(state.variables) });
      frame.srcdoc = head + block.source;
    });
    code.textContent = block.source;
    source.append(code);
    node.replaceChildren(details, source);
  } else {
    const fallback = () => {
      const pre = document.createElement('pre');
      pre.textContent = block.source;
      node.replaceChildren(pre);
    };
    if (!window.deeixReaderMermaid) fallback();
    else window.deeixReaderMermaid.render(`deeix-diagram-${id}`, block.source).then(({ svg }) => { node.innerHTML = svg; }, fallback);
  }
}
