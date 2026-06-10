// SceneSlot engine — pure scheduling logic, no DOM, no deps.
// Runs identically in the browser bundle and under Node for tests.
//
// Domain model (a "project"):
//   actors:    [{ id, name }]
//   roles:     [{ id, name, actorId|null }]            actorId null = uncast
//   scenes:    [{ id, label, roleIds, minutes, reps, priority }]  priority 1|2|3
//   slots:     [{ id, date 'YYYY-MM-DD', start 'HH:MM', end 'HH:MM', label }]
//   conflicts: [{ actorId, slotId }]                   full-slot absence
//   settings:  { allowIncomplete, fallbackAttendance, maxSameScenePerDay }

export const PRIORITY_WEIGHT = { 1: 1, 2: 2, 3: 4 };

export const DEFAULT_SETTINGS = {
  allowIncomplete: true,     // second pass may place scenes with missing actors
  fallbackAttendance: 0.75,  // minimum attendance ratio for incomplete placements
  maxSameScenePerDay: 1,
};

// ---------- time helpers ----------

export function hmToMin(hm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm).trim());
  if (!m) return null;
  const h = +m[1], mm = +m[2];
  if (h > 23 || mm > 59) return null;
  return h * 60 + mm;
}

export function minToHm(min) {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function slotDuration(slot) {
  const s = hmToMin(slot.start), e = hmToMin(slot.end);
  if (s == null || e == null) return 0;
  return Math.max(0, e - s);
}

export function daysBetween(dateA, dateB) {
  const a = new Date(dateA + 'T00:00:00Z'), b = new Date(dateB + 'T00:00:00Z');
  return Math.round(Math.abs(b - a) / 86400000);
}

export function fmtDate(date) {
  const d = new Date(date + 'T00:00:00Z');
  if (isNaN(d)) return date;
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

// ---------- casting / availability ----------

// Unique actor ids required by a scene (through its roles). Uncast roles are
// skipped here and surfaced separately as warnings.
export function sceneActorIds(scene, roles) {
  const byId = roleMap(roles);
  const out = [];
  const seen = new Set();
  for (const rid of scene.roleIds || []) {
    const role = byId[rid];
    if (!role || !role.actorId) continue;
    if (!seen.has(role.actorId)) { seen.add(role.actorId); out.push(role.actorId); }
  }
  return out;
}

export function uncastRoles(project) {
  return (project.roles || []).filter((r) => !r.actorId);
}

function roleMap(roles) {
  const m = {};
  for (const r of roles || []) m[r.id] = r;
  return m;
}

export function indexBy(list, key = 'id') {
  const m = {};
  for (const x of list || []) m[x[key]] = x;
  return m;
}

function conflictSet(project) {
  const s = new Set();
  for (const c of project.conflicts || []) s.add(c.actorId + '|' + c.slotId);
  return s;
}

// av[sceneId][slotId] = { required, present, missing, ratio }
export function buildAvailability(project) {
  const out = {};
  const conf = conflictSet(project);
  for (const scene of project.scenes || []) {
    const required = sceneActorIds(scene, project.roles);
    out[scene.id] = {};
    for (const slot of project.slots || []) {
      const missing = required.filter((a) => conf.has(a + '|' + slot.id));
      const present = required.filter((a) => !conf.has(a + '|' + slot.id));
      out[scene.id][slot.id] = {
        required,
        present,
        missing,
        ratio: required.length === 0 ? 1 : present.length / required.length,
      };
    }
  }
  return out;
}

// ---------- feasibility (the day-one report) ----------

// For a scene that has no full-cast slot, explain why in human terms.
function explainNever(scene, project, av) {
  const required = sceneActorIds(scene, project.roles);
  const slots = project.slots || [];
  const conf = conflictSet(project);
  const actorsById = indexBy(project.actors);

  // Actors absent from every slot
  const alwaysOut = required.filter((a) => slots.every((t) => conf.has(a + '|' + t.id)));
  if (alwaysOut.length) {
    const names = alwaysOut.map((a) => (actorsById[a] || {}).name || a);
    return { kind: 'always-out', actors: alwaysOut, text: `${names.join(' and ')} ${alwaysOut.length === 1 ? 'has' : 'have'} a conflict for every rehearsal slot.` };
  }

  // A pair never co-available
  for (let i = 0; i < required.length; i++) {
    for (let j = i + 1; j < required.length; j++) {
      const a = required[i], b = required[j];
      const together = slots.some((t) => !conf.has(a + '|' + t.id) && !conf.has(b + '|' + t.id));
      if (!together) {
        const na = (actorsById[a] || {}).name || a;
        const nb = (actorsById[b] || {}).name || b;
        return { kind: 'pair', actors: [a, b], text: `${na} and ${nb} are never available at the same time.` };
      }
    }
  }

  return { kind: 'combined', actors: [], text: 'No single slot has the whole cast of this scene available; the absences are spread across different people.' };
}

export function feasibilityReport(project, av) {
  av = av || buildAvailability(project);
  const scenes = project.scenes || [];
  const slots = project.slots || [];
  const actorsById = indexBy(project.actors);
  const sceneAlerts = [];

  for (const scene of scenes) {
    const cells = av[scene.id] || {};
    const fullSlots = slots.filter((t) => (cells[t.id] || { ratio: 0 }).ratio === 1);
    const reps = scene.reps || 1;
    if (fullSlots.length === 0 && slots.length > 0) {
      sceneAlerts.push({
        level: 'never', sceneId: scene.id, sceneLabel: scene.label,
        fullSlots: 0, reps,
        why: explainNever(scene, project, av),
      });
    } else if (fullSlots.length < reps && slots.length > 0) {
      sceneAlerts.push({
        level: 'tight', sceneId: scene.id, sceneLabel: scene.label,
        fullSlots: fullSlots.length, reps,
        why: { kind: 'tight', actors: [], text: `Needs ${reps} rehearsals but only ${fullSlots.length} slot${fullSlots.length === 1 ? '' : 's'} ha${fullSlots.length === 1 ? 's' : 've'} the full cast available.` },
      });
    }
  }

  // Which single actor blocks the most otherwise-full rehearsal opportunities?
  const blockCount = {};
  for (const scene of scenes) {
    for (const slot of slots) {
      const cell = (av[scene.id] || {})[slot.id];
      if (cell && cell.missing.length === 1) {
        blockCount[cell.missing[0]] = (blockCount[cell.missing[0]] || 0) + 1;
      }
    }
  }
  const blockers = Object.entries(blockCount)
    .map(([actorId, count]) => ({ actorId, name: (actorsById[actorId] || {}).name || actorId, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 5);

  const uncast = uncastRoles(project);

  return { sceneAlerts, blockers, uncastRoles: uncast };
}

// ---------- solver ----------

// How many slots could still host this scene right now? Scenes running out of
// options must win ties against flexible scenes, or greedy lets a scene that
// could rehearse anywhere steal the one slot an inflexible scene depends on.
function feasibleCounts(project, av, state, settings) {
  const counts = {};
  for (const scene of project.scenes) {
    let n = 0;
    if (state.repsLeft[scene.id] > 0) {
      for (const slot of project.slots) {
        const cell = av[scene.id][slot.id];
        if (cell.ratio < state.minAttendance) continue;
        if ((scene.minutes || 15) > state.slotLeft[slot.id]) continue;
        if ((state.sceneDayCount[scene.id + '|' + slot.date] || 0) >= settings.maxSameScenePerDay) continue;
        n++;
      }
    }
    counts[scene.id] = n;
  }
  return counts;
}

// Score one candidate placement in the current greedy state.
function candidateScore(scene, slot, cell, state, settings) {
  const repsLeft = state.repsLeft[scene.id];
  if (repsLeft <= 0) return null;
  const minutes = scene.minutes || 15;
  if (minutes > state.slotLeft[slot.id]) return null;
  if (cell.ratio < state.minAttendance) return null;
  if ((state.sceneDayCount[scene.id + '|' + slot.date] || 0) >= settings.maxSameScenePerDay) return null;

  const w = PRIORITY_WEIGHT[scene.priority] || PRIORITY_WEIGHT[2];
  let score = w * 10 * cell.ratio * cell.ratio;

  // Scarcity: a scene with one remaining feasible slot outranks flexible ones.
  score += 12 / Math.max(1, state.feasible[scene.id] || 1);

  // Packing: prefer slots already calling these actors; lightly resist
  // dragging new people into a slot. Normalized by cast size so a big company
  // number does not turn its slot into a magnet for everything else.
  const called = state.slotActors[slot.id];
  let overlap = 0, fresh = 0;
  for (const a of cell.required) (called.has(a) ? overlap++ : fresh++);
  const req = Math.max(1, cell.required.length);
  score += 3 * (overlap / req) - 1.5 * (fresh / req);

  // Load balancing: emptier evenings win ties, so the work spreads across the
  // calendar instead of piling onto the first busy night.
  score -= 0.03 * (state.slotCap[slot.id] - state.slotLeft[slot.id]);

  // Spacing: a scene rehearsed twice should sit days apart, not back to back.
  const prevDates = state.sceneDates[scene.id];
  if (prevDates.length) {
    let nearest = Infinity;
    for (const d of prevDates) nearest = Math.min(nearest, daysBetween(d, slot.date));
    if (nearest === 0) return null; // guarded by sceneDayCount, but belt and braces
    score += Math.min(nearest, 7) * 0.3 - (nearest === 1 ? 1 : 0);
  }

  return score;
}

// Deterministic greedy + candidate rescoring. Returns raw placements.
function greedyPass(project, av, state, settings) {
  const placements = [];
  for (;;) {
    state.feasible = feasibleCounts(project, av, state, settings);
    let best = null;
    for (const scene of project.scenes) {
      for (const slot of project.slots) {
        const cell = av[scene.id][slot.id];
        const s = candidateScore(scene, slot, cell, state, settings);
        if (s == null || s <= 0) continue;
        if (!best || s > best.score ||
            (s === best.score && (scene.id + '|' + slot.id) < (best.scene.id + '|' + best.slot.id))) {
          best = { scene, slot, cell, score: s };
        }
      }
    }
    if (!best) break;
    applyPlacement(state, best.scene, best.slot, best.cell);
    placements.push({
      sceneId: best.scene.id, slotId: best.slot.id,
      attendance: best.cell.ratio, missing: best.cell.missing.slice(),
    });
  }
  return placements;
}

function applyPlacement(state, scene, slot, cell) {
  state.repsLeft[scene.id] -= 1;
  state.slotLeft[slot.id] -= scene.minutes || 15;
  state.sceneDates[scene.id].push(slot.date);
  state.sceneDayCount[scene.id + '|' + slot.date] = (state.sceneDayCount[scene.id + '|' + slot.date] || 0) + 1;
  for (const a of cell.required) state.slotActors[slot.id].add(a);
}

function freshState(project, minAttendance) {
  const state = {
    minAttendance,
    repsLeft: {}, slotLeft: {}, slotActors: {}, sceneDates: {}, sceneDayCount: {},
  };
  state.slotCap = {};
  for (const s of project.scenes) { state.repsLeft[s.id] = s.reps || 1; state.sceneDates[s.id] = []; }
  for (const t of project.slots) {
    state.slotLeft[t.id] = slotDuration(t);
    state.slotCap[t.id] = slotDuration(t);
    state.slotActors[t.id] = new Set();
  }
  return state;
}

// Consolidation: empty out nearly-unused evenings by moving their scenes into
// already-active slots, never downgrading attendance or breaking a hard rule.
// Fewer active nights means dark nights the cast gets back.
function consolidatePass(project, av, placements, settings) {
  const scenesById = indexBy(project.scenes);
  const slotsById = indexBy(project.slots);

  const usage = () => {
    const u = {};
    for (const t of project.slots) u[t.id] = 0;
    for (const p of placements) u[p.slotId] += scenesById[p.sceneId].minutes || 15;
    return u;
  };
  const dayCount = () => {
    const d = {};
    for (const p of placements) {
      const k = p.sceneId + '|' + slotsById[p.slotId].date;
      d[k] = (d[k] || 0) + 1;
    }
    return d;
  };

  for (let round = 0; round < 3; round++) {
    let moved = false;
    const u = usage();
    // Sources: active slots, emptiest first.
    const sources = project.slots.filter((t) => u[t.id] > 0)
      .sort((a, b) => u[a.id] - u[b.id] || a.id.localeCompare(b.id));
    for (const src of sources) {
      const here = placements.filter((p) => p.slotId === src.id);
      if (!here.length) continue;
      // Only a full drain frees the evening; a partial move saves nobody a trip.
      const tu = { ...u };                 // tentative slot usage
      const dc = dayCount();               // tentative scene-per-day counts
      const plan = [];
      let ok = true;
      for (const p of here) {
        const scene = scenesById[p.sceneId];
        const minutes = scene.minutes || 15;
        const target = project.slots
          .filter((t) => t.id !== src.id && u[t.id] > 0)
          .filter((t) => tu[t.id] + minutes <= slotDuration(t))
          .filter((t) => av[scene.id][t.id].ratio >= p.attendance)
          .filter((t) => {
            if (t.date === src.date) return false; // would not free the evening for these actors anyway
            return (dc[p.sceneId + '|' + t.date] || 0) < settings.maxSameScenePerDay;
          })
          .sort((a, b) => tu[b.id] - tu[a.id] || a.id.localeCompare(b.id))[0];
        if (!target) { ok = false; break; }
        plan.push([p, target]);
        tu[target.id] += minutes;
        dc[p.sceneId + '|' + target.date] = (dc[p.sceneId + '|' + target.date] || 0) + 1;
        dc[p.sceneId + '|' + src.date] -= 1;
      }
      if (ok && plan.length) {
        for (const [p, t] of plan) {
          p.slotId = t.id;
          const cell = av[p.sceneId][t.id];
          p.attendance = cell.ratio;
          p.missing = cell.missing.slice();
          p.incomplete = cell.ratio < 1;
          u[t.id] += scenesById[p.sceneId].minutes || 15;
          u[src.id] -= scenesById[p.sceneId].minutes || 15;
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
  return placements;
}

export function solve(project, options = {}) {
  const settings = { ...DEFAULT_SETTINGS, ...(project.settings || {}), ...options };
  const av = buildAvailability(project);

  // Pass 1: full-cast placements only.
  const state = freshState(project, 1.0);
  const placements = greedyPass(project, av, state, settings);

  // Pass 2: scenes still short on reps may rehearse with someone on book,
  // down to the fallback attendance floor. Marked, never silent.
  if (settings.allowIncomplete) {
    state.minAttendance = Math.min(1, Math.max(0, settings.fallbackAttendance));
    const extra = greedyPass(project, av, state, settings);
    for (const p of extra) p.incomplete = p.attendance < 1;
    placements.push(...extra);
  }

  // Pass 3: drain nearly-empty evenings into busy ones; the difference comes
  // back to the cast as dark nights.
  consolidatePass(project, av, placements, settings);

  const schedule = buildSchedule(project, placements);
  const coverage = buildCoverage(project, placements);
  const feasibility = feasibilityReport(project, av);
  const stats = buildStats(project, schedule, coverage);

  return { placements, schedule, coverage, feasibility, stats };
}

// ---------- within-slot ordering (idle minimization) ----------

// Total idle minutes across actors for a given scene order in one slot.
export function idleMinutes(order, sceneActorsById) {
  // Compute each actor's first/last block and active minutes.
  const span = {}; // actorId -> {first, last, active}
  let t = 0;
  for (const item of order) {
    const dur = item.minutes;
    for (const a of sceneActorsById[item.sceneId]) {
      if (!span[a]) span[a] = { first: t, last: t + dur, active: 0 };
      span[a].first = Math.min(span[a].first, t);
      span[a].last = Math.max(span[a].last, t + dur);
      span[a].active += dur;
    }
    t += dur;
  }
  let idle = 0;
  for (const a of Object.keys(span)) idle += (span[a].last - span[a].first) - span[a].active;
  return idle;
}

function permutations(arr) {
  if (arr.length <= 1) return [arr];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const rest = arr.slice(0, i).concat(arr.slice(i + 1));
    for (const p of permutations(rest)) out.push([arr[i], ...p]);
  }
  return out;
}

// Choose the scene order minimizing total actor idle. Brute force when small,
// greedy similarity chain + 2-opt otherwise.
export function orderScenes(items, sceneActorsById) {
  if (items.length <= 1) return items.slice();
  if (items.length <= 7) {
    let best = null, bestIdle = Infinity;
    for (const p of permutations(items)) {
      const idle = idleMinutes(p, sceneActorsById);
      if (idle < bestIdle) { bestIdle = idle; best = p; }
    }
    return best;
  }
  // Greedy: start with the largest cast, then chain by overlap.
  const remaining = items.slice().sort((a, b) =>
    sceneActorsById[b.sceneId].length - sceneActorsById[a.sceneId].length || a.sceneId.localeCompare(b.sceneId));
  const order = [remaining.shift()];
  while (remaining.length) {
    const lastActors = new Set(sceneActorsById[order[order.length - 1].sceneId]);
    let bestI = 0, bestOv = -1;
    for (let i = 0; i < remaining.length; i++) {
      let ov = 0;
      for (const a of sceneActorsById[remaining[i].sceneId]) if (lastActors.has(a)) ov++;
      if (ov > bestOv) { bestOv = ov; bestI = i; }
    }
    order.push(remaining.splice(bestI, 1)[0]);
  }
  // 2-opt improvement
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 0; i < order.length - 1; i++) {
      for (let j = i + 1; j < order.length; j++) {
        const trial = order.slice();
        const seg = trial.splice(i, j - i + 1).reverse();
        trial.splice(i, 0, ...seg);
        if (idleMinutes(trial, sceneActorsById) < idleMinutes(order, sceneActorsById)) {
          order.splice(0, order.length, ...trial);
          improved = true;
        }
      }
    }
  }
  return order;
}

// ---------- schedule assembly ----------

export function buildSchedule(project, placements) {
  const scenesById = indexBy(project.scenes);
  const actorsById = indexBy(project.actors);
  const sceneActorsById = {};
  for (const s of project.scenes) sceneActorsById[s.id] = sceneActorIds(s, project.roles);

  const slots = (project.slots || []).slice().sort((a, b) =>
    (a.date + a.start).localeCompare(b.date + b.start));

  const out = [];
  for (const slot of slots) {
    const here = placements.filter((p) => p.slotId === slot.id);
    if (!here.length) { out.push({ slot, items: [], calls: [], idle: 0, idleNaive: 0 }); continue; }

    const items = here.map((p) => ({
      sceneId: p.sceneId,
      minutes: scenesById[p.sceneId].minutes || 15,
      attendance: p.attendance,
      missing: p.missing,
      incomplete: !!p.incomplete,
    }));

    const naive = idleMinutes(items, sceneActorsById);
    const ordered = orderScenes(items, sceneActorsById);
    const idle = idleMinutes(ordered, sceneActorsById);

    // Assign clock times.
    const base = hmToMin(slot.start) || 0;
    let t = base;
    for (const item of ordered) {
      item.startMin = t; item.endMin = t + item.minutes;
      item.start = minToHm(t); item.end = minToHm(t + item.minutes);
      item.label = scenesById[item.sceneId].label;
      item.actorIds = sceneActorsById[item.sceneId].slice();
      item.actors = sceneActorsById[item.sceneId].map((a) => (actorsById[a] || {}).name || a);
      item.missingNames = item.missing.map((a) => (actorsById[a] || {}).name || a);
      t += item.minutes;
    }

    // Per-actor call window.
    const windows = {};
    for (const item of ordered) {
      for (const a of sceneActorsById[item.sceneId]) {
        if (item.missing.includes(a)) continue; // not called: they are absent
        if (!windows[a]) windows[a] = { first: item.startMin, last: item.endMin, active: 0 };
        windows[a].first = Math.min(windows[a].first, item.startMin);
        windows[a].last = Math.max(windows[a].last, item.endMin);
        windows[a].active += item.minutes;
      }
    }
    const calls = Object.entries(windows).map(([actorId, w]) => ({
      actorId,
      name: (actorsById[actorId] || {}).name || actorId,
      call: minToHm(w.first), release: minToHm(w.last),
      callMin: w.first, releaseMin: w.last,
      idle: (w.last - w.first) - w.active,
    })).sort((a, b) => a.callMin - b.callMin || a.name.localeCompare(b.name));

    out.push({ slot, items: ordered, calls, idle, idleNaive: naive });
  }
  return out;
}

export function buildCoverage(project, placements) {
  const out = [];
  for (const scene of project.scenes || []) {
    const here = placements.filter((p) => p.sceneId === scene.id);
    const full = here.filter((p) => p.attendance === 1).length;
    const partial = here.length - full;
    out.push({
      sceneId: scene.id, label: scene.label, priority: scene.priority || 2,
      needed: scene.reps || 1, placed: here.length, full, partial,
      met: here.length >= (scene.reps || 1),
    });
  }
  return out;
}

export function buildStats(project, schedule, coverage) {
  let placements = 0, fullPlacements = 0, idle = 0, idleNaive = 0, usedMinutes = 0, calls = 0;
  for (const day of schedule) {
    placements += day.items.length;
    fullPlacements += day.items.filter((i) => !i.incomplete).length;
    idle += day.idle; idleNaive += day.idleNaive;
    usedMinutes += day.items.reduce((s, i) => s + i.minutes, 0);
    calls += day.calls.length;
  }
  const totalMinutes = (project.slots || []).reduce((s, t) => s + slotDuration(t), 0);
  const scenesMet = coverage.filter((c) => c.met).length;
  const darkNights = schedule.filter((d) => d.items.length === 0).map((d) => d.slot.date);
  return {
    darkNights,
    placements, fullPlacements,
    fullPct: placements ? Math.round((fullPlacements / placements) * 100) : 0,
    idleSaved: Math.max(0, idleNaive - idle), idle,
    usedMinutes, totalMinutes,
    utilizationPct: totalMinutes ? Math.round((usedMinutes / totalMinutes) * 100) : 0,
    scenesMet, scenesTotal: coverage.length, calls,
  };
}
