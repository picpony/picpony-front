/**
 * Port of Philomena's query lexer (`PhilomenaQuery.Parse.Lexer`), covering groups, operators,
 * boosts, escapes, and quoted terms so search & uploader-term scoping tests verify that user input
 * can never break out of `(<scoped>), -explicit`.
 */

export const OPERATOR = /^\s+(?:AND|OR|&&|\|\|)\s+/;

export const STOP = (s, i) =>
  s[i] === ',' || OPERATOR.test(s.slice(i)) || /^\s*\)/.test(s.slice(i)) || /^\s*\^[-+]?\d/.test(s.slice(i));

/** `dirty_text` from `i`: the end offset of the term's text, or `-1` when it matches nothing. */
export function dirtyText(s, i) {
  let k = i;
  for (;;) {
    if (k >= s.length || STOP(s, k)) break;
    const ch = s[k];
    if (ch === '\\') {
      k += k + 1 < s.length ? 2 : 1;
      continue;
    }
    if (ch === '(') {
      const inner = dirtyText(s, k + 1);
      if (inner !== -1 && s[inner] === ')') {
        k = inner + 1;
        continue;
      }
      break;
    }
    if (ch === ')') break;
    k += 1;
  }
  return k > i ? k : -1;
}

/** Lexes `s` into tokens with offsets; returns `null` where Philomena's lexer would reject it. */
export function lex(s) {
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    if (s[i] === ',') {
      tokens.push({ type: 'and', at: i });
      i += 1;
      continue;
    }
    if (s[i] === '!' || s[i] === '-') {
      tokens.push({ type: 'not', at: i });
      i += 1;
      continue;
    }
    const operator = OPERATOR.exec(rest);
    if (operator) {
      tokens.push({ type: /OR|\|\|/.test(operator[0]) ? 'or' : 'and', at: i });
      i += operator[0].length;
      continue;
    }
    const not = /^NOT\s+/.exec(rest);
    if (not) {
      tokens.push({ type: 'not', at: i });
      i += not[0].length;
      continue;
    }
    if (s[i] === '(') {
      tokens.push({ type: 'lparen', at: i });
      i += 1;
      continue;
    }
    if (s[i] === ')') {
      tokens.push({ type: 'rparen', at: i });
      i += 1;
      continue;
    }
    const boost = /^\^[-+]?\d+(?:\.\d+)?/.exec(rest);
    if (boost) {
      i += boost[0].length;
      continue;
    }
    if (/\s/.test(s[i])) {
      i += 1;
      continue;
    }
    if (s[i] === '"') {
      let j = i + 1;
      let closed = -1;
      while (j < s.length) {
        if (s[j] === '\\') {
          j += j + 1 < s.length ? 2 : 1;
          continue;
        }
        if (s[j] === '"') {
          closed = j;
          break;
        }
        j += 1;
      }
      if (closed !== -1) {
        tokens.push({ type: 'term', at: i });
        i = closed + 1;
        continue;
      }
    }
    const end = dirtyText(s, i);
    if (end === -1) return null;
    tokens.push({ type: 'term', at: i });
    i = end;
  }
  return tokens;
}

/** Returns whether `(<scoped>), -explicit` closes the opening group at our exact `)`. */
export function groupHolds(scoped) {
  const tokens = lex(`(${scoped}), -explicit`);
  if (!tokens) return true; /* A query Philomena cannot lex is a 400, not a way around the filters. */
  let depth = 0;
  for (const token of tokens) {
    if (token.type === 'lparen') depth += 1;
    if (token.type === 'rparen') {
      depth -= 1;
      if (depth === 0) return token.at === scoped.length + 1;
    }
  }
  return true;
}
