// SceneSlot parse — paste-from-spreadsheet importers. Stage managers live in
// Google Sheets; every importer accepts a raw copy/paste (TSV) or CSV block.

// ---------- low-level table parsing ----------

export function detectDelimiter(text) {
  if (text.includes('\t')) return '\t';
  return ',';
}

// Parses TSV or CSV (with quoted fields) into rows of trimmed cells.
export function parseTable(text) {
  const delim = detectDelimiter(text);
  const rows = [];
  let row = [], field = '', inQ = false;
  const push = () => { row.push(field.trim()); field = ''; };
  const pushRow = () => {
    push();
    if (row.some((c) => c !== '')) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else field += ch;
    } else if (ch === '"' && field === '') {
      inQ = true;
    } else if (ch === delim) {
      push();
    } else if (ch === '\n') {
      pushRow();
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field !== '' || row.length) pushRow();
  return rows;
}

// ---------- dates ----------

const MONTH_NAMES = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

// Accepts '2026-06-15', '6/15/2026', '6/15/26', '6/15', 'June 15', 'Jun 15 2026'.
// Returns 'YYYY-MM-DD' or null.
export function normalizeDate(s, defaultYear) {
  s = String(s || '').trim().replace(/^([A-Za-z]{3,9}),?\s+(?=\d|[A-Za-z])/, (m, day) =>
    MONTH_NAMES[day.slice(0, 3).toLowerCase()] != null ? m : ''); // strip weekday prefix like 'Mon 6/15'
  if (!s) return null;
  const year = defaultYear || new Date().getFullYear();

  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return iso(+m[1], +m[2], +m[3]);

  m = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?$/.exec(s);
  if (m) {
    let y = m[3] ? +m[3] : year;
    if (y < 100) y += 2000;
    return iso(y, +m[1], +m[2]);
  }

  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/.exec(s);
  if (m) {
    const mo = MONTH_NAMES[m[1].slice(0, 3).toLowerCase()];
    if (mo) return iso(m[3] ? +m[3] : year, mo, +m[2]);
  }
  return null;
}

function iso(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Accepts '7pm', '7:30 PM', '19:00', '19.30'. Returns 'HH:MM' or null.
export function normalizeTime(s) {
  s = String(s || '').trim().toLowerCase();
  if (!s) return null;
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a|p)?$/.exec(s);
  if (!m) return null;
  let h = +m[1];
  const mm = m[2] ? +m[2] : 0;
  const ap = m[3];
  if (ap && ap.startsWith('p') && h < 12) h += 12;
  if (ap && ap.startsWith('a') && h === 12) h = 0;
  if (h > 23 || mm > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function isHeaderRow(cells, words) {
  const joined = cells.join(' ').toLowerCase();
  return words.some((w) => joined.includes(w));
}

// ---------- importers ----------

// Scenes: Label | Characters (comma-separated) | Minutes | Reps | Priority
export function parseScenes(text) {
  const rows = parseTable(text);
  const errors = [];
  const scenes = [];
  let start = 0;
  if (rows.length && isHeaderRow(rows[0], ['scene', 'character', 'minutes', 'song', 'who'])) start = 1;
  for (let i = start; i < rows.length; i++) {
    const r = rows[i];
    if (!r[0]) { errors.push(`Row ${i + 1}: missing scene label`); continue; }
    const roleNames = (r[1] || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean);
    if (!roleNames.length) errors.push(`Row ${i + 1} (${r[0]}): no characters listed`);
    const minutes = r[2] ? parseInt(r[2], 10) : 15;
    const reps = r[3] ? parseInt(r[3], 10) : 1;
    const priority = r[4] ? clampPriority(r[4]) : 2;
    scenes.push({
      label: r[0], roleNames,
      minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : 15,
      reps: Number.isFinite(reps) && reps > 0 ? reps : 1,
      priority,
    });
  }
  return { scenes, errors };
}

function clampPriority(v) {
  const s = String(v).toLowerCase();
  if (/^3|high|must/.test(s)) return 3;
  if (/^1|low|maybe/.test(s)) return 1;
  return 2;
}

// Cast: Role | Actor
export function parseCast(text) {
  const rows = parseTable(text);
  const errors = [];
  const pairs = [];
  let start = 0;
  if (rows.length && isHeaderRow(rows[0], ['role', 'character', 'actor', 'student', 'player'])) start = 1;
  for (let i = start; i < rows.length; i++) {
    const r = rows[i];
    if (!r[0]) { errors.push(`Row ${i + 1}: missing role name`); continue; }
    pairs.push({ roleName: r[0], actorName: (r[1] || '').trim() });
  }
  return { pairs, errors };
}

// Slots: Date | Start | End | Label?
export function parseSlots(text, defaultYear) {
  const rows = parseTable(text);
  const errors = [];
  const slots = [];
  let start = 0;
  if (rows.length && isHeaderRow(rows[0], ['date', 'start', 'end', 'time'])) start = 1;
  for (let i = start; i < rows.length; i++) {
    const r = rows[i];
    const date = normalizeDate(r[0], defaultYear);
    const s = normalizeTime(r[1]);
    const e = normalizeTime(r[2]);
    if (!date) { errors.push(`Row ${i + 1}: unreadable date "${r[0]}"`); continue; }
    if (!s || !e) { errors.push(`Row ${i + 1} (${date}): unreadable time "${r[1]}"–"${r[2]}"`); continue; }
    slots.push({ date, start: s, end: e, label: r[3] || '' });
  }
  return { slots, errors };
}

// Conflict grid: the classic SM conflict sheet.
//   Row 1:  [Actor] | <date col> | <date col> | ...
//   Rows:   name    | X / out / busy / blank ...
// Any cell with content that is not an explicit "available" marker counts as a
// conflict for that actor on that date's slot(s).
const AVAILABLE_MARKERS = /^(|ok|okay|y|yes|free|avail|available|✓|-)$/i;

export function parseConflictMatrix(text, slots, actors, defaultYear) {
  const rows = parseTable(text);
  const errors = [];
  if (rows.length < 2) return { entries: [], errors: ['Need a header row of dates plus at least one actor row.'] };

  // Map each header column to slot ids.
  const header = rows[0];
  const colSlots = []; // index -> array of slotIds
  const unmatchedHeaders = [];
  for (let c = 1; c < header.length; c++) {
    const raw = header[c];
    // Header may carry a time: "6/15 7pm" — split date and time parts.
    const timeMatch = /(\d{1,2}(?::\d{2})?\s*(?:am|pm))|(\d{1,2}:\d{2})\s*$/i.exec(raw);
    const time = timeMatch ? normalizeTime(timeMatch[0]) : null;
    const datePart = timeMatch ? raw.slice(0, timeMatch.index) : raw;
    const date = normalizeDate(datePart, defaultYear);
    let matched = [];
    if (date) {
      matched = slots.filter((t) => t.date === date);
      if (time && matched.length > 1) matched = matched.filter((t) => t.start === time);
    }
    if (!matched.length) {
      // Fall back to label match
      matched = slots.filter((t) => t.label && t.label.toLowerCase() === String(raw).trim().toLowerCase());
    }
    if (!matched.length) unmatchedHeaders.push(raw);
    colSlots.push(matched.map((t) => t.id));
  }

  // Actor name → id (case-insensitive, also try "First Last" vs "Last, First").
  const byName = {};
  for (const a of actors) {
    byName[a.name.toLowerCase()] = a.id;
    const parts = a.name.split(/\s+/);
    if (parts.length === 2) byName[(parts[1] + ', ' + parts[0]).toLowerCase()] = a.id;
  }

  const entries = [];
  const unmatchedActors = [];
  for (let rI = 1; rI < rows.length; rI++) {
    const r = rows[rI];
    const name = (r[0] || '').trim();
    if (!name) continue;
    const actorId = byName[name.toLowerCase()];
    if (!actorId) { unmatchedActors.push(name); continue; }
    for (let c = 1; c < r.length; c++) {
      const cell = (r[c] || '').trim();
      if (AVAILABLE_MARKERS.test(cell)) continue;
      for (const slotId of colSlots[c - 1] || []) entries.push({ actorId, slotId, note: cell });
    }
  }

  if (unmatchedHeaders.length) errors.push(`Could not match column(s) to slots: ${unmatchedHeaders.join(', ')}`);
  if (unmatchedActors.length) errors.push(`Unknown actor name(s): ${unmatchedActors.join(', ')}`);
  return { entries, errors };
}

// ---------- ids ----------

export function makeIdFactory(existing = []) {
  const used = new Set(existing);
  return (prefix) => {
    let i = 1;
    while (used.has(prefix + i)) i++;
    used.add(prefix + i);
    return prefix + i;
  };
}
