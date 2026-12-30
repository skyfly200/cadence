import { describe, expect, it } from 'vitest';
import { parseCapture } from '../domain';
import type { Commitment, Occurrence } from '../domain';
import { dayCalendar, dayItems, dayTotal, dropBefore, formatLength, laterGroups, namedDay, readLength, type DayItem } from './day';
import type { HeapItem } from './derive';

const TZ = 'America/Denver';
const NOW = new Date('2026-12-30T17:00:00.000Z'); // 10:00 in Denver
const opts = { timeZone: TZ };
const task = (id: string, over: Partial<Commitment> = {}): Commitment => ({
  id, kind: 'commitment', title: id, private: false, createdAt: '2026-12-28T10:00:00.000Z', updatedAt: '2026-12-28T10:00:00.000Z', slog: false, quiet: false, ...over,
});
let n = 0;
const occ = (nodeId: string, type: Occurrence['type'], at: string, extra: Partial<Occurrence> = {}): Occurrence => ({ id: `o${++n}`, nodeId, type, at, source: 'app', ...extra });
const item = (id: string, over: Partial<DayItem> = {}): DayItem => ({ id, title: id, minutes: 30, at: null, due: null, done: false, started: false, project: null, addedBy: null, ...over });

describe('formatLength', () => {
  it.each([[15, '15 min'], [60, '1 h'], [90, '1 h 30 min'], [0, '0 min']])('%i', (m, s) => expect(formatLength(m)).toBe(s));
});

describe('readLength', () => {
  it.each([
    ['print the calyx plate today 45 min', 'print the calyx plate today', 45],
    ['print the calyx plate 45 min today', 'print the calyx plate today', 45],
    ['assemble stems for 1 h 30 min', 'assemble stems', 90],
    ['assemble stems 1h30m', 'assemble stems', 90],
    ['solder boards 1.5 hours', 'solder boards', 90],
    ['20 min tidy the desk', 'tidy the desk', 20],
    ['call the shop 10 minutes tomorrow at 3pm', 'call the shop tomorrow at 3pm', 10],
  ])('reads "%s"', (text, clean, minutes) => expect(readLength(text)).toEqual({ text: clean, minutes }));

  it.each([
    'call mom in 2 hours', 'stretch every 30 min', 'order LED strip 5m', 'buy 3 h hinges', 'watch the 90 min film with Sam',
    'print the calyx plate', '45 min', 'rest within 20 min', 'boil 2 min',
  ])('leaves "%s" alone', (text) => expect(readLength(text)).toEqual({ text, minutes: null }));
});

describe('namedDay', () => {
  const day = (t: string) => namedDay(parseCapture(t, { now: NOW, timeZone: TZ }), TZ);
  it('a bare day plans the task for it', () => {
    expect(day('water plants today')).toBe('2026-12-30');
    expect(day('water plants tomorrow')).toBe('2026-12-31');
  });
  it('a clock time, a time of day or a "by" is not just a day', () => {
    for (const t of ['call the shop tomorrow at 3pm', 'send the form by Friday', 'call mom tonight', 'buy milk']) expect(day(t), t).toBeNull();
  });
});

describe('dayItems', () => {
  it('has today, what was left from before, and what is done, but not later days or parked things', () => {
    const nodes = [
      task('left', { plannedFor: '2026-12-28', dayOrder: 0 }), task('mine', { plannedFor: '2026-12-30', dayOrder: 1, durationMinutes: 45, category: 'Hyphi' }),
      task('friday', { plannedFor: '2027-01-01' }), task('parked', { plannedFor: '2026-12-30' }),
      task('done'), task('doneYesterday'), task('three', { fixedTime: '2026-12-30T22:00:00.000Z' }),
    ];
    const occs = [occ('parked', 'parked', '2026-12-30T16:00:00.000Z'), occ('done', 'done', '2026-12-30T16:00:00.000Z'), occ('doneYesterday', 'done', '2026-12-29T20:00:00.000Z'),
      occ('mine', 'started', '2026-12-30T16:30:00.000Z'), occ('left', 'captured', '2026-12-28T16:30:00.000Z', { source: 'claude' })];
    const got = dayItems(nodes, occs, NOW, opts);
    expect(got.map((i) => i.id).sort()).toEqual(['done', 'left', 'mine', 'three']);
    expect(got.at(-1)).toMatchObject({ id: 'done', done: true });
    expect(got.find((i) => i.id === 'mine')).toMatchObject({ minutes: 45, started: true, project: 'Hyphi', addedBy: null });
    expect(got.find((i) => i.id === 'left')).toMatchObject({ addedBy: 'Claude' });
    expect(got.find((i) => i.id === 'three')).toMatchObject({ at: '2026-12-30T22:00:00.000Z' });
  });
  it('shows a due time only when it is a clock time', () => {
    const got = dayItems([task('day', { deadline: '2026-12-31T06:59:00.000Z' }), task('five', { deadline: '2026-12-31T00:00:00.000Z' })], [], NOW, opts);
    expect(got.map((i) => [i.id, i.due])).toEqual([['five', '2026-12-31T00:00:00.000Z'], ['day', null]]);
  });
});

describe('dayTotal', () => {
  it('adds finished and open lengths, and counts open ones without a length', () => {
    expect(dayTotal([item('a', { minutes: 90 }), item('b', { minutes: 60, done: true }), item('c', { minutes: null }), item('d', { minutes: null, done: true })], 5))
      .toEqual({ planned: 150, over: 0, percent: 50, unset: 1 });
  });
  it('says how far over', () => expect(dayTotal([item('a', { minutes: 200 })], 3)).toMatchObject({ over: 20, percent: 100 }));
});

describe('dayCalendar', () => {
  const at = (h: string) => new Date(`2026-12-30T${h}:00-07:00`).toISOString();
  it('places events and timed tasks, side by side when they overlap', () => {
    const c = dayCalendar([{ summary: 'Call', start: at('10:00'), end: at('11:30') }, { summary: 'Lunch', start: at('12:00'), end: at('13:00') }],
      [item('stems', { at: at('11:00'), minutes: 60 }), item('untimed')], NOW, TZ);
    expect(c).toMatchObject({ firstHour: 8, lastHour: 18, allDay: [] });
    expect(c.blocks.map((b) => [b.title, b.kind, b.from, b.to, b.lane, b.lanes])).toEqual([
      ['Call', 'event', 10, 11.5, 0, 2], ['stems', 'task', 11, 12, 1, 2], ['Lunch', 'event', 12, 13, 0, 1],
    ]);
  });
  it('grows for early and late things, clips at midnight, and lists all-day events apart', () => {
    const c = dayCalendar([{ summary: 'Trip', start: null, end: null }, { summary: 'Early', start: at('06:30'), end: at('07:00') },
      { summary: 'Late', start: at('22:00'), end: '2026-12-31T09:00:00.000Z' }, { summary: 'Yesterday', start: '2026-12-29T20:00:00.000Z', end: '2026-12-30T07:00:00.000Z' }], [], NOW, TZ);
    expect(c.allDay).toEqual(['Trip']);
    expect(c.blocks.map((b) => [b.title, b.from, b.to])).toEqual([['Early', 6.5, 7], ['Late', 22, 24]]);
    expect([c.firstHour, c.lastHour]).toEqual([6, 24]);
  });
});

describe('laterGroups', () => {
  const h = (id: string, category: string | null): HeapItem => ({ id, title: id, kind: 'idea', at: '', category, minutes: null, backlog: false, blockedBy: [] });
  it('groups by project, the ones without last, and filters by title or project', () => {
    const heap = [h('x', null), h('stem', 'Hyphi'), h('bio', 'FRMS'), h('box', 'Hyphi')];
    expect(laterGroups(heap).map((g) => [g.project, g.items.map((i) => i.id)])).toEqual([['FRMS', ['bio']], ['Hyphi', ['stem', 'box']], [null, ['x']]]);
    expect(laterGroups(heap, 'hyphi').map((g) => g.project)).toEqual(['Hyphi']);
    expect(laterGroups(heap, 'BIO')[0]!.items).toHaveLength(1);
  });
});

describe('dropBefore', () => {
  const order = ['a', 'b', 'c'];
  it('takes the place of the one it lands on, from either side', () => {
    expect(dropBefore(order, 'c', 'a')).toBe('a');
    expect(dropBefore(order, 'a', 'b')).toBe('c');
    expect(dropBefore(order, 'a', 'c')).toBeNull();
  });
  it('sits before the target when it was not on the list', () => {
    expect(dropBefore(order, 'x', 'b')).toBe('b');
  });
});
