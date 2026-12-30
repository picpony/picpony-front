/** Logical TXT rows retain start-line slots for receipts and manual retries. */
export function parseWikiText(input: string) {
  const lines: string[] = [];
  const samples: { en: string; original_dub: string; mandarin_dub: string; description: string }[] = [];
  let start = 0,
    physical = 0,
    quoted = false,
    closed = false,
    invalid = false;
  let fields = [''];
  let raw = '';
  function finish() {
    lines[start] = raw;
    if (raw.trim() && samples.length < 3)
      samples.push({
        en: invalid || quoted || fields.length === 1 || fields[0]!.includes('\n') ? '' : fields[0]!.trim(),
        original_dub: fields[1]?.trim() ?? '',
        mandarin_dub: fields[2]?.trim() ?? '',
        description: fields[3]?.trim() ?? '',
      });
    raw = '';
    fields = [''];
    quoted = false;
    closed = false;
    invalid = false;
  }
  for (const line of input.split(/\r\n?|\n/)) {
    lines.push('');
    if (!quoted) start = physical;
    else {
      raw += '\n';
      fields[fields.length - 1] += '\n';
    }
    raw += line;
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!;
      const col = fields.length - 1;
      if (quoted) {
        if (c === '"') {
          if (line[i + 1] === '"') {
            fields[col] += '"';
            i++;
          } else {
            quoted = false;
            closed = true;
          }
        } else fields[col] += c;
      } else if (c === ',' && col < 3) {
        fields.push('');
        closed = false;
      } else if (closed) {
        if (c.trim()) invalid = true;
      } else if (c === '"' && !fields[col]) quoted = true;
      else fields[col] += c;
    }
    if (!quoted) finish();
    physical++;
  }
  if (quoted) return { lines, samples, error: '第 ' + (start + 1) + ' 行的双引号未闭合，请补齐后再导入' };
  return { lines, samples, error: '' };
}

export function formatWikiText(row: { en: string; original_dub: string; mandarin_dub: string; description: string }) {
  return [row.en, row.original_dub, row.mandarin_dub, row.description]
    .map((s) => (/[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s))
    .join(',');
}
