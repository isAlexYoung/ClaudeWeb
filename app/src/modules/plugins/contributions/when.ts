/**
 * Evaluates the `when` clauses of plugin contributions. The grammar is deliberately
 * small and never runs plugin code: variables, `!`, `&&`, `||`, parentheses and
 * `name == word` / `name != word` comparisons. A clause that does not parse is false.
 */

export type WhenContext = {
  isMobile: boolean;
  hasProject: boolean;
  hasSession: boolean;
  isRunning: boolean;
  themeMode: 'warm' | 'light' | 'dark';
  locale: string;
};

type Token = { type: 'op' | 'word'; value: string };

function tokenize(source: string): Token[] | null {
  const tokens: Token[] = [];
  const pattern = /\s*(&&|\|\||==|!=|!|\(|\)|[A-Za-z][A-Za-z0-9_-]*)\s*/y;
  let index = 0;
  while (index < source.length) {
    pattern.lastIndex = index;
    const match = pattern.exec(source);
    if (!match) return source.slice(index).trim() ? null : tokens;
    const value = match[1]!;
    tokens.push({ type: /^[A-Za-z]/.test(value) ? 'word' : 'op', value });
    index = pattern.lastIndex;
  }
  return tokens;
}

export function evaluateWhen(clause: string | null | undefined, context: WhenContext): boolean {
  if (!clause || !clause.trim()) return true;
  const parsed = tokenize(clause);
  if (!parsed || parsed.length === 0) return false;
  const tokens: Token[] = parsed;
  const vars = context as unknown as Record<string, unknown>;
  let position = 0;
  let failed = false;

  const peek = (): Token | undefined => tokens[position];
  const isOp = (token: Token | undefined, value: string) => token?.type === 'op' && token.value === value;

  function orExpression(): boolean {
    let value = andExpression();
    while (isOp(peek(), '||')) {
      position += 1;
      const right = andExpression();
      value = value || right;
    }
    return value;
  }

  function andExpression(): boolean {
    let value = unary();
    while (isOp(peek(), '&&')) {
      position += 1;
      const right = unary();
      value = value && right;
    }
    return value;
  }

  function unary(): boolean {
    if (isOp(peek(), '!')) {
      position += 1;
      return !unary();
    }
    return primary();
  }

  function primary(): boolean {
    const token = tokens[position++];
    if (!token) {
      failed = true;
      return false;
    }
    if (isOp(token, '(')) {
      const value = orExpression();
      if (!isOp(tokens[position++], ')')) failed = true;
      return value;
    }
    if (token.type !== 'word' || !Object.prototype.hasOwnProperty.call(vars, token.value)) {
      failed = true;
      return false;
    }
    const value = vars[token.value];
    const next = peek();
    if (isOp(next, '==') || isOp(next, '!=')) {
      position += 1;
      const operand = tokens[position++];
      if (!operand || operand.type !== 'word') {
        failed = true;
        return false;
      }
      const equal = String(value) === operand.value;
      return next!.value === '==' ? equal : !equal;
    }
    return Boolean(value);
  }

  const result = orExpression();
  return !failed && position === tokens.length ? result : false;
}
