// SceneSlot app — UI state, rendering, and event wiring around the engine.
import {
  solve, feasibilityReport, slotDuration, fmtDate, minToHm,
} from './engine.js';
import {
  parseScenes, parseCast, parseSlots, parseConflictMatrix, makeIdFactory, normalizeDate,
} from './parse.js';
import { verifyKey } from './license.js';
import { buildIcs, actorEvents } from './ics.js';
import { DEMO_PROJECT } from './samples.js';

const FREE_MAX_SLOTS = 8;
const FREE_MAX_SCENES = 12;
const BUY_URL = 'https://payhip.com/AIOperator';
const LS_PROJECT = 'sceneslot.project';
const LS_KEY = 'sceneslot.key';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------- state ----------

let project = blankProject();
let lastResult = null;

function blankProject() {
  return {
    meta: { show: '', org: '', version: 1 },
    actors: [], roles: [], scenes: [], slots: [], conflicts: [],
    settings: { allowIncomplete: true, fallbackAttendance: 0.75, maxSameScenePerDay: 1 },
  };
}

function newId(prefix, list) {
  return makeIdFactory(list.map((x) => x.id))(prefix);
}

function persist() {
  try { localStorage.setItem(LS_PROJECT, JSON.stringify(project)); } catch (e) { /* private mode */ }
}

function restore() {
  try {
    const raw = localStorage.getItem(LS_PROJECT);
    if (raw) project = { ...blankProject(), ...JSON.parse(raw) };
  } catch (e) { project = blankProject(); }
}

function isPro() {
  try { return verifyKey(localStorage.getItem(LS_KEY) || ''); } catch (e) { return false; }
}

// Actors are derived from cast assignments; keep the list normalized.
function ensureActor(name) {
  name = name.trim();
  if (!name) return null;
  const hit = project.actors.find((a) => a.name.toLowerCase() === name.toLowerCase());
  if (hit) return hit.id;
  const id = newId('a', project.actors);
  project.actors.push({ id, name });
  return id;
}

function pruneActors() {
  const used = new Set(project.roles.map((r) => r.actorId).filter(Boolean));
  project.actors = project.actors.filter((a) => used.has(a.id));
  project.conflicts = project.conflicts.filter((c) => used.has(c.actorId));
}

function roleByName(name) {
  return project.roles.find((r) => r.name.toLowerCase() === name.trim().toLowerCase());
}

function setSceneCharacters(scene, csv) {
  const names = csv.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  scene.roleIds = names.map((n) => {
    const existing = roleByName(n);
    if (existing) return existing.id;
    const id = newId('r', project.roles);
    project.roles.push({ id, name: n, actorId: null }); // uncast until the cast tab fills it
    return id;
  });
}

function sceneCharactersText(scene) {
  const byId = {};
  for (const r of project.roles) byId[r.id] = r;
  return (scene.roleIds || []).map((id) => (byId[id] || { name: '?' }).name).join(', ');
}

// ---------- tabs ----------

function showView(name) {
  document.querySelectorAll('nav.tabs button').forEach((b) =>
    b.classList.toggle('active', b.dataset.view === name));
  document.querySelectorAll('section.view').forEach((v) =>
    v.classList.toggle('active', v.id === 'view-' + name));
}

$('tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) showView(b.dataset.view);
});

// ---------- render: counts + header fields ----------

function renderAll() {
  $('showName').value = project.meta.show || '';
  $('orgName').value = project.meta.org || '';
  renderSlots(); renderRoles(); renderScenes(); renderConflicts(); renderCounts(); renderProState();
  persist();
}

function renderCounts() {
  $('countCast').textContent = project.roles.length;
  $('countScenes').textContent = project.scenes.length;
  $('countConflicts').textContent = project.conflicts.length;
}

function renderProState() {
  $('proState').innerHTML = isPro()
    ? 'Pro key active. Thank you for supporting an independent tool.'
    : `Free version: up to ${FREE_MAX_SLOTS} slots and ${FREE_MAX_SCENES} scenes. <a href="#" id="footPro">Go Pro</a> for unlimited shows, call sheets, and actor calendars.`;
  const link = $('footPro');
  if (link) link.onclick = (e) => { e.preventDefault(); openPro(''); };
}

$('showName').addEventListener('input', (e) => { project.meta.show = e.target.value; persist(); });
$('orgName').addEventListener('input', (e) => { project.meta.org = e.target.value; persist(); });

// ---------- render: slots ----------

function renderSlots() {
  const tb = $('tblSlots').querySelector('tbody');
  tb.innerHTML = '';
  const sorted = project.slots.slice().sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  for (const slot of sorted) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><input type="date" value="${esc(slot.date)}" data-f="date"></td>
      <td><input type="time" value="${esc(slot.start)}" data-f="start"></td>
      <td><input type="time" value="${esc(slot.end)}" data-f="end"></td>
      <td><input type="text" value="${esc(slot.label || '')}" data-f="label" placeholder="optional"></td>
      <td><button class="icon" title="remove">✕</button></td>`;
    tr.querySelectorAll('input').forEach((inp) => inp.addEventListener('change', () => {
      slot[inp.dataset.f] = inp.value;
      persist(); renderConflicts();
    }));
    tr.querySelector('button').addEventListener('click', () => {
      project.slots = project.slots.filter((s) => s !== slot);
      project.conflicts = project.conflicts.filter((c) => c.slotId !== slot.id);
      renderAll();
    });
    tb.appendChild(tr);
  }
}

$('btnAddSlot').addEventListener('click', () => {
  const last = project.slots[project.slots.length - 1];
  project.slots.push({
    id: newId('t', project.slots),
    date: '', start: last ? last.start : '18:30', end: last ? last.end : '21:30',
    label: last ? last.label : '',
  });
  renderAll();
});

// ---------- render: roles ----------

function renderRoles() {
  const tb = $('tblRoles').querySelector('tbody');
  tb.innerHTML = '';
  const actorsById = {};
  for (const a of project.actors) actorsById[a.id] = a;
  for (const role of project.roles) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><input type="text" value="${esc(role.name)}" data-f="name"></td>
      <td><input type="text" value="${esc(role.actorId ? (actorsById[role.actorId] || {}).name || '' : '')}" data-f="actor" placeholder="uncast"></td>
      <td><button class="icon" title="remove">✕</button></td>`;
    const [nameInp, actorInp] = tr.querySelectorAll('input');
    nameInp.addEventListener('change', () => { role.name = nameInp.value.trim(); persist(); renderScenes(); });
    actorInp.addEventListener('change', () => {
      role.actorId = ensureActor(actorInp.value);
      pruneActors(); persist(); renderConflicts(); renderCounts();
    });
    tr.querySelector('button').addEventListener('click', () => {
      project.roles = project.roles.filter((r) => r !== role);
      for (const s of project.scenes) s.roleIds = (s.roleIds || []).filter((id) => id !== role.id);
      pruneActors(); renderAll();
    });
    tb.appendChild(tr);
  }
}

$('btnAddRole').addEventListener('click', () => {
  project.roles.push({ id: newId('r', project.roles), name: '', actorId: null });
  renderAll();
});

// ---------- render: scenes ----------

function renderScenes() {
  const tb = $('tblScenes').querySelector('tbody');
  tb.innerHTML = '';
  for (const scene of project.scenes) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><input type="text" value="${esc(scene.label)}" data-f="label"></td>
      <td><input type="text" value="${esc(sceneCharactersText(scene))}" data-f="chars" placeholder="Stella, Victor, June"></td>
      <td><input type="number" class="num" min="5" step="5" value="${scene.minutes || 15}"></td>
      <td><input type="number" class="num" min="1" value="${scene.reps || 1}"></td>
      <td><select>
        <option value="1" ${scene.priority === 1 ? 'selected' : ''}>Low</option>
        <option value="2" ${!scene.priority || scene.priority === 2 ? 'selected' : ''}>Normal</option>
        <option value="3" ${scene.priority === 3 ? 'selected' : ''}>High</option>
      </select></td>
      <td><button class="icon" title="remove">✕</button></td>`;
    const [labelInp, charsInp, minInp, repsInp] = tr.querySelectorAll('input');
    const priSel = tr.querySelector('select');
    labelInp.addEventListener('change', () => { scene.label = labelInp.value; persist(); });
    charsInp.addEventListener('change', () => { setSceneCharacters(scene, charsInp.value); persist(); renderRoles(); renderCounts(); });
    minInp.addEventListener('change', () => { scene.minutes = Math.max(5, parseInt(minInp.value, 10) || 15); persist(); });
    repsInp.addEventListener('change', () => { scene.reps = Math.max(1, parseInt(repsInp.value, 10) || 1); persist(); });
    priSel.addEventListener('change', () => { scene.priority = +priSel.value; persist(); });
    tr.querySelector('button').addEventListener('click', () => {
      project.scenes = project.scenes.filter((s) => s !== scene);
      renderAll();
    });
    tb.appendChild(tr);
  }
}

$('btnAddScene').addEventListener('click', () => {
  project.scenes.push({ id: newId('s', project.scenes), label: '', roleIds: [], minutes: 15, reps: 1, priority: 2 });
  renderAll();
});

// ---------- render: conflicts grid ----------

function renderConflicts() {
  const host = $('conflictGrid');
  const slots = project.slots.slice().sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const actors = project.actors.slice().sort((a, b) => a.name.localeCompare(b.name));
  if (!slots.length || !actors.length) {
    host.innerHTML = '<p style="color:var(--ink-dim)">Add rehearsal slots and cast a few roles first; the conflict grid builds itself from those.</p>';
    return;
  }
  const confSet = new Set(project.conflicts.map((c) => c.actorId + '|' + c.slotId));
  let html = '<table class="conflicts"><thead><tr><th class="actor">Actor</th>';
  for (const t of slots) html += `<th>${esc(fmtDate(t.date))}<br>${esc(t.start)}</th>`;
  html += '</tr></thead><tbody>';
  for (const a of actors) {
    html += `<tr><th class="actor">${esc(a.name)}</th>`;
    for (const t of slots) {
      const out = confSet.has(a.id + '|' + t.id);
      html += `<td class="cell ${out ? 'out' : ''}" data-a="${a.id}" data-t="${t.id}">✕</td>`;
    }
    html += '</tr>';
  }
  html += '</tbody></table>';
  host.innerHTML = html;
  host.querySelectorAll('td.cell').forEach((td) => td.addEventListener('click', () => {
    const k = { actorId: td.dataset.a, slotId: td.dataset.t };
    const i = project.conflicts.findIndex((c) => c.actorId === k.actorId && c.slotId === k.slotId);
    if (i >= 0) project.conflicts.splice(i, 1); else project.conflicts.push(k);
    td.classList.toggle('out', i < 0);
    renderCounts(); persist();
  }));
}

// ---------- paste importers ----------

let pasteHandler = null;

function openPaste(title, hint, handler) {
  $('pasteTitle').textContent = title;
  $('pasteHint').textContent = hint;
  $('pasteBox').value = '';
  setMsg('pasteMsg', '', '');
  pasteHandler = handler;
  $('dlgPaste').showModal();
}

function setMsg(id, kind, text) {
  const el = $(id);
  el.className = 'msg' + (kind ? ` show ${kind}` : '');
  el.textContent = text;
}

$('pasteGo').addEventListener('click', () => {
  const out = pasteHandler($('pasteBox').value);
  if (out.errors && out.errors.length) {
    setMsg('pasteMsg', 'err', out.errors.join(' · '));
  }
  if (out.okText) {
    setMsg('pasteMsg', 'ok', out.okText + (out.errors && out.errors.length ? ' (with warnings above)' : ''));
    renderAll();
    if (!out.errors || !out.errors.length) setTimeout(() => $('dlgPaste').close(), 700);
  }
});
$('pasteCancel').addEventListener('click', () => $('dlgPaste').close());

$('btnPasteSlots').addEventListener('click', () => openPaste(
  'Paste rehearsal slots', 'Columns: Date, Start, End, Location (optional). Example row: 6/15  6:30pm  9:30pm  Rehearsal Hall',
  (text) => {
    const { slots, errors } = parseSlots(text, new Date().getFullYear());
    for (const s of slots) project.slots.push({ ...s, id: newId('t', project.slots) });
    return { errors, okText: slots.length ? `Imported ${slots.length} slot${slots.length === 1 ? '' : 's'}.` : null };
  }));

$('btnPasteCast').addEventListener('click', () => openPaste(
  'Paste cast list', 'Columns: Role, Actor. Example row: Harold Hill  Marcus Webb',
  (text) => {
    const { pairs, errors } = parseCast(text);
    for (const p of pairs) {
      const existing = roleByName(p.roleName);
      const actorId = p.actorName ? ensureActor(p.actorName) : null;
      if (existing) existing.actorId = actorId;
      else project.roles.push({ id: newId('r', project.roles), name: p.roleName, actorId });
    }
    pruneActors();
    return { errors, okText: pairs.length ? `Imported ${pairs.length} role${pairs.length === 1 ? '' : 's'}.` : null };
  }));

$('btnPasteScenes').addEventListener('click', () => openPaste(
  'Paste scene breakdown', 'Columns: Scene, Characters (comma-separated), Minutes, Reps, Priority. Example row: 1.3 Ya Got Trouble  Harold Hill, Marcellus  25  2  high',
  (text) => {
    const { scenes, errors } = parseScenes(text);
    for (const sc of scenes) {
      const scene = { id: newId('s', project.scenes), label: sc.label, roleIds: [], minutes: sc.minutes, reps: sc.reps, priority: sc.priority };
      setSceneCharacters(scene, sc.roleNames.join(', '));
      project.scenes.push(scene);
    }
    return { errors, okText: scenes.length ? `Imported ${scenes.length} scene${scenes.length === 1 ? '' : 's'}.` : null };
  }));

$('btnPasteConflicts').addEventListener('click', () => openPaste(
  'Paste conflict grid', 'First row: blank corner cell, then one column per date. Each row: actor name, then X in any slot they cannot make. Blank or "ok" means available.',
  (text) => {
    const { entries, errors } = parseConflictMatrix(text, project.slots, project.actors, new Date().getFullYear());
    const seen = new Set(project.conflicts.map((c) => c.actorId + '|' + c.slotId));
    let added = 0;
    for (const e of entries) {
      if (!seen.has(e.actorId + '|' + e.slotId)) {
        project.conflicts.push({ actorId: e.actorId, slotId: e.slotId });
        seen.add(e.actorId + '|' + e.slotId);
        added++;
      }
    }
    return { errors, okText: `Imported ${added} conflict${added === 1 ? '' : 's'}.` };
  }));

// ---------- demo / save / load ----------

$('btnDemo').addEventListener('click', () => {
  project = JSON.parse(JSON.stringify(DEMO_PROJECT));
  project.meta.demo = true;
  lastResult = null;
  $('results').innerHTML = ''; $('feasibility').innerHTML = '';
  renderAll();
  runSolve();
  showView('schedule');
});

$('btnSaveProj').addEventListener('click', () => {
  download((project.meta.show || 'show').replace(/\W+/g, '-').toLowerCase() + '.sceneslot.json',
    JSON.stringify(project, null, 2), 'application/json');
});

$('btnLoadProj').addEventListener('click', () => $('fileProj').click());
$('fileProj').addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const rd = new FileReader();
  rd.onload = () => {
    try {
      project = { ...blankProject(), ...JSON.parse(rd.result) };
      delete project.meta.demo;
      lastResult = null;
      renderAll();
    } catch (err) { alert('Not a SceneSlot project file.'); }
  };
  rd.readAsText(f);
  e.target.value = '';
});

function download(name, content, mime) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: mime }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- pro ----------

function openPro(msg) {
  $('proBuy').href = BUY_URL;
  setMsg('proMsg', msg ? 'err' : '', msg || '');
  $('dlgPro').showModal();
}
$('proActivate').addEventListener('click', () => {
  const key = $('proKey').value;
  if (verifyKey(key)) {
    localStorage.setItem(LS_KEY, key);
    setMsg('proMsg', 'ok', 'Pro activated. Break a leg.');
    renderProState();
    if (lastResult) renderResults(lastResult);
    setTimeout(() => $('dlgPro').close(), 900);
  } else {
    setMsg('proMsg', 'err', 'That key does not check out. Keys look like SCENESLOT-XXXX-XXXX-XXXX.');
  }
});
$('proCancel').addEventListener('click', () => $('dlgPro').close());

// ---------- solve + results ----------

function validate() {
  const errs = [];
  if (!project.slots.length) errs.push('Add at least one rehearsal slot (Show tab).');
  if (!project.scenes.length) errs.push('Add at least one scene (Scenes tab).');
  if (project.slots.some((t) => !t.date || !normalizeDate(t.date))) errs.push('Every slot needs a date.');
  if (project.scenes.some((s) => !(s.roleIds || []).length)) errs.push('Every scene needs at least one character.');
  return errs;
}

function freeLimitHit() {
  if (isPro() || project.meta.demo) return null;
  if (project.slots.length > FREE_MAX_SLOTS) return `The free version handles up to ${FREE_MAX_SLOTS} rehearsal slots; this show has ${project.slots.length}.`;
  if (project.scenes.length > FREE_MAX_SCENES) return `The free version handles up to ${FREE_MAX_SCENES} scenes; this show has ${project.scenes.length}.`;
  return null;
}

$('btnSolve').addEventListener('click', runSolve);

function runSolve() {
  const errs = validate();
  if (errs.length) {
    $('feasibility').innerHTML = `<div class="alert never"><span class="lvl">Hold on</span><div class="why">${errs.map(esc).join('<br>')}</div></div>`;
    $('results').innerHTML = '';
    showView('schedule');
    return;
  }
  const limit = freeLimitHit();
  if (limit) { openPro(limit); return; }
  lastResult = solve(project);
  renderResults(lastResult);
  showView('schedule');
}

function renderResults(res) {
  renderFeasibility(res.feasibility);
  const pro = isPro() || project.meta.demo;
  const st = res.stats;
  const actorsById = {};
  for (const a of project.actors) actorsById[a.id] = a;

  let html = '';
  if (project.meta.demo) {
    html += `<div class="alert tight"><span class="lvl">Demo show</span><div class="why">This is the bundled demo production with every Pro feature unlocked. Load your own show from the Show tab.</div></div>`;
  }
  html += `<div class="stats">
    <div class="stat"><div class="v">${st.scenesMet}/${st.scenesTotal}</div><div class="k">scenes fully scheduled</div></div>
    <div class="stat"><div class="v">${st.fullPct}%</div><div class="k">full-cast placements</div></div>
    <div class="stat"><div class="v">${st.darkNights.length}</div><div class="k">dark nights found</div></div>
    <div class="stat"><div class="v">${Math.round(st.idleSaved / 60 * 10) / 10}h</div><div class="k">actor waiting saved</div></div>
  </div>`;

  if (st.darkNights.length) {
    html += `<div class="alert tight"><span class="lvl">Dark nights</span><div class="why">Nothing needs ${st.darkNights.map(fmtDate).join(', ')}. Tell the cast now; they will love you for it.</div></div>`;
  }

  // unmet coverage
  const unmet = res.coverage.filter((c) => !c.met);
  for (const c of unmet) {
    html += `<div class="alert never"><span class="lvl">Short on reps</span><div class="why">${esc(c.label)} got ${c.placed} of ${c.needed} rehearsals. See the feasibility notes above for who is blocking it.</div></div>`;
  }

  html += `<div class="toolbar no-print" style="margin-bottom:16px">
    <button class="btn" id="btnPrint">Print call sheets${pro ? '' : ' <span class="pro-pill">PRO</span>'}</button>
    <select id="icsActor" style="width:auto"><option value="">Actor calendar (.ics)…</option>${project.actors.slice().sort((a, b) => a.name.localeCompare(b.name)).map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select>
    <button class="btn" id="btnIcs">Download calendar${pro ? '' : ' <span class="pro-pill">PRO</span>'}</button>
    <button class="btn" id="btnMd">Copy schedule as text</button>
  </div>`;

  for (const day of res.schedule) {
    const dark = day.items.length === 0;
    html += `<div class="evening ${dark ? 'dark-night' : ''}">
      <div class="ehead">
        <span class="date">${esc(fmtDate(day.slot.date))}</span>
        <span class="meta">${esc(day.slot.start)} to ${esc(day.slot.end)}${day.slot.label ? ' · ' + esc(day.slot.label) : ''}</span>
        ${dark ? '' : `<span class="meta">${day.items.length} scene${day.items.length === 1 ? '' : 's'} · ${day.calls.length} called</span>`}
      </div>`;
    if (dark) {
      html += `<div class="dark-label">Dark. Nobody called.</div></div>`;
      continue;
    }
    html += '<div class="body">';
    for (const item of day.items) {
      html += `<div class="scene-row">
        <span class="time">${esc(item.start)}–${esc(item.end)}</span>
        <span><b>${esc(item.label)}</b> <span class="who">${item.actors.map(esc).join(', ')}</span>
        ${item.missingNames.length ? `<span class="miss">missing: ${item.missingNames.map(esc).join(', ')} (on book)</span>` : ''}</span>
      </div>`;
    }
    html += `<div class="calls-line">Calls: ${day.calls.map((c) =>
      `<b>${esc(c.name)}</b> ${esc(c.call)}${c.releaseMin < (day.items[day.items.length - 1] || {}).endMin ? ' (released ' + esc(c.release) + ')' : ''}`).join(' · ')}</div>`;
    html += '</div></div>';
  }

  $('results').innerHTML = html;

  $('btnPrint').addEventListener('click', () => {
    if (!(isPro() || project.meta.demo)) return openPro('Printable call sheets are a Pro feature.');
    $('view-schedule').classList.add('print-target');
    window.print();
    setTimeout(() => $('view-schedule').classList.remove('print-target'), 500);
  });

  $('btnIcs').addEventListener('click', () => {
    if (!(isPro() || project.meta.demo)) return openPro('Per-actor calendar files are a Pro feature.');
    const actorId = $('icsActor').value;
    if (!actorId) return alert('Pick an actor first.');
    const events = actorEvents(res.schedule, actorId, project.meta.show || 'Rehearsal');
    if (!events.length) return alert('That actor has no calls in this schedule.');
    const name = (actorsById[actorId] || { name: 'actor' }).name;
    download(`${name.replace(/\W+/g, '-')}-rehearsals.ics`, buildIcs(`${project.meta.show || 'Show'}: ${name}`, events), 'text/calendar');
  });

  $('btnMd').addEventListener('click', () => {
    navigator.clipboard.writeText(scheduleAsText(res)).then(() => {
      $('btnMd').textContent = 'Copied';
      setTimeout(() => { $('btnMd').textContent = 'Copy schedule as text'; }, 1200);
    });
  });
}

function renderFeasibility(rep) {
  let html = '';
  if (rep.uncastRoles.length) {
    html += `<div class="alert tight"><span class="lvl">Uncast</span><div class="why">No actor assigned to: ${rep.uncastRoles.map((r) => esc(r.name)).join(', ')}. Their scenes are scheduled as if these roles are always available.</div></div>`;
  }
  for (const a of rep.sceneAlerts) {
    html += `<div class="alert ${a.level}">
      <span class="lvl">${a.level === 'never' ? 'Can never meet' : 'Tight'}</span>
      <b>${esc(a.sceneLabel)}</b>
      <div class="why">${esc(a.why.text)}${a.level === 'tight' ? '' : ' Fix the conflict or rehearse it in pieces.'}</div>
    </div>`;
  }
  if (rep.blockers.length && rep.sceneAlerts.length) {
    html += `<div class="alert tight"><span class="lvl">Conflict load</span><div class="why">Most blocking absences: ${rep.blockers.map((b) => `${esc(b.name)} (${b.count})`).join(', ')}. One conversation with the top name buys back the most schedule.</div></div>`;
  }
  $('feasibility').innerHTML = html;
}

function scheduleAsText(res) {
  const lines = [`${project.meta.show || 'Rehearsal schedule'} (built by SceneSlot)`, ''];
  for (const day of res.schedule) {
    if (!day.items.length) { lines.push(`${fmtDate(day.slot.date)}: DARK`); continue; }
    lines.push(`${fmtDate(day.slot.date)} ${day.slot.start}-${day.slot.end}${day.slot.label ? ' at ' + day.slot.label : ''}`);
    for (const i of day.items) {
      lines.push(`  ${i.start}-${i.end}  ${i.label}${i.missingNames.length ? `  [missing: ${i.missingNames.join(', ')}]` : ''}`);
    }
    lines.push(`  Calls: ${day.calls.map((c) => `${c.name} ${c.call}`).join(', ')}`);
    lines.push('');
  }
  return lines.join('\n');
}

// ---------- boot ----------

restore();
renderAll();
