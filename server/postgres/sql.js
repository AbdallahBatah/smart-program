// Only the SQLite syntax actually used by this application is translated.
// Bind values stay separate from SQL; quoted strings are never rewritten.
const TOKEN = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:[^"]|"")*"|:[a-zA-Z_]\w*|\?|\b[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*\b|\d+(?:\.\d+)?|<>|!=|<=|>=|\|\||[^\s]/g;
const timestamp = (expression) => `to_char((${expression}), 'YYYY-MM-DD HH24:MI:SS')`;

function functions(tokens) {
  const result = [];
  for (let i = 0; i < tokens.length; i++) {
    const name = tokens[i].toLowerCase();
    if (tokens[i + 1] !== '(' || !/^[a-z_]\w*$/i.test(name)) {
      result.push(tokens[i]);
      continue;
    }
    let depth = 1;
    let j = i + 2;
    const parts = [[]];
    for (; j < tokens.length && depth; j++) {
      const token = tokens[j];
      if (token === '(') depth++;
      if (token === ')') depth--;
      if (!depth) break;
      if (token === ',' && depth === 1) parts.push([]);
      else parts.at(-1).push(token);
    }
    if (depth) throw new Error('Unbalanced SQL function');
    const args = parts.map((part) => functions(part).join(' '));
    let expression;
    if ((name === 'max' || name === 'min') && args.length > 1) {
      expression = `${name === 'max' ? 'GREATEST' : 'LEAST'}(${args.join(', ')})`;
    } else if (name === 'datetime' || name === 'date') {
      const source = args[0] === "'now'" ? "(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')" : `CAST(CAST(${args[0]} AS text) AS timestamp)`;
      const modifier = args[1];
      const adjusted = modifier && modifier !== "'localtime'" ? `(${source} + CAST((${modifier}) AS interval))` : source;
      expression = name === 'date' ? `CAST(CAST(${adjusted} AS date) AS text)` : timestamp(adjusted);
    } else if (name === 'julianday') {
      expression = `(EXTRACT(EPOCH FROM CAST(CAST(${args[0]} AS text) AS timestamp)) / 86400.0)`;
    } else if (name === 'printf' && args[0] === "'%02d'" && args.length === 2) {
      expression = `LPAD(CAST(${args[1]} AS text), GREATEST(2, LENGTH(CAST(${args[1]} AS text))), '0')`;
    } else if (name === 'sum' && parts[0]?.length === 3 && ['=', '<>', '!='].includes(parts[0][1])) {
      expression = `SUM(CAST((${args[0]}) AS integer))`;
    } else {
      expression = `${tokens[i]}(${args.join(', ')})`;
    }
    result.push(expression);
    i = j;
  }
  return result;
}

export function translateSql(sql, args = []) {
  let tokens = (sql.match(TOKEN) || []).filter((token) => !token.startsWith('--') && !token.startsWith('/*'));
  const values = [];
  const named = args.length === 1 && args[0] !== null && typeof args[0] === 'object' && !Array.isArray(args[0]);
  const slots = new Map();
  let position = 0;
  tokens = tokens.map((token) => {
    if (token.toUpperCase() === 'LIKE') return 'ILIKE';
    if (token !== '?' && !/^:[a-zA-Z_]\w*$/.test(token)) return token;
    const key = token === '?' ? position++ : token.slice(1);
    if (token !== '?' && slots.has(key)) return `$${slots.get(key)}`;
    const value = named ? args[0][key] : args[key];
    if (value === undefined) throw new Error(`Missing SQL parameter: ${key}`);
    values.push(value);
    if (token !== '?') slots.set(key, values.length);
    return `$${values.length}`;
  });
  for (let i = 0; i < tokens.length; i++) {
    if (/^\$\d+$/.test(tokens[i]) && tokens[i + 1]?.toUpperCase() === 'IS' && ['NULL', 'NOT'].includes(tokens[i + 2]?.toUpperCase())) {
      tokens[i] = `CAST(${tokens[i]} AS text)`;
    }
    if (tokens[i]?.toUpperCase() === 'IS') {
      const not = tokens[i + 1]?.toUpperCase() === 'NOT';
      if (/^\$\d+$/.test(tokens[i + (not ? 2 : 1)] || '')) {
        tokens[i] = not ? 'IS DISTINCT FROM' : 'IS NOT DISTINCT FROM';
        if (not) tokens.splice(i + 1, 1);
      }
    }
  }
  // SQLite applies NOCASE to both operands of an equality. ORDER/DISTINCT
  // expressions instead use the folded expression itself.
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].toUpperCase() !== 'COLLATE' || tokens[i + 1]?.toUpperCase() !== 'NOCASE') continue;
    const left = i - 1;
    const op = tokens[i - 2];
    if (['=', '<>', '!='].includes(op) && left >= 2) {
      tokens[left] = `LOWER(CAST(${tokens[left]} AS text))`;
      tokens[left - 2] = `LOWER(CAST(${tokens[left - 2]} AS text))`;
    } else if (['=', '<>', '!='].includes(tokens[i + 2])) {
      tokens[left] = `LOWER(CAST(${tokens[left]} AS text))`;
      tokens[i + 3] = `LOWER(CAST(${tokens[i + 3]} AS text))`;
    } else {
      tokens[left] = `LOWER(CAST(${tokens[left]} AS text))`;
    }
    tokens.splice(i, 2);
    i--;
  }
  let text = functions(tokens).join(' ').replace(/;\s*$/, '');
  const ignore = /^INSERT OR IGNORE /i.test(text);
  if (ignore) text = text.replace(/^INSERT OR IGNORE /i, 'INSERT ') + ' ON CONFLICT DO NOTHING';
  text = text.replace(/^BEGIN IMMEDIATE$/i, 'BEGIN');
  return { text, values };
}
