import { describe, expect, it } from 'vitest';
import type { Node, Occurrence } from '../domain/types';
import { dayItems, laterGroups } from './day';
import { heapItems, stackDays } from './derive';
import { importId, importReply, planImport, readDay, readTaskLine, readTaskList } from './task-import';

const NOW = new Date('2026-12-30T23:50:00.000Z');
const opts = { now: NOW, source: 'app' as const, timeZone: 'America/Denver' };
const none = { nodes: [] as Node[], occurrences: [] as Occurrence[] };

/** The shared list as Google Docs pastes it: headings and lines, with or without bullets. */
const LIST = `Shared to-do list
One list for Skyler and all the agents.
To do, high priority
Hyphi: order the Stem parts from the AliExpress cart. Due Jan 4, 2027. From Claude, Stems.
To do, medium priority
* Hyphi: write the assembly steps for GlowFlora Home (now called Hyphi Planter). From August.
* Way High Radio: secure (SSL) stream. The stream server has to be reachable again first. From April.
Hyphi: print the 0.4 mm dot test. From Claude.
To do, low priority
• Bus: fix the door. From August.
Someday
- Tincture labels and stamp pad. From August.
Waiting
* Pianos For Humanity: customer database. On hold until Jay replies.
Ideas and materials
* Infinity mirror glass: a cool material to look into. Not a task.
Done
Nothing yet.
How to use this list
* Add a line under the right heading. Start it with the project name.`;

describe('reading a list', () => {
  it('takes only what stands under a priority, with project, due date and where it came from', () => {
    expect(readTaskList(LIST)).toEqual([
      { title: 'Order the Stem parts from the AliExpress cart', project: 'Hyphi', priority: 'high', due: '2027-01-04', notes: 'From Claude, Stems.', minutes: null },
      { title: 'Write the assembly steps for GlowFlora Home (now called Hyphi Planter)', project: 'Hyphi', priority: 'medium', due: null, notes: 'From August.', minutes: null },
      { title: 'Secure (SSL) stream', project: 'Way High Radio', priority: 'medium', due: null, notes: 'The stream server has to be reachable again first. From April.', minutes: null },
      { title: 'Print the 0.4 mm dot test', project: 'Hyphi', priority: 'medium', due: null, notes: 'From Claude.', minutes: null },
      { title: 'Fix the door', project: 'Bus', priority: 'low', due: null, notes: 'From August.', minutes: null },
      { title: 'Tincture labels and stamp pad', project: null, priority: 'someday', due: null, notes: 'From August.', minutes: null },
    ]);
  });
  it('takes every line of a list with no headings', () => {
    expect(readTaskList('1. buy milk\n[ ] call Mom 15 min\n\n- Bus: fix the door').map((i) => [i.title, i.project, i.minutes, i.priority])).toEqual([
      ['Buy milk', null, null, null], ['Call Mom', null, 15, null], ['Fix the door', 'Bus', null, null],
    ]);
  });
  it('leaves a link or a clock time alone', () => {
    expect(readTaskLine('https://example.com/a')).toMatchObject({ title: 'Https://example.com/a', project: null });
    expect(readTaskLine('')).toBeNull();
  });
  it('knows a real day from a made-up one', () => {
    expect(readDay('Feb 1, 2027')).toBe('2027-02-01');
    expect(readDay('2027-02-30')).toBeNull();
    expect(readDay('soon')).toBeNull();
  });
});

describe('importing', () => {
  const items = readTaskList(LIST);
  const first = planImport(items, none, opts);

  it('puts nothing on today: it waits in Later, a due date on its own day', () => {
    expect(first.nodes).toHaveLength(6);
    expect(dayItems(first.nodes, first.occurrences, NOW, opts)).toEqual([]);
    const later = laterGroups(heapItems(first.nodes, first.occurrences));
    expect(later.map((g) => [g.someday ? 'someday' : g.project, g.items.length])).toEqual([['Bus', 1], ['Hyphi', 2], ['Way High Radio', 1], ['someday', 1]]);
    expect(stackDays(first.nodes, first.occurrences, NOW, 7, opts).find((d) => d.key === '2027-01-04')!.items.map((i) => i.title)).toEqual(['Order the Stem parts from the AliExpress cart']);
  });
  it('adds nothing the second time, on this device or another', () => {
    const again = planImport(items, first, { ...opts, now: new Date(NOW.getTime() + 86_400_000) });
    expect(again).toEqual({ nodes: [], occurrences: [], skipped: 6 });
    expect(planImport(items, none, opts).nodes.map((n) => n.id)).toEqual(first.nodes.map((n) => n.id));
  });
  it('does not bring back what was deleted, but does after the import was undone', () => {
    const [gone] = first.nodes;
    const left = { nodes: first.nodes.filter((n) => n !== gone), occurrences: first.occurrences };
    expect(planImport(items, left, opts).nodes).toEqual([]);
    const undone: Occurrence[] = first.occurrences.map((o) => ({ id: `u_${o.id}`, nodeId: o.nodeId, type: 'undone', at: o.at, source: 'app', undoes: o.id }));
    expect(planImport(items, { nodes: [], occurrences: [...first.occurrences, ...undone] }, opts).nodes).toHaveLength(6);
  });
  it('skips a task that is there under the same words, unless the projects differ', () => {
    const mine: Node = { id: 'x', kind: 'commitment', title: 'fix the door!', category: null, private: false, slog: false, quiet: false, createdAt: '', updatedAt: '' };
    expect(planImport([{ title: 'Fix the door', project: 'Bus' }], { nodes: [mine], occurrences: [] }, opts).skipped).toBe(1);
    expect(planImport([{ title: 'Fix the door', project: 'Bus' }], { nodes: [{ ...mine, category: 'House' }], occurrences: [] }, opts).nodes).toHaveLength(1);
    expect(planImport([{ title: 'Buy milk' }, { title: 'buy  milk.' }], none, opts)).toMatchObject({ skipped: 1, nodes: [{ title: 'Buy milk' }] });
  });
  it('goes by the key when there is one', () => {
    expect(importId({ title: 'a', key: 'claude:1' })).toBe(importId({ title: 'b', project: 'p', key: 'claude:1' }));
    expect(importId({ title: 'a', project: 'p' })).not.toBe(importId({ title: 'a', project: 'q' }));
  });
  it('says what happened', () => {
    expect([importReply(12, 0), importReply(3, 1), importReply(0, 4), importReply(0, 0)]).toEqual(['Added 12.', 'Added 3. 1 was here already.', 'Nothing new. 4 were here already.', 'There were no tasks in that.']);
  });
});
