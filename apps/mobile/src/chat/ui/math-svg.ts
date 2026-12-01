import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { LiteElement } from 'mathjax-full/js/adaptors/lite/Element.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js';
import 'mathjax-full/js/input/tex/color/ColorConfiguration.js';
import 'mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js';
import { mathjax } from 'mathjax-full/js/mathjax.js';
import { SVG } from 'mathjax-full/js/output/svg.js';

type Formula = { xml: string; width: number; height: number };
let engine: ReturnType<typeof createEngine> | undefined;
const cache = new Map<string, Formula | null>();
let cachedLength = 0;

export function clearFormulaCache() {
  cache.clear();
  cachedLength = 0;
}

function createEngine() {
  const adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);
  const input = new TeX({ packages: ['base', 'ams', 'color', 'newcommand'], maxBuffer: 8192, maxMacros: 512 });
  const output = new SVG({ fontCache: 'none' });
  const document = mathjax.document('', { InputJax: input, OutputJax: output });
  return { adaptor, document };
}

export function formulaSVG(tex: string, display: boolean): Formula | null {
  const source = tex.trim();
  if (!source || source.length > 8192) return null;
  const key = `${display ? 'b' : 'i'}${source}`;
  const cached = cache.get(key);
  if (cached !== undefined) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  let formula: Formula | null = null;
  try {
    const { adaptor, document } = engine ??= createEngine();
    const node = document.convert(source, { display, em: 16, ex: 8, containerWidth: 840 });
    const root = adaptor.firstChild(node);
    if (root instanceof LiteElement) {
      const width = Number.parseFloat(adaptor.getAttribute(root, 'width') ?? '');
      const height = Number.parseFloat(adaptor.getAttribute(root, 'height') ?? '');
      const xml = adaptor.outerHTML(root).replace(/^(<svg\b[^>]*?)\sstyle="[^"]*"/, '$1');
      if (width > 0 && height > 0 && !xml.includes('data-mjx-error') && !xml.includes('data-mml-node="merror"')) formula = { xml, width, height };
    }
  } catch { /* Display the source if the model emitted unsupported TeX. */ }
  cache.set(key, formula);
  cachedLength += formula?.xml.length ?? 0;
  while (cache.size > 120 || cachedLength > 1_500_000) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    cachedLength -= cache.get(oldest)?.xml.length ?? 0;
    cache.delete(oldest);
  }
  return formula;
}
