import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { LiteElement } from 'mathjax-full/js/adaptors/lite/Element.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js';
import 'mathjax-full/js/input/tex/color/ColorConfiguration.js';
import 'mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js';
import { mathjax } from 'mathjax-full/js/mathjax.js';
import { SVG } from 'mathjax-full/js/output/svg.js';

type NativeFormula = { kind: 'svg'; xml: string; width: number; height: number; depth: number };
type Formula = NativeFormula | { kind: 'reader' };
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
  const output = new SVG({ fontCache: 'none' });
  return {
    adaptor,
    convert(source: string, display: boolean) {
      // Each formula has its own macro definitions so history order and cache misses agree.
      const input = new TeX({ packages: ['base', 'ams', 'color', 'newcommand'], maxBuffer: 8192, maxMacros: 512 });
      const document = mathjax.document('', { InputJax: input, OutputJax: output });
      return document.convert(source, { display, em: 16, ex: 8, containerWidth: 840 });
    },
  };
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
    const { adaptor, convert } = engine ??= createEngine();
    const node = convert(source, display);
    const root = adaptor.firstChild(node);
    if (root instanceof LiteElement) {
      const svgWidth = adaptor.getAttribute(root, 'width') ?? '';
      const svgHeight = adaptor.getAttribute(root, 'height') ?? '';
      const width = Number.parseFloat(svgWidth);
      const height = Number.parseFloat(svgHeight);
      const hasViewBox = Boolean(adaptor.getAttribute(root, 'viewBox'));
      // Full-width output such as AMS tags needs a browser's percentage-sized SVG viewport.
      const readerLayout = svgWidth.endsWith('%') && !hasViewBox;
      const nativeLayout = svgWidth.endsWith('ex') && svgHeight.endsWith('ex') && hasViewBox
        && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
      if (readerLayout || nativeLayout) {
        const xml = adaptor.outerHTML(root).replace(/^(<svg\b[^>]*?)\sstyle="[^"]*"/, '$1');
        if (!xml.includes('data-mjx-error') && !xml.includes('data-mml-node="merror"')) {
          const verticalAlign = /vertical-align:\s*(-?[\d.]+)ex/.exec(adaptor.getAttribute(root, 'style') ?? '');
          const depth = Math.max(0, -Number(verticalAlign?.[1] ?? 0));
          formula = readerLayout ? { kind: 'reader' } : { kind: 'svg', xml, width, height, depth };
        }
      }
    }
  } catch { /* Display the source if the model emitted unsupported TeX. */ }
  cache.set(key, formula);
  if (formula?.kind === 'svg') cachedLength += formula.xml.length;
  while (cache.size > 120 || cachedLength > 1_500_000) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    const evicted = cache.get(oldest);
    if (evicted?.kind === 'svg') cachedLength -= evicted.xml.length;
    cache.delete(oldest);
  }
  return formula;
}
