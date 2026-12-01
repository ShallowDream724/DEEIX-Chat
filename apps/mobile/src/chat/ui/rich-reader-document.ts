import type { ChatTheme } from './theme';

export type ReaderAssets = { script: string; styles: string; diagrams: string };
const diagramFence = /^\s*(?:`{3,}|~{3,})\s*mermaid\b/im;
const escapeScript = (source: string) => source.replace(/<\/script/gi, '<\\/script');

export function readerDocument(content: string, dark: boolean, colors: ChatTheme, { script, styles, diagrams }: ReaderAssets) {
  const variables = { '--background': colors.background, '--foreground': colors.foreground, '--muted': colors.bubble, '--muted-foreground': colors.muted, '--border': colors.border, '--primary': colors.accent, '--destructive': colors.danger, '--radius': '8px', '--font-mono': 'monospace' };
  const serialized = JSON.stringify({ content, dark, variables }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; connect-src 'none'; frame-src about:; img-src data: blob:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
  <style>${styles}:root{color-scheme:${dark ? 'dark' : 'light'};${Object.entries(variables).map(([name, value]) => `${name}:${value}`).join(';')}}
  *,*::before,*::after{box-sizing:border-box}html,body{margin:0}body{background:var(--background);color:var(--foreground);font:16px/1.65 system-ui,sans-serif;overflow-wrap:anywhere}main{max-width:860px;padding:12px 18px 30px;margin:auto}p{margin:0 0 12px}
  h1,h2,h3,h4,h5,h6{line-height:1.3}code{font-family:monospace}pre{border-radius:9px;padding:11px;background:var(--muted);overflow:auto;overflow-wrap:normal;line-height:1.5}a{color:var(--primary)}img,svg{max-width:100%;height:auto}
  blockquote{margin:0 0 12px;padding-left:12px;border-left:2px solid var(--border)}table{max-width:100%;display:block;border-collapse:collapse;overflow:auto}td,th{border:1px solid var(--border);padding:5px 8px}
  .katex-display{overflow:auto;overflow-wrap:normal;padding:4px 0}summary{cursor:pointer;color:var(--primary);min-height:40px;line-height:40px}.artifact{width:100%;height:min(70vh,520px);border:1px solid var(--border);border-radius:8px}.katex{font-size:1.12em}</style></head><body><main></main>
  <script>window.deeixReaderContent=${serialized};</script>${diagramFence.test(content) ? `<script>${escapeScript(diagrams)}</script>` : ''}<script>${escapeScript(script)}</script></body></html>`;
}
