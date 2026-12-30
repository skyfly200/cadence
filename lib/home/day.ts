/**
 * The day screen: today's tasks with lengths, the total against the hours the user has, and the
 * calendar column beside them. Pure and framework-free, like derive.ts.
 */
import { dayKey, localParts, periodWindow } from '../domain';
import type { Commitment, Idea, Node, Occurrence, ParsedCapture, PeriodOptions } from '../domain';
import { nodeState, stackDays, type HeapItem } from './derive';

/** Lengths offered in the picker, in minutes. */
export const LENGTHS: readonly number[] = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240];
/** Hours for tasks in a full day, offered in the picker. */
export const DAY_HOURS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
export const DEFAULT_DAY_HOURS = 5;

/** 90 becomes "1 h 30 min". */
export function formatLength(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (!h) return `${rest} min`;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

const HOURS = '(\\d+(?:\\.\\d+)?)\\s*(?:hours?|hrs?|h)';
const MINS = '(\\d+)\\s*(?:minutes?|mins?|m)';
const LENGTH = `(?:${HOURS}(?:\\s*(?:and\\s+)?${MINS})?|(\\d+)\\s*(?:minutes?|mins?))`; // a bare "5m" is as likely metres
/** What may follow a length for it to still be one: the end, or a word that starts a date or time. */
const AFTER = '(?=\\s*(?:$|[,.;]?\\s+(?:today|tonight|tomorrow|this|next|on|at|by|before|mon|tue|wed|thu|fri|sat|sun)))';
const AT_END = new RegExp(`(^|\\s)(\\S+\\s+)?(?:for\\s+)?${LENGTH}\\b${AFTER}`, 'i');
const AT_START = new RegExp(`^()()${LENGTH}\\b(?=\\s+\\D)`, 'i');
/** "in 2 hours", "every 30 min" and "after 1 hour" say when, not how long. */
const SAYS_WHEN = /^(?:in|within|every|after|each|than|under|over)\s+$/i;

/**
 * A length written into a capture ("print the plate today 45 min") and the text without it. Only a
 * length at the start, at the end or right before a date counts; anything unclear is left alone.
 */
export function readLength(text: string): { text: string; minutes: number | null } {
  const t = text.trim();
  for (const re of [AT_END, AT_START]) {
    const m = re.exec(t);
    if (!m) continue;
    const before = m[2] ?? '';
    if (SAYS_WHEN.test(before)) continue;
    const minutes = m[3] !== undefined ? Math.round(Number(m[3]) * 60) + Number(m[4] ?? 0) : Number(m[5]);
    if (!(minutes >= 5 && minutes <= 12 * 60)) continue;
    const kept = before && !/^for\s+$/i.test(before) ? before : '';
    const rest = `${t.slice(0, m.index)}${m[1] ?? ''}${kept}${t.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();
    const clean = rest.replace(/^for\s+/i, '').replace(/[\s,;:-]+$/, '');
    if (!clean) continue;
    return { text: clean, minutes };
  }
  return { text: t, minutes: null };
}

const HARD = /\b(?:by|before|until|till|due|deadline)\b/i;
/**
 * "water plants today" plans the task for that day; it is not a deadline at 11:59 PM. Answers the local
 * day when the capture only names a day, or null when it has a clock time, a time of day or a "by".
 */
export function namedDay(p: ParsedCapture, timeZone: string): string | null {
  if (p.kind !== 'commitment' || p.fixedAt || !p.deadline || p.windowStart || p.windowEnd) return null;
  if (p.matched.some((x) => HARD.test(x)) || HARD.test(p.text)) return null;
  const at = localParts(new Date(p.deadline), timeZone);
  return at.h === 23 && at.mi === 59 ? dayKey(new Date(p.deadline), timeZone) : null;
}

export interface DayItem {
  id: string;
  title: string;
  minutes: number | null;
  /** When it happens (a fixed time), or null. */
  at: string | null;
  /** When it must be done by, if that is a real clock time. */
  due: string | null;
  done: boolean;
  started: boolean;
  /** Its project: the user's own tag. */
  project: string | null;
  /** The assistant that added it, or null when the user did. */
  addedBy: string | null;
}

const ASSISTANTS: Partial<Record<Occurrence['source'], string>> = { claude: 'Claude', gemini: 'Gemini', grok: 'Grok' };

const lengthOf = (n: Commitment | Idea): number | null => (n.kind === 'commitment' ? n.durationMinutes : null) ?? n.estimateMinutes ?? null;

/** Everything on today: the open items in the Stack's order (unfinished ones from earlier days included), then what is done. */
export function dayItems(nodes: readonly Node[], occs: readonly Occurrence[], now: Date, opts: PeriodOptions = {}): DayItem[] {
  const tz = opts.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const addedBy = new Map(occs.filter((o) => o.type === 'captured' && ASSISTANTS[o.source]).map((o) => [o.nodeId, ASSISTANTS[o.source]!] as const));
  const toItem = (c: Commitment, done: boolean): DayItem => {
    const d = c.deadline ? localParts(new Date(c.deadline), tz) : null;
    return {
      id: c.id, title: c.title, minutes: lengthOf(c), at: c.fixedTime ?? null,
      due: d && !(d.h === 23 && d.mi === 59) ? c.deadline! : null,
      done, started: !done && nodeState(c.id, occs).started, project: c.category ?? null, addedBy: addedBy.get(c.id) ?? null,
    };
  };
  const today = dayKey(now, tz);
  const open = (stackDays(nodes, occs, now, 1, opts).find((d) => d.key === today)?.items ?? [])
    .map((i) => toItem(byId.get(i.id) as Commitment, false));
  const w = periodWindow('day', now, opts);
  const done = nodes
    .filter((n): n is Commitment => n.kind === 'commitment')
    .map((c) => ({ c, s: nodeState(c.id, occs) }))
    .filter(({ s }) => s.done && !!s.doneAt && new Date(s.doneAt) >= w.start && new Date(s.doneAt) < w.end)
    .sort((a, b) => a.s.doneAt!.localeCompare(b.s.doneAt!))
    .map(({ c }) => toItem(c, true));
  return [...open, ...done];
}

export interface DayTotal {
  /** Minutes of everything on the day, finished or not. */
  planned: number;
  /** How far past the user's hours that is (0 when it fits). */
  over: number;
  /** How full the day is, 0 to 100, for the bar. */
  percent: number;
  /** Open items with no length yet, so the total is not the whole story. */
  unset: number;
}

export function dayTotal(items: readonly DayItem[], hours: number): DayTotal {
  const planned = items.reduce((sum, i) => sum + (i.minutes ?? 0), 0);
  const room = hours * 60;
  return { planned, over: Math.max(0, planned - room), percent: Math.min(100, Math.round((planned / room) * 100)), unset: items.filter((i) => !i.done && !i.minutes).length };
}

// ── the calendar column ────────────────────────────────────────

export interface DayEvent { summary: string; start: string | null; end: string | null }

export interface CalendarBlock {
  key: string;
  title: string;
  kind: 'event' | 'task';
  /** Hours from local midnight. */
  from: number;
  to: number;
  /** Which of `lanes` side-by-side columns it sits in, when things overlap. */
  lane: number;
  lanes: number;
}

export interface DayCalendar { firstHour: number; lastHour: number; blocks: CalendarBlock[]; allDay: string[] }

/** The shortest block that still shows its title. */
const MIN_BLOCK_H = 0.5;

/** Lay today's events and the tasks with a time out on an hour grid (8 AM to 6 PM, longer when something falls outside). */
export function dayCalendar(events: readonly DayEvent[], items: readonly DayItem[], now: Date, timeZone: string): DayCalendar {
  const today = dayKey(now, timeZone);
  const hourOf = (iso: string): number => {
    const d = new Date(iso);
    const key = dayKey(d, timeZone);
    if (key < today) return 0;
    if (key > today) return 24;
    const p = localParts(d, timeZone);
    return p.h + p.mi / 60;
  };
  const raw: Omit<CalendarBlock, 'lane' | 'lanes'>[] = [];
  const allDay: string[] = [];
  events.forEach((e, i) => {
    if (!e.start) { allDay.push(e.summary); return; }
    const from = hourOf(e.start);
    const to = e.end ? hourOf(e.end) : from + 1;
    if (to <= 0 || from >= 24 || (to <= from && !(e.end === e.start))) return;
    if (from === 0 && to === 24) { allDay.push(e.summary); return; }
    raw.push({ key: `e${i}`, title: e.summary, kind: 'event', from, to: Math.min(24, Math.max(to, from + MIN_BLOCK_H)) });
  });
  for (const t of items) {
    if (!t.at || dayKey(new Date(t.at), timeZone) !== today) continue;
    const from = hourOf(t.at);
    raw.push({ key: t.id, title: t.title, kind: 'task', from, to: Math.min(24, from + Math.max(MIN_BLOCK_H, (t.minutes ?? 30) / 60)) });
  }
  raw.sort((a, b) => a.from - b.from || b.to - a.to);

  // Overlapping blocks form a group and share its width.
  const blocks: CalendarBlock[] = [];
  let group: CalendarBlock[] = [];
  let ends: number[] = [];
  const close = () => { for (const b of group) b.lanes = ends.length; group = []; ends = []; };
  for (const r of raw) {
    if (group.length && r.from >= Math.max(...ends)) close();
    let lane = ends.findIndex((e) => e <= r.from);
    if (lane < 0) { lane = ends.length; ends.push(r.to); } else ends[lane] = r.to;
    const b = { ...r, lane, lanes: 1 };
    group.push(b);
    blocks.push(b);
  }
  close();

  return {
    firstHour: Math.min(8, ...blocks.map((b) => Math.floor(b.from))),
    lastHour: Math.max(18, ...blocks.map((b) => Math.ceil(b.to))),
    blocks, allDay,
  };
}

// ── Later ──────────────────────────────────────────────────────

export interface LaterGroup { project: string | null; items: HeapItem[]; /** The last group: what is not for now. */ someday?: true }

const RANK = { high: 0, medium: 1, low: 2, someday: 3 } as const;
/** Something without a priority sits with the medium ones. */
const rank = (h: HeapItem) => RANK[h.priority ?? 'medium'];

/**
 * Later, by project: named projects A to Z, then everything without one, then what waits for someday (all
 * projects together). Inside a project the higher priority comes first; otherwise the order is kept.
 */
export function laterGroups(heap: readonly HeapItem[], query = ''): LaterGroup[] {
  const q = query.trim().toLowerCase();
  const by = new Map<string | null, HeapItem[]>();
  const someday: HeapItem[] = [];
  for (const h of heap) {
    if (q && !`${h.title} ${h.category ?? ''}`.toLowerCase().includes(q)) continue;
    if (h.backlog) { someday.push(h); continue; }
    by.set(h.category, [...(by.get(h.category) ?? []), h]);
  }
  const groups: LaterGroup[] = [...by].map(([project, items]) => ({ project, items: [...items].sort((a, b) => rank(a) - rank(b)) }))
    .sort((a, b) => Number(a.project === null) - Number(b.project === null) || (a.project ?? '').localeCompare(b.project ?? ''));
  return someday.length ? [...groups, { project: null, items: someday, someday: true }] : groups;
}

/**
 * Where a dragged task lands when it is let go on another one: it takes that task's place. Coming from above it
 * goes after the target, coming from below it goes before. Returns the id to sit before, or null for last.
 */
export function dropBefore(order: string[], id: string, target: string): string | null {
  const from = order.indexOf(id);
  const to = order.indexOf(target);
  if (from === -1 || to === -1 || from > to) return target;
  return order[to + 1] ?? null;
}
