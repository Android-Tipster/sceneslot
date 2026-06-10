// SceneSlot test suite. Run: node test/run.mjs
import {
  hmToMin, minToHm, slotDuration, daysBetween, sceneActorIds, buildAvailability,
  feasibilityReport, solve, idleMinutes, orderScenes, buildSchedule, buildCoverage,
} from '../js/engine.js';
import {
  parseTable, normalizeDate, normalizeTime, parseScenes, parseCast, parseSlots,
  parseConflictMatrix, makeIdFactory,
} from '../js/parse.js';
import { mintKey, verifyKey, normalizeKey } from '../js/license.js';
import { buildIcs, actorEvents } from '../js/ics.js';
import { DEMO_PROJECT } from '../js/samples.js';

let passed = 0, failed = 0;
function ok(cond, msg) {
  if (cond) { passed++; }
  else { failed++; console.error('  FAIL:', msg); }
}
function eq(a, b, msg) {
  const sa = JSON.stringify(a), sb = JSON.stringify(b);
  if (sa === sb) { passed++; }
  else { failed++; console.error(`  FAIL: ${msg}\n    got:    ${sa}\n    wanted: ${sb}`); }
}

// ---------- time helpers ----------
eq(hmToMin('19:30'), 1170, 'hmToMin basic');
eq(hmToMin('7:05'), 425, 'hmToMin single digit hour');
eq(hmToMin('24:00'), null, 'hmToMin rejects 24:00');
eq(minToHm(1170), '19:30', 'minToHm roundtrip');
eq(slotDuration({ start: '18:30', end: '21:30' }), 180, 'slotDuration 3h');
eq(daysBetween('2026-06-15', '2026-06-18'), 3, 'daysBetween');
eq(daysBetween('2026-06-18', '2026-06-15'), 3, 'daysBetween abs');

// ---------- fixture: tiny hand-checkable show ----------
const TINY = {
  actors: [{ id: 'A', name: 'Alice' }, { id: 'B', name: 'Bob' }, { id: 'C', name: 'Cara' }],
  roles: [
    { id: 'r1', name: 'Hero', actorId: 'A' },
    { id: 'r2', name: 'Villain', actorId: 'B' },
    { id: 'r3', name: 'Bard', actorId: 'C' },
    { id: 'r4', name: 'Hero Double', actorId: 'A' },
  ],
  scenes: [
    { id: 's1', label: 'Duet', roleIds: ['r1', 'r2'], minutes: 60, reps: 1, priority: 3 },
    { id: 's2', label: 'Solo', roleIds: ['r3'], minutes: 60, reps: 2, priority: 2 },
    { id: 's3', label: 'Trio', roleIds: ['r1', 'r2', 'r3', 'r4'], minutes: 60, reps: 1, priority: 2 },
  ],
  slots: [
    { id: 't1', date: '2026-06-01', start: '18:00', end: '20:00' },
    { id: 't2', date: '2026-06-02', start: '18:00', end: '20:00' },
    { id: 't3', date: '2026-06-03', start: '18:00', end: '19:00' },
  ],
  conflicts: [{ actorId: 'A', slotId: 't2' }, { actorId: 'C', slotId: 't1' }],
  settings: {},
};

// sceneActorIds dedups double-cast roles
eq(sceneActorIds(TINY.scenes[2], TINY.roles), ['A', 'B', 'C'], 'sceneActorIds dedups doubles');

// availability
const av = buildAvailability(TINY);
eq(av.s1.t1.ratio, 1, 'Duet full at t1');
eq(av.s1.t2.missing, ['A'], 'Duet missing Alice at t2');
eq(av.s2.t1.ratio, 0, 'Solo empty at t1');
ok(Math.abs(av.s3.t2.ratio - 2 / 3) < 1e-9, 'Trio 2/3 at t2');

// ---------- solver hard rules ----------
const res = solve(TINY);
const place = (sid) => res.placements.filter((p) => p.sceneId === sid);
eq(place('s1').map((p) => p.slotId), ['t1'], 'Duet placed in t1');
eq(place('s3').map((p) => p.slotId), ['t3'], 'Trio placed in its only full slot t3');
eq(place('s2').map((p) => p.slotId), ['t2'], 'Solo placed once in t2 (t3 has no capacity left)');
ok(res.placements.every((p) => p.attendance === 1), 'no incomplete placements possible here');
const covS2 = res.coverage.find((c) => c.sceneId === 's2');
eq([covS2.placed, covS2.needed, covS2.met], [1, 2, false], 'Solo coverage 1 of 2, unmet');

// determinism
ok(JSON.stringify(solve(TINY)) === JSON.stringify(solve(TINY)), 'solver is deterministic');

// capacity: total placed minutes per slot never exceed duration
for (const day of res.schedule) {
  const used = day.items.reduce((s, i) => s + i.minutes, 0);
  ok(used <= slotDuration(day.slot), `slot ${day.slot.id} within capacity`);
}

// never place a same scene twice on one date
{
  const seen = new Set();
  let dup = false;
  for (const p of res.placements) {
    const slot = TINY.slots.find((t) => t.id === p.slotId);
    const k = p.sceneId + '|' + slot.date;
    if (seen.has(k)) dup = true;
    seen.add(k);
  }
  ok(!dup, 'maxSameScenePerDay respected');
}

// allowIncomplete=false leaves unmet reps rather than placing partial casts
{
  const strict = solve(TINY, { allowIncomplete: false });
  ok(strict.placements.every((p) => p.attendance === 1), 'strict mode: only full-cast placements');
}

// fallback floor respected: with low floor, Solo CAN'T appear at t1 (ratio 0)
{
  const loose = solve(TINY, { fallbackAttendance: 0.5 });
  ok(!loose.placements.some((p) => p.sceneId === 's2' && p.slotId === 't1'),
    'fallback floor still blocks 0% attendance');
}

// hard conflict rule: a required actor with a conflict is never silently called
{
  for (const day of solve(TINY).schedule) {
    for (const item of day.items) {
      for (const a of item.missing) {
        ok(TINY.conflicts.some((c) => c.actorId === a &&
          c.slotId === day.slot.id), 'missing actors are exactly the conflicted ones');
      }
    }
  }
}

// ---------- feasibility ----------
{
  const NEVER = {
    ...TINY,
    conflicts: [
      { actorId: 'A', slotId: 't1' }, { actorId: 'A', slotId: 't3' },
      { actorId: 'B', slotId: 't2' },
    ],
  };
  const rep = feasibilityReport(NEVER);
  const duet = rep.sceneAlerts.find((a) => a.sceneId === 's1');
  ok(duet && duet.level === 'never', 'Duet flagged never');
  eq(duet.why.kind, 'pair', 'Duet blocked by a pair');
  ok(duet.why.text.includes('Alice') && duet.why.text.includes('Bob'), 'pair names in explanation');
}
{
  const OUT = {
    ...TINY,
    conflicts: [
      { actorId: 'C', slotId: 't1' }, { actorId: 'C', slotId: 't2' }, { actorId: 'C', slotId: 't3' },
    ],
  };
  const rep = feasibilityReport(OUT);
  const solo = rep.sceneAlerts.find((a) => a.sceneId === 's2');
  eq(solo.why.kind, 'always-out', 'Cara always out detected');
  ok(rep.blockers.length > 0 && rep.blockers[0].name === 'Cara', 'Cara is top blocker');
}
{
  const rep = feasibilityReport({ ...TINY, roles: TINY.roles.concat([{ id: 'r9', name: 'Ghost', actorId: null }]) });
  eq(rep.uncastRoles.map((r) => r.name), ['Ghost'], 'uncast roles surfaced');
}

// ---------- idle ordering ----------
{
  const sceneActors = { x: ['A'], y: ['B'], z: ['A'] };
  const items = [
    { sceneId: 'x', minutes: 30 }, { sceneId: 'y', minutes: 30 }, { sceneId: 'z', minutes: 30 },
  ];
  eq(idleMinutes(items, sceneActors), 30, 'idle computed: Alice waits through Bob');
  const best = orderScenes(items, sceneActors);
  eq(idleMinutes(best, sceneActors), 0, 'ordering removes the idle gap');
}
{
  // 9 scenes forces the greedy+2-opt path (no brute force)
  const sa = {};
  const items = [];
  for (let i = 0; i < 9; i++) {
    sa['s' + i] = i < 5 ? ['P', 'Q'] : ['R'];
    items.push({ sceneId: 's' + i, minutes: 10 });
  }
  // interleave badly
  const shuffled = [items[0], items[5], items[1], items[6], items[2], items[7], items[3], items[8], items[4]];
  const best = orderScenes(shuffled, sa);
  eq(idleMinutes(best, sa), 0, '2-opt path groups shared casts');
}

// ---------- consolidation ----------
{
  const TWO = {
    actors: [{ id: 'A', name: 'Al' }, { id: 'B', name: 'Bea' }],
    roles: [{ id: 'r1', name: 'One', actorId: 'A' }, { id: 'r2', name: 'Two', actorId: 'B' }],
    scenes: [
      { id: 'x', label: 'X', roleIds: ['r1'], minutes: 60, reps: 1, priority: 2 },
      { id: 'y', label: 'Y', roleIds: ['r2'], minutes: 60, reps: 1, priority: 2 },
    ],
    slots: [
      { id: 't1', date: '2026-06-01', start: '18:00', end: '21:00' },
      { id: 't2', date: '2026-06-02', start: '18:00', end: '21:00' },
    ],
    conflicts: [],
    settings: {},
  };
  const out = solve(TWO);
  const usedSlots = new Set(out.placements.map((p) => p.slotId));
  eq(usedSlots.size, 1, 'consolidation drains the second evening');
  eq(out.stats.darkNights.length, 1, 'one dark night reported');
}
{
  const out = solve(DEMO_PROJECT);
  ok(out.stats.darkNights.length >= 4, 'demo: consolidation finds several dark nights');
  // consolidation must never downgrade attendance below the fallback floor
  ok(out.placements.every((p) => p.attendance >= 0.75 || p.attendance === 1),
    'demo: no placement below the attendance floor');
}

// schedule call windows
{
  const sched = buildSchedule(TINY, [{ sceneId: 's1', slotId: 't1', attendance: 1, missing: [] }]);
  const day = sched.find((d) => d.slot.id === 't1');
  const alice = day.calls.find((c) => c.name === 'Alice');
  eq([alice.call, alice.release, alice.idle], ['18:00', '19:00', 0], 'call window for Alice');
  ok(!day.calls.some((c) => c.name === 'Cara'), 'Cara not called to a scene she is not in');
}

// ---------- parse ----------
eq(parseTable('a,b\n"x,y",z'), [['a', 'b'], ['x,y', 'z']], 'CSV quoted comma');
eq(parseTable('a\tb\r\nc\td'), [['a', 'b'], ['c', 'd']], 'TSV CRLF');
eq(parseTable('a,"He said ""hi""",c'), [['a', 'He said "hi"', 'c']], 'escaped quotes');
eq(normalizeDate('2026-06-15'), '2026-06-15', 'iso date');
eq(normalizeDate('6/15/2026'), '2026-06-15', 'us date');
eq(normalizeDate('6/15/26'), '2026-06-15', 'short year');
eq(normalizeDate('6/15', 2026), '2026-06-15', 'no year uses default');
eq(normalizeDate('June 15, 2026'), '2026-06-15', 'month name');
eq(normalizeDate('Mon 6/15', 2026), '2026-06-15', 'weekday prefix stripped');
eq(normalizeDate('garbage'), null, 'bad date null');
eq(normalizeTime('7pm'), '19:00', '7pm');
eq(normalizeTime('7:30 PM'), '19:30', '7:30 PM');
eq(normalizeTime('19:00'), '19:00', '24h');
eq(normalizeTime('12am'), '00:00', 'midnight');
eq(normalizeTime('12pm'), '12:00', 'noon');

{
  const { scenes, errors } = parseScenes('Scene\tCharacters\tMinutes\tReps\tPriority\n1.1 Opening\tStella, Victor\t20\t2\thigh\n1.2\tJune\t\t\t');
  eq(errors, [], 'scenes parse clean');
  eq(scenes[0], { label: '1.1 Opening', roleNames: ['Stella', 'Victor'], minutes: 20, reps: 2, priority: 3 }, 'scene row parsed');
  eq([scenes[1].minutes, scenes[1].reps, scenes[1].priority], [15, 1, 2], 'scene defaults');
}
{
  const { pairs } = parseCast('Role\tActor\nStella\tEmma Hart\nVictor\tLeo Vance');
  eq(pairs, [{ roleName: 'Stella', actorName: 'Emma Hart' }, { roleName: 'Victor', actorName: 'Leo Vance' }], 'cast parsed');
}
{
  const { slots, errors } = parseSlots('Date\tStart\tEnd\n6/15\t6:30pm\t9:30pm\nbadrow\t\t', 2026);
  eq(slots, [{ date: '2026-06-15', start: '18:30', end: '21:30', label: '' }], 'slot parsed');
  eq(errors.length, 1, 'bad slot row reported');
}
{
  const slots = [
    { id: 't1', date: '2026-06-15', start: '18:30', end: '21:30', label: '' },
    { id: 't2', date: '2026-06-17', start: '18:30', end: '21:30', label: '' },
  ];
  const actors = [{ id: 'a1', name: 'Emma Hart' }, { id: 'a2', name: 'Leo Vance' }];
  const grid = 'Actor\t6/15\t6/17\nEmma Hart\tX\t\nHart, Emma\t\t\nLeo Vance\tok\tout of town';
  const { entries, errors } = parseConflictMatrix(grid, slots, actors, 2026);
  ok(entries.some((e) => e.actorId === 'a1' && e.slotId === 't1'), 'X marks conflict');
  ok(!entries.some((e) => e.actorId === 'a1' && e.slotId === 't2'), 'blank means available');
  ok(!entries.some((e) => e.actorId === 'a2' && e.slotId === 't1'), 'ok means available');
  ok(entries.some((e) => e.actorId === 'a2' && e.slotId === 't2' && e.note === 'out of town'), 'note kept');
  ok(errors.length === 0, 'Last, First matched without error');
}
{
  const idf = makeIdFactory(['a1']);
  eq(idf('a'), 'a2', 'id factory skips used');
  eq(idf('a'), 'a3', 'id factory increments');
}

// ---------- license ----------
{
  const k = mintKey('order-0001');
  ok(/^SCENESLOT-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(k), 'key format');
  ok(verifyKey(k), 'minted key verifies');
  ok(verifyKey(k.toLowerCase().replace(/-/g, ' ')), 'verification is forgiving about formatting');
  ok(!verifyKey(k.slice(0, -1) + (k.endsWith('A') ? 'B' : 'A')), 'tampered key fails');
  ok(!verifyKey('SCENESLOT-AAAA-BBBB-CCCC'), 'random key fails');
  ok(normalizeKey('o-i-l') === '011', 'O/I/L normalize to 0/1/1');
  const k2 = mintKey('order-0002');
  ok(k !== k2 && verifyKey(k2), 'distinct seeds give distinct valid keys');
}

// ---------- ics ----------
{
  const res2 = solve(TINY);
  const events = actorEvents(res2.schedule, 'A', 'Tiny Show');
  ok(events.length >= 1, 'Alice has at least one call');
  const ics = buildIcs('Tiny Show: Alice', events);
  ok(ics.startsWith('BEGIN:VCALENDAR'), 'ics begins');
  ok(ics.includes('BEGIN:VEVENT') && ics.includes('END:VCALENDAR'), 'ics structure');
  ok(ics.includes('DTSTART:20260601T180000'), 'ics local datetime');
  ok(!events.some((e) => e.date === '2026-06-02'), 'Alice not exported on her conflict day');
  ok(ics.split('\r\n').every((l) => l.length <= 75), 'ics lines folded to 75 octets');
}

// ---------- demo project end-to-end ----------
{
  const rep = feasibilityReport(DEMO_PROJECT);
  const nevers = rep.sceneAlerts.filter((a) => a.level === 'never');
  eq(nevers.length, 1, 'demo: exactly one never scene');
  eq(nevers[0].sceneId, 's13', 'demo: the Quiet Scene is the never');
  eq(nevers[0].why.kind, 'pair', 'demo: blocked by a pair');
  ok(nevers[0].why.text.includes('Grace Holt') && nevers[0].why.text.includes('Jake Soto'),
    'demo: Grace and Jake named');
  // every scene containing both Victor (Leo) and June (Maya) is tight: the two
  // are co-available only on the final slot
  const tights = rep.sceneAlerts.filter((a) => a.level === 'tight').map((a) => a.sceneId).sort();
  eq(tights, ['s1', 's10', 's12', 's14', 's7', 's9'].sort(), 'demo: company numbers and Victor/June scenes are tight');

  const out = solve(DEMO_PROJECT);
  ok(out.stats.placements > 15, 'demo: a real schedule comes out');
  ok(out.stats.fullPct >= 70, 'demo: most placements are full-cast');
  ok(out.placements.every((p) => p.attendance === 1 || p.incomplete),
    'demo: every partial placement is flagged incomplete');
  // each tight scene has at most 1 full-cast placement and it is t10
  for (const sid of ['s1', 's7', 's9', 's10', 's12', 's14']) {
    const fulls = out.placements.filter((p) => p.sceneId === sid && p.attendance === 1);
    ok(fulls.length <= 1, `demo: ${sid} cannot have two full reps`);
    if (fulls.length === 1) eq(fulls[0].slotId, 't10', `demo: ${sid} full rep lands on Jul 6`);
  }
  // s13 never has a full placement
  ok(out.placements.filter((p) => p.sceneId === 's13' && p.attendance === 1).length === 0,
    'demo: never scene gets no full-cast slot');
  // capacity safety across all slots
  for (const day of out.schedule) {
    const used = day.items.reduce((s, i) => s + i.minutes, 0);
    ok(used <= slotDuration(day.slot), `demo: ${day.slot.id} within capacity`);
  }
  // no actor is ever called on a conflict day as "present"
  const conf = new Set(DEMO_PROJECT.conflicts.map((c) => c.actorId + '|' + c.slotId));
  for (const day of out.schedule) {
    for (const call of day.calls) {
      ok(!conf.has(call.actorId + '|' + day.slot.id), `demo: ${call.name} never called into a conflict`);
    }
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
