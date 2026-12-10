// A small CSV reader for the check page's table. Quoted fields keep their commas, doubled quotes and line breaks:
// Memoline's entries CSV quotes a memo that holds JSON, and the table must not split it.

/** Every row of the text as an array of fields. A blank line is the row [''], so callers can find it. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Memoline's CSV puts its totals after a blank line; the table is the rows above it. */
export function tableRows(text) {
  const rows = parseCsv(text);
  const blank = rows.findIndex((r) => r.length === 1 && r[0] === '');
  return blank < 0 ? rows : rows.slice(0, blank);
}
