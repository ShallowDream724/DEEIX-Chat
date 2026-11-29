const MAX_FORMULA_LENGTH = 2048;
const MAX_GROUP_DEPTH = 8;
const DIGITS = "零一二三四五六七八九";
const SUBSCRIPTS = "₀₁₂₃₄₅₆₇₈₉";
const SUPERSCRIPTS = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻";
const ELEMENTS = new Set((
  "H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr " +
  "Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu " +
  "Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og"
).split(" "));

const ARROWS: Record<string, string> = {
  to: "→", rightarrow: "→", longrightarrow: "→", xrightarrow: "→",
  leftarrow: "←", longleftarrow: "←", xleftarrow: "←", gets: "←",
  leftrightarrow: "↔", longleftrightarrow: "↔", xleftrightarrow: "↔",
  rightleftharpoons: "⇌", xrightleftharpoons: "⇌", leftrightharpoons: "⇋", xleftrightharpoons: "⇋",
  Rightarrow: "⇒", Longrightarrow: "⇒", Leftarrow: "⇐", Longleftarrow: "⇐",
  Leftrightarrow: "⇔", Longleftrightarrow: "⇔", implies: "⟹", iff: "⟺",
  mapsto: "↦", longmapsto: "↦", xmapsto: "↦",
};
const ARROW_SPEECH: Record<string, string> = {
  "→": "向右箭头", "←": "向左箭头", "↔": "双向箭头", "⇌": "双向鱼叉箭头", "⇋": "双向鱼叉箭头",
  "⇒": "向右双线箭头", "⇐": "向左双线箭头", "⇔": "双向双线箭头", "⟹": "推出", "⟺": "当且仅当", "↦": "映射到",
};
const CHEMISTRY_ARROW_SPEECH: Record<string, string> = { "→": "生成", "←": "由右侧生成", "↔": "可逆反应", "⇌": "可逆反应", "⇋": "可逆反应" };
const ARROW_VARIANTS: Record<string, string> = { "<=>": "⇌", "<->": "↔", "-->": "→", "->": "→", "<-": "←", "=>": "⇒", "⟶": "→", "⟵": "←", "⟼": "↦" };
const BOND_VARIANTS: Record<string, string> = { "1": "-", "2": "=", "3": "≡", "#": "≡" };
const GROUP_ENDS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const TEXT_WRAPPERS = new Set([
  "text", "textnormal", "textrm", "textbf", "textit", "textsf", "texttt",
  "mathrm", "mathbf", "mathit", "mathsf", "mathtt", "mathnormal",
]);
const COMMANDS: Record<string, string> = {
  times: "×", cdot: "·", div: "÷", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠",
  approx: "≈", sim: "~", pm: "±", mp: "∓", infty: "∞", circ: "°", degree: "°", colon: ":",
  uparrow: "↑", downarrow: "↓", bond: "≡", Delta: "Δ", alpha: "α", beta: "β", gamma: "γ",
  delta: "δ", theta: "θ", lambda: "λ", mu: "μ", pi: "π", sigma: "σ", phi: "φ", omega: "ω",
};

type Arrow = { symbol: string; conditions: string[]; chemistry: boolean };
type Formula = { terms: string[]; arrows: Arrow[]; chemistryTerms: boolean[] };

function groupAt(source: string, start: number) {
  const closing = source[start] === "{" ? "}" : source[start] === "[" ? "]" : undefined;
  if (!closing) return undefined;
  let depth = 1;
  for (let index = start + 1; index < source.length; index++) {
    if (source[index] === "\\") { index++; continue; }
    if (source[index] === source[start]) depth++;
    if (source[index] === closing && --depth === 0) return { body: source.slice(start + 1, index), end: index + 1 };
  }
  return undefined;
}

function skipSpace(source: string, start: number) {
  while (/\s/u.test(source[start] ?? "")) start++;
  return start;
}

function normalizeFormula(source: string, depth = 0, mhchem = false): Formula | undefined {
  if (depth > MAX_GROUP_DEPTH || source.length > MAX_FORMULA_LENGTH) return undefined;
  const terms = [""];
  const arrows: Arrow[] = [];
  const chemistryTerms = [mhchem];
  const append = (term: string) => { terms[terms.length - 1] += term; };
  const appendArrow = (symbol: string, conditions: string[] = [], chemistry = mhchem) => {
    arrows.push({ symbol, conditions, chemistry });
    terms.push("");
    chemistryTerms.push(mhchem);
  };
  const expandGroup = (body: string) => {
    const nested = normalizeFormula(body, depth + 1);
    if (!nested || nested.arrows.length) return undefined;
    return nested.terms[0];
  };
  for (let index = 0; index < source.length;) {
    const character = source[index];
    if (character === "\\") {
      const command = /^\\([A-Za-z]+|[^\s])/u.exec(source.slice(index));
      if (!command) return undefined;
      const name = command[1];
      index += command[0].length;
      const symbol = Object.hasOwn(ARROWS, name) ? ARROWS[name] : undefined;
      if (["overset", "underset", "stackrel"].includes(name)) {
        const label = groupAt(source, skipSpace(source, index));
        const target = label && groupAt(source, skipSpace(source, label.end));
        const arrow = target && normalizeFormula(target.body, depth + 1, mhchem);
        if (label && target && arrow?.arrows.length === 1 && arrow.terms.every((term) => !term)) {
          const value = expandGroup(label.body);
          if (value === undefined) return undefined;
          const { symbol: arrowSymbol, conditions, chemistry } = arrow.arrows[0];
          const [top, bottom] = conditions;
          appendArrow(arrowSymbol, name === "underset" ? [top ?? "", value] : [value, bottom ?? ""], chemistry);
          index = target.end;
        } else append("¤");
      } else if (symbol && name.startsWith("x")) {
        const below = source[skipSpace(source, index)] === "[" ? groupAt(source, skipSpace(source, index)) : undefined;
        const above = groupAt(source, skipSpace(source, below?.end ?? index));
        if (!above || source[skipSpace(source, below?.end ?? index)] !== "{") return undefined;
        const top = expandGroup(above.body);
        const bottom = below ? expandGroup(below.body) : "";
        if (top === undefined || bottom === undefined) return undefined;
        appendArrow(symbol, [top.trim(), bottom.trim()]);
        index = above.end;
      } else if (symbol) {
        appendArrow(symbol);
      } else if (TEXT_WRAPPERS.has(name) || ["ce", "ch", "frac", "dfrac", "tfrac", "sqrt"].includes(name)) {
        const group = groupAt(source, skipSpace(source, index));
        if (!group || source[skipSpace(source, index)] !== "{") return undefined;
        index = group.end;
        if (name === "ce" || name === "ch") {
          const nested = normalizeFormula(group.body, depth + 1, true);
          if (!nested) return undefined;
          append(nested.terms[0]);
          chemistryTerms[terms.length - 1] = true;
          nested.arrows.forEach((arrow, arrowIndex) => {
            appendArrow(arrow.symbol, arrow.conditions, arrow.chemistry);
            append(nested.terms[arrowIndex + 1]);
            chemistryTerms[terms.length - 1] = true;
          });
          continue;
        }
        const value = expandGroup(group.body);
        if (value === undefined) return undefined;
        if (["frac", "dfrac", "tfrac"].includes(name)) {
          const denominator = groupAt(source, skipSpace(source, index));
          if (!denominator || source[skipSpace(source, index)] !== "{") return undefined;
          const divisor = expandGroup(denominator.body);
          if (divisor === undefined) return undefined;
          const fractionPart = (part: string) => /^(?:\p{L}|\d+(?:\.\d+)?)$/u.test(part) ? part : `(${part})`;
          append(`${fractionPart(value)}÷${fractionPart(divisor)}`);
          index = denominator.end;
        } else {
          append(name === "sqrt" ? `√(${value})` : value);
        }
      } else if (Object.hasOwn(COMMANDS, name)) {
        if (name === "bond") {
          const bond = groupAt(source, skipSpace(source, index));
          if (!bond || !/^(?:-|=|#|1|2|3)$/u.test(bond.body)) return undefined;
          append(BOND_VARIANTS[bond.body] ?? bond.body);
          index = bond.end;
        } else append(COMMANDS[name]);
      } else if (["left", "right", "displaystyle", "textstyle", "scriptstyle"].includes(name)) {
        index = skipSpace(source, index);
      } else if ([",", ";", ":", "!", "quad", "qquad"].includes(name)) {
        append(" ");
      } else if (["_", "{", "}", "%", "#"].includes(name)) {
        append(name);
      } else if (["begin", "end", "\\", "&"].includes(name)) {
        return undefined;
      } else {
        append("¤");
      }
      continue;
    }

    const arrow = /^(?:<=>|<->|-->|->|<-|=>|→|⟶|←|⟵|↔|⇌|⇋|⇒|⇐|⇔|↦|⟼)/u.exec(source.slice(index))?.[0];
    if (arrow) {
      index += arrow.length;
      const conditions: string[] = [];
      // mhchem places conditions immediately after the ASCII arrow.
      if (mhchem && /^[<-]/u.test(arrow)) {
        for (let count = 0; count < 2 && source[index] === "["; count++) {
          const group = groupAt(source, index);
          if (!group) return undefined;
          const condition = expandGroup(group.body);
          if (condition === undefined) return undefined;
          conditions.push(condition);
          index = group.end;
        }
      }
      appendArrow(ARROW_VARIANTS[arrow] ?? arrow, conditions);
      continue;
    }

    const subscript = /^[₀-₉]+/u.exec(source.slice(index))?.[0];
    const superscript = /^[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/u.exec(source.slice(index))?.[0];
    if (subscript || superscript) {
      const digits = subscript ?? superscript ?? "";
      const alphabet = subscript ? SUBSCRIPTS : SUPERSCRIPTS;
      const value = Array.from(digits, (digit) => "0123456789+-"[alphabet.indexOf(digit)]).join("");
      append(`${subscript ? "_" : "^"}{${value}}`);
      index += digits.length;
      continue;
    }
    append(character === "−" ? "-" : character);
    index++;
  }
  return { terms: terms.map((term) => term.trim()), arrows, chemistryTerms };
}

function speechNumber(value: string) {
  const spellDigits = (digits: string) => Array.from(digits, (digit) => DIGITS[Number(digit)] ?? digit).join("");
  const [integer, fraction] = value.split(".");
  if (!/^(?:0|[1-9]\d{0,3})$/u.test(integer)) return value.replace(/\./u, "点").replace(/\d/gu, spellDigits);
  let spoken = "";
  for (let index = 0; index < integer.length; index++) {
    const digit = Number(integer[index]);
    const place = integer.length - index - 1;
    if (digit) {
      const previousZero = index > 0 && integer[index - 1] === "0";
      spoken += `${previousZero ? "零" : ""}${digit === 1 && place === 1 && index === 0 ? "" : DIGITS[digit]}${["", "十", "百", "千"][place]}`;
    }
  }
  return `${spoken || "零"}${fraction === undefined ? "" : `点${spellDigits(fraction)}`}`;
}

function spellSymbol(symbol: string) {
  return Array.from(symbol).join(" ");
}

function chemistryTerm(source: string, chemistry: boolean, allowBareCharge: boolean) {
  if (source === "e-" || source === "e^-" || source === "e^{-}") return { text: "电子", evidence: true };
  const speech: string[] = [];
  let evidence = false;
  let units = 0;
  let index = 0;
  const coefficient = /^(?:\d+(?:\.\d+)?|[nm])(?=\s*[A-Z([{])/u.exec(source)?.[0];
  if (coefficient) {
    speech.push(speechNumber(coefficient));
    index += coefficient.length;
    evidence = true;
  }
  const groups: string[] = [];
  let expectsUnit = true;
  let trailingBond = false;
  let suffixStarted = false;
  while (index < source.length) {
    index = skipSpace(source, index);
    if (index >= source.length) break;
    const remaining = source.slice(index);
    const symbol = /^[A-Z][a-z]?/u.exec(remaining)?.[0];
    const state = /^\((aq|s|l|g)\)/u.exec(remaining);
    const charge = /^\^(?:\{(\d{0,2}[+-])\}|(\d{0,2}[+-]))/u.exec(remaining);
    const last = source[index];
    if (!expectsUnit && !groups.length && (state || charge || (allowBareCharge && /^[+-](?!\S)/u.test(remaining)) || /^[↑↓](?![A-Za-z])/u.test(remaining) || /^[v^]$/u.test(remaining))) {
      if (state) {
        const states: Record<string, string> = { aq: "水溶液", s: "固态", l: "液态", g: "气态" };
        speech.push(chemistry ? states[state[1]] : `左括号 ${spellSymbol(state[1])} 右括号`);
        index += state[0].length;
      } else if (last === "↑" || last === "↓" || last === "v" || (last === "^" && !charge)) {
        const down = last === "↓" || last === "v";
        speech.push(chemistry ? (down ? "沉淀" : "气体逸出") : (down ? "向下" : "向上"));
        index++;
      } else {
        const value = charge ? charge[1] ?? charge[2] : last;
        const amount = value.slice(0, -1);
        const positive = value.endsWith("+");
        speech.push(chemistry ? `带${speechNumber(amount || "1")}个单位${positive ? "正" : "负"}电荷` : `上标 ${amount ? `${speechNumber(amount)} ` : ""}${positive ? "加号" : "减号"}`);
        index += charge?.[0].length ?? 1;
      }
      evidence = true;
      suffixStarted = true;
      continue;
    }
    if (suffixStarted) return undefined;
    if (symbol && ELEMENTS.has(symbol)) {
      speech.push(spellSymbol(symbol));
      index += symbol.length;
      units++;
      trailingBond = false;
      expectsUnit = false;
    } else if (/^[([{]$/u.test(last)) {
      if (groups.length >= MAX_GROUP_DEPTH) return undefined;
      groups.push(GROUP_ENDS[last]);
      speech.push(last === "[" ? "左方括号" : "左括号");
      index++;
      expectsUnit = true;
    } else if ((!expectsUnit || trailingBond) && last === groups.at(-1)) {
      groups.pop();
      speech.push(last === "]" ? "右方括号" : "右括号");
      index++;
      expectsUnit = false;
    } else if ((!expectsUnit || (units === 0 && last === "-") || (last === "-" && /(?:^|[([])\s*$/u.test(source.slice(0, index)))) && /^[-=≡#·]$/u.test(last)) {
      const bonds: Record<string, string> = { "-": "单键", "=": "双键", "≡": "三键", "#": "三键", "·": "点" };
      const operators: Record<string, string> = { "-": "横线", "=": "等号", "≡": "三横线", "#": "井号", "·": "点" };
      speech.push(chemistry ? bonds[last] : operators[last]);
      index++;
      evidence = true;
      expectsUnit = true;
      trailingBond = last === "-";
      if (!groups.length && trailingBond && /^_?(?:\{n\}|n)$/u.test(source.slice(index).trim())) expectsUnit = false;
      if (last === "·") {
        const count = /^\d+(?=\s*[A-Z([])/u.exec(source.slice(index).trimStart())?.[0];
        if (count) { index = skipSpace(source, index) + count.length; speech.push(speechNumber(count)); }
      }
      if (expectsUnit) continue;
    } else {
      return undefined;
    }
    if (!expectsUnit) {
      const count = /^(?:_(?:\{(\d{1,6}|[nm])\}|(\d{1,6}|[nm]))|(\d{1,6}))/u.exec(source.slice(index));
      if (count) {
        const value = count[1] ?? count[2] ?? count[3];
        speech.push(/^\d/u.test(value) ? speechNumber(value) : `下标 ${value}`);
        evidence = true;
        index += count[0].length;
      }
    }
  }
  return units > 0 && !groups.length && !expectsUnit ? { text: speech.join(" "), evidence: evidence || units > 1 } : undefined;
}

function chemistrySide(source: string, chemistry: boolean) {
  // A plus immediately after a superscript caret belongs to the ion. In
  // Fe+ + Cl-, the second plus is the separator and the first is the charge.
  const terms: string[] = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (/[([{]/u.test(character)) depth++;
    if (/[)\]}]/u.test(character)) depth--;
    if (character !== "+" || depth !== 0 || /\^\d*$/u.test(source.slice(start, index))) continue;
    const next = skipSpace(source, index + 1);
    if (next >= source.length || source[next] === "+") continue;
    terms.push(source.slice(start, index).trim());
    start = index + 1;
  }
  terms.push(source.slice(start).trim());
  const spoken = terms.map((term) => chemistryTerm(term, chemistry, chemistry || terms.length > 1));
  if (spoken.some((term) => !term)) return undefined;
  return { text: spoken.map((term) => term?.text).join(" 加 "), evidence: spoken.some((term) => term?.evidence) };
}

const MATH_OPERATORS: Record<string, string> = {
  "+": "加", "-": "减", "×": "乘", "*": "乘", "·": "乘", "÷": "除以", "/": "除以", "=": "等于",
  "<": "小于", ">": "大于", "≤": "小于等于", "≥": "大于等于", "≠": "不等于", "≈": "约等于",
  "~": "波浪号", "±": "加减", "∓": "减加", ":": "冒号", ",": "逗号",
};
const SYMBOL_SPEECH: Record<string, string> = {
  Δ: "德尔塔", α: "阿尔法", β: "贝塔", γ: "伽马", δ: "德尔塔", θ: "西塔", λ: "兰姆达", μ: "缪",
  π: "派", σ: "西格玛", φ: "斐", ω: "欧米伽", "∞": "无穷", "¤": "未识别的符号",
};

function fullTextWrapper(source: string) {
  const command = /^\\([A-Za-z]+)\s*(?=\{)/u.exec(source);
  if (!command || !TEXT_WRAPPERS.has(command[1])) return undefined;
  const group = groupAt(source, command[0].length);
  return group?.end === source.length ? { body: group.body, name: command[1] } : undefined;
}

function plainFormulaText(input: string, wrapper: ReturnType<typeof fullTextWrapper>) {
  const styled = Boolean(wrapper);
  while (wrapper) {
    input = wrapper.body.trim();
    wrapper = fullTextWrapper(input);
  }
  if (!/^[\p{L}\p{M}\p{N}\p{Zs}\t.,!?;:'’()，。！？；：、（）-]+$/u.test(input)) return undefined;
  if (Array.from(input).some((symbol) => Object.hasOwn(SYMBOL_SPEECH, symbol))) return undefined;
  // Leave short, unmarked variable sequences and simple subtraction to math.
  const word = styled ? /(?:\p{L}\p{M}*){2,}/u : /(?:\p{L}\p{M}*){3,}/u;
  return word.test(input) || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(input) ? input : undefined;
}

function mathExpression(source: string) {
  if (/[A-Za-z]{3,}/u.test(source)) return undefined;
  const input = source.replace(/\s/gu, "");
  let index = 0;
  function sequence(depth: number, closing = ""): string | undefined {
    let spoken = atom(depth);
    if (!spoken) return undefined;
    while (index < input.length && input[index] !== closing) {
      const character = input[index];
      const operator = Object.hasOwn(MATH_OPERATORS, character) ? MATH_OPERATORS[input[index++]] : "乘";
      const next = atom(depth);
      if (!next) return undefined;
      spoken += ` ${operator} ${next}`;
    }
    return spoken;
  }
  function atom(depth: number, script = false): string | undefined {
    if (depth > MAX_GROUP_DEPTH) return undefined;
    const character = input[index];
    if (character === "+" || character === "-" || character === "√") {
      index++;
      const value = atom(depth + 1, script);
      return value ? `${character === "+" ? "正" : character === "-" ? "负" : "平方根"} ${value}` : undefined;
    }
    let value: string;
    const closing = character === "(" ? ")" : character === "{" ? "}" : character === "[" ? "]" : undefined;
    const number = /^\d+(?:\.\d+)?/u.exec(input.slice(index))?.[0];
    if (closing) {
      index++;
      const group = sequence(depth + 1, closing);
      if (!group || input[index++] !== closing) return undefined;
      value = script && !group.includes(" ") ? group : `左括号 ${group} 右括号`;
    } else if (number) {
      value = speechNumber(number);
      index += number.length;
    } else if (character && (/[A-Za-z]/u.test(character) || Object.hasOwn(SYMBOL_SPEECH, character))) {
      value = SYMBOL_SPEECH[character] ?? character;
      index++;
    } else return undefined;
    if (script) return value;
    while (input[index] === "^" || input[index] === "_") {
      const marker = input[index++];
      const operand = atom(depth + 1, true);
      if (!operand) return undefined;
      if (marker === "_") value += ` 下标 ${operand}`;
      else if (operand === "二" || operand === "三") value += operand === "二" ? " 的平方" : " 的立方";
      else value += ` 的 ${operand} 次方`;
    }
    if (input[index] === "%") { index++; value = `百分之 ${value}`; }
    return value;
  }
  const result = sequence(0);
  return result && index === input.length ? result : undefined;
}

/** Render visible arrow labels and arguments without inferring their purpose. */
function linearFormula(source: string) {
  const speech: string[] = [];
  for (let index = 0; index < source.length;) {
    index = skipSpace(source, index);
    if (index >= source.length) break;
    const rest = source.slice(index);
    const degrees = /^(\d+(?:\.\d+)?)(?:\s*[~～]\s*(\d+(?:\.\d+)?))?\s*(?:\^\s*\{?°\}?\s*C|°\s*C|℃)/u.exec(rest);
    if (degrees) {
      speech.push(`${speechNumber(degrees[1])}${degrees[2] ? `到${speechNumber(degrees[2])}` : ""}摄氏度`);
      index += degrees[0].length;
      continue;
    }
    const word = /^(?:[\p{Script=Han}，、。；：！？]+|[A-Za-z](?:[A-Za-z\d]|_\{\d+\}|_\d)*|\d+(?:\.\d+)?)/u.exec(rest)?.[0];
    if (word) {
      const chemical = /^[A-Z]/u.test(word) ? chemistrySide(word, false) : undefined;
      speech.push(chemical?.text ?? (/^\d/u.test(word) ? speechNumber(word) : word));
      index += word.length;
      continue;
    }
    const script = /^[_^](?:\{([^{}]+)\}|([A-Za-z0-9+-]))/u.exec(rest);
    if (script) {
      const label = linearFormula(script[1] ?? script[2]);
      if (!label) return undefined;
      speech.push(`${rest[0] === "_" ? "下标" : "上标"} ${label}`);
      index += script[0].length;
      continue;
    }
    const punctuation: Record<string, string> = {
      "(": "左括号", ")": "右括号", "[": "左方括号", "]": "右方括号", "{": "左括号", "}": "右括号",
      "↑": "向上", "↓": "向下", "#": "井号", "%": "百分号", "·": "点", "≡": "三横线", "°": "度",
      ".": "。", "!": "！", "?": "？", ";": "；",
    };
    const symbol = rest[0];
    const spoken = Object.hasOwn(punctuation, symbol) ? punctuation[symbol] : SYMBOL_SPEECH[symbol] ?? MATH_OPERATORS[symbol];
    if (!spoken) return undefined;
    speech.push(spoken);
    index++;
  }
  return speech.join(" ");
}

function readFormula(input: string, depth = 0): string | undefined {
  if (!input || input.length > MAX_FORMULA_LENGTH || depth > MAX_GROUP_DEPTH) return undefined;
  const limit = /^\\lim\s*_\s*(?=\{)/u.exec(input);
  if (limit) {
    const subscript = groupAt(input, limit[0].length);
    const direction = subscript && normalizeFormula(subscript.body);
    if (direction?.arrows.length === 1 && direction.arrows[0].symbol === "→") {
      const [from, to] = direction.terms.map(mathExpression);
      const body = input.slice(subscript?.end).trim();
      const expression = body && readFormula(body, depth + 1);
      if (from && to && (!body || expression)) return `${from} 趋于 ${to} 时${expression ? `，${expression} 的极限` : "的极限"}`;
    }
  }
  const formula = normalizeFormula(input);
  if (!formula) return undefined;
  const textWrapper = fullTextWrapper(input);
  const textStyle = textWrapper && ["text", "textrm", "mathrm"].includes(textWrapper.name);
  const plainText = !formula.arrows.length ? plainFormulaText(input, textWrapper) : undefined;
  const terms = formula.terms.map((term, index) => {
    if (!term && formula.arrows.length === 1 && formula.terms.every((side) => !side)) return "";
    const chemical = chemistrySide(term, formula.chemistryTerms[index]);
    if (chemical && (chemical.evidence || formula.chemistryTerms[index] || textStyle)) return chemical.text;
    if (plainText) return plainText;
    if (term.includes("¤")) return term === "¤" ? undefined : linearFormula(term);
    if (/(?:°\s*C|℃|^[↑↓]$)/u.test(term)) return linearFormula(term);
    if (formula.arrows.length && /^[A-Z][a-z]+$/u.test(term)) return term;
    if (textStyle && /^[\p{L}][\p{L}\s]+$/u.test(term)) return linearFormula(term);
    return mathExpression(term) ?? (formula.arrows.length ? linearFormula(term) : undefined);
  });
  if (terms.some((term) => term === undefined)) return undefined;
  const speech = [terms[0]];
  for (let index = 0; index < formula.arrows.length; index++) {
    const { symbol, conditions, chemistry } = formula.arrows[index];
    const [top, bottom] = conditions.map((condition) => condition ? linearFormula(condition) ?? "未识别的标注" : "");
    const label = chemistry ? CHEMISTRY_ARROW_SPEECH[symbol] ?? ARROW_SPEECH[symbol] : ARROW_SPEECH[symbol];
    speech.push(`${terms[index] ? "，" : ""}${label}${top ? `，上方 ${top}` : ""}${bottom ? `，下方 ${bottom}` : ""}${terms[index + 1] ? `，${terms[index + 1]}` : ""}`);
  }
  return speech.join("");
}

export function normalizeSpeechFormula(source: string): string | undefined {
  const input = source.trim();
  const aligned = /^\\begin\{(aligned|align\*?|gathered|gather\*?|equation\*?)\}([\s\S]*)\\end\{\1\}$/u.exec(input);
  if (!aligned && /^\\begin\b/u.test(input)) return undefined;
  if (!aligned && !input.includes("\\\\")) return readFormula(input);
  const rows = (aligned?.[2] ?? input).split(/\\\\(?:\[[^\]\r\n]{0,32}\])?/u).map((row) => row.trim()).filter(Boolean);
  if (rows.length <= 1) return readFormula(rows[0]?.replace(/&/gu, "") ?? "");
  const spoken = rows.map((row) => readFormula(row.replace(/&/gu, "")));
  if (!spoken.some(Boolean)) return undefined;
  return spoken.filter((row, index) => row || index === 0 || spoken[index - 1]).map((row) => row ?? "这里有一行公式").join("。 ");
}

export function normalizeSpeechFormulaProse(text: string) {
  return text.split("\n").map((line) => {
    const arrow = /(?:<=>|<->|-->|->|<-|→|←|↔|⇌|⇋|⇒|⇐|⇔|↦)/u.test(line);
    if (arrow && line.length <= MAX_FORMULA_LENGTH) {
      const expression = readFormula(line.trim());
      if (expression) return expression;
    }
    return line.replace(/(?<![\p{Script=Latin}\d])(?:[A-Z][a-z]?)*(?:[A-Z][a-z]?)[₀-₉]+(?:[A-Z][a-z]?[₀-₉]*)*(?:[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+)?(?![\p{Script=Latin}\d])/gu,
      (formula) => normalizeSpeechFormula(formula) ?? formula);
  }).join("\n");
}
