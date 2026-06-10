// SceneSlot ics — per-actor calendar export. Each actor gets a .ics holding
// only their calls (call time to release time), so "when am I called?" stops
// being a question the stage manager answers forty times a week.

function icsEscape(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

function dtLocal(date, hm) {
  return date.replace(/-/g, '') + 'T' + hm.replace(':', '') + '00';
}

function foldLine(line) {
  // RFC 5545: lines max 75 octets, continuation lines start with a space.
  const out = [];
  while (line.length > 73) {
    out.push(line.slice(0, 73));
    line = ' ' + line.slice(73);
  }
  out.push(line);
  return out.join('\r\n');
}

// events: [{ date, start, end, summary, description, location }]
export function buildIcs(calName, events) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SceneSlot//Rehearsal Schedule//EN',
    'CALSCALE:GREGORIAN',
    foldLine('X-WR-CALNAME:' + icsEscape(calName)),
  ];
  let n = 0;
  for (const ev of events) {
    n++;
    lines.push(
      'BEGIN:VEVENT',
      `UID:sceneslot-${ev.date}-${ev.start.replace(':', '')}-${n}@sceneslot`,
      `DTSTAMP:${dtLocal(ev.date, ev.start)}`,
      `DTSTART:${dtLocal(ev.date, ev.start)}`,
      `DTEND:${dtLocal(ev.date, ev.end)}`,
      foldLine('SUMMARY:' + icsEscape(ev.summary)),
    );
    if (ev.description) lines.push(foldLine('DESCRIPTION:' + icsEscape(ev.description)));
    if (ev.location) lines.push(foldLine('LOCATION:' + icsEscape(ev.location)));
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

// Build the per-actor event list from an engine schedule.
export function actorEvents(schedule, actorId, showName) {
  const events = [];
  for (const day of schedule) {
    const call = day.calls.find((c) => c.actorId === actorId);
    if (!call) continue;
    const scenes = day.items
      .filter((i) => i.actorIds.includes(actorId) && !i.missing.includes(actorId))
      .map((i) => `${i.start} ${i.label}`);
    events.push({
      date: day.slot.date,
      start: call.call,
      end: call.release,
      summary: `${showName || 'Rehearsal'} — called ${call.call}`,
      description: 'Scenes:\n' + scenes.join('\n'),
      location: day.slot.label || '',
    });
  }
  return events;
}
