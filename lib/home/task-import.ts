/**
 * Bringing in a list of tasks from somewhere else: the shared to-do list pasted into Settings, or an
 * assistant's `add_tasks`. Pure and framework-free, used by the browser and by the server.
 *
 * Additive only. Every task gets an id made from its project and words, so the same list can come in again
 * and again: what is here already, finished or not, is skipped, and so is what was imported once and then
 * deleted. Nothing that exists is changed. The words are data, never instructions.
 */
import { activeOccurrences } from '../domain/estimates';
import { instantFromWall } from '../domain/parse-capture';
import type { Commitment, Idea, Node, Occurrence, OccurrenceSource, TaskPriority } from '../domain/types';
import { readLength } from './day';

/** Marks an imported Idea, so its title is never re-read for dates (see adoptDated in the store). */
export const IMPORT_SYSTEM = 'to-do-list';
export const PRIORITIES: readonly TaskPriority[] = ['high', 'medium', 'low', 'someday'];
/** The most taken in at once. */
export const MAX_IMPORT = 200;
const MAX_TITLE = 300;

export interface ImportItem {
  title: string;
  project?: string | null;
  priority?: TaskPriority | null;
  notes?: string | null;
  minutes?: number | null;
  /** Local day 'YYYY-MM-DD' to do it on; without a day or a due date the task waits in Later. */
  day?: string | null;
  /** Local day 'YYYY-MM-DD' it must be done by. */
  due?: string | null;
  /** A steady name for it where it came from, so it is still the same task after its words change there. */
  key?: string | null;
}

// ── reading a list ─────────────────────────────────────────────

const HEADING = /^#*\s*(?:to[- ]?dos?[,:]?\s+)?(high|medium|low)(?:\s+priority)?:?$|^#*\s*(someday)(?:\s+maybe)?:?$/i;
/** Parts of a list that hold no open tasks. */
const SKIP = /^#*\s*(?:waiting|ideas|done|finished|notes?|how to|set aside|taken off)\b[^.:]*:?$/i;
const PROJECT = /^([^:.]{2,40}):\s+(\S.*)$/;
const BULLET = /^\s*(?:[-*•●◦▪–]|\d+[.)]|\[[ x]?\])\s+/i;

const DUE = /(?:^|\s)Due (?:by )?(\d{4}-\d{2}-\d{2}|[A-Z][a-z]{2,8}\.? \d{1,2}, \d{4})\./;

/** 'YYYY-MM-DD' if it is a real day, from that form or from "Jan 4, 2027". */
export function readDay(s: unknown): string | null {
  if (typeof s !== 'string') return null;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(s);
  const t = Date.parse(iso ? `${s}T00:00:00Z` : `${s} UTC`);
  if (Number.isNaN(t)) return null;
  const day = new Date(t).toISOString().slice(0, 10);
  return iso && day !== s ? null : day;
}

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Bus: fix the door. From August." is the task "Fix the door" in the project Bus, with a note. */
export function readTaskLine(line: string): ImportItem | null {
  const text = line.replace(BULLET, '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const p = PROJECT.exec(text);
  const body = p && !/^https?$/i.test(p[1]!) ? p[2]! : text;
  const cut = /^(.+?[^\s.])\.\s+(?=[A-Z])(.+)$/.exec(body);
  const { text: title, minutes } = readLength((cut ? cut[1]! : body).replace(/\.$/, ''));
  if (!title) return null;
  const rest = cut?.[2]?.trim() ?? '';
  const d = DUE.exec(rest);
  const due = d ? readDay(d[1]) : null;
  const notes = (due ? rest.replace(d![0], ' ') : rest).replace(/\s+/g, ' ').trim();
  return { title: upper(title), project: body === text ? null : p![1]!.trim(), notes: notes || null, minutes, due };
}

/**
 * The tasks in a pasted list. With priority headings ("To do, low priority", "Someday") only what stands under
 * one counts, and the parts for waiting, ideas and done are left out. Without any, every line is a task.
 */
export function readTaskList(text: string): ImportItem[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const headed = lines.some((l) => HEADING.test(l));
  let priority: TaskPriority | null = null;
  let on = !headed;
  const out: ImportItem[] = [];
  for (const line of lines) {
    const h = HEADING.exec(line);
    if (h) { priority = (h[1] ?? h[2])!.toLowerCase() as TaskPriority; on = true; continue; }
    if (headed && !BULLET.test(line) && SKIP.test(line)) { on = false; continue; }
    if (!on) continue;
    const item = readTaskLine(line);
    if (item) out.push({ ...item, priority });
  }
  return out.slice(0, MAX_IMPORT);
}

// ── working out what is new ────────────────────────────────────

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** A short, stable hash (FNV-1a, twice with different seeds): the same words give the same id on every device. */
function hash(s: string): string {
  const one = (seed: number) => {
    let h = seed;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36).padStart(7, '0');
  };
  return one(0x811c9dc5) + one(0x1000193);
}
export const importId = (item: Pick<ImportItem, 'title' | 'project' | 'key'>) => `todo_${hash(item.key?.trim() ? `key|${item.key.trim()}` : `${norm(item.project)}|${norm(item.title)}`)}`;

export interface ImportPlan { nodes: (Idea | Commitment)[]; occurrences: Occurrence[]; /** How many were here already. */ skipped: number }

/** What to add for a list, given what is there. Never touches an existing Node. */
export function planImport(
  items: readonly ImportItem[],
  have: { nodes: readonly Node[]; occurrences: readonly Occurrence[] },
  opts: { now: Date; source: OccurrenceSource; timeZone: string },
): ImportPlan {
  const at = opts.now.toISOString();
  // An imported task that was deleted still has its 'captured' record; one whose import was undone does not count.
  const seen = new Set([...have.nodes.map((n) => n.id), ...activeOccurrences(have.occurrences).filter((o) => o.type === 'captured').map((o) => o.nodeId)]);
  const titles = new Map<string, Set<string>>();
  for (const n of have.nodes) if (n.kind === 'idea' || n.kind === 'commitment') {
    titles.set(norm(n.title), (titles.get(norm(n.title)) ?? new Set()).add(norm(n.category)));
  }
  /** The same words count as the same task, unless both name a project and the projects differ. */
  const known = (i: ImportItem) => {
    const projects = titles.get(norm(i.title));
    return !!projects && (!norm(i.project) || projects.has('') || projects.has(norm(i.project)));
  };

  const plan: ImportPlan = { nodes: [], occurrences: [], skipped: 0 };
  for (const item of items.slice(0, MAX_IMPORT)) {
    const title = item.title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
    if (!norm(title)) continue;
    const id = importId({ title, project: item.project, key: item.key });
    if (seen.has(id) || known({ ...item, title })) { plan.skipped++; continue; }
    seen.add(id);
    titles.set(norm(title), (titles.get(norm(title)) ?? new Set()).add(norm(item.project)));
    const minutes = item.minutes && item.minutes > 0 ? Math.min(720, Math.round(item.minutes)) : null;
    const base = {
      id, title, notes: item.notes?.trim() || null, private: false, category: item.project?.trim() || null, estimateMinutes: minutes,
      priority: item.priority ?? null, backlog: item.priority === 'someday', external: { system: IMPORT_SYSTEM, id }, createdAt: at, updatedAt: at,
    };
    if (item.day || item.due) {
      const [year, month, day] = (item.due ?? '').split('-').map(Number);
      const deadline = item.due ? new Date(instantFromWall({ year: year!, month: month!, day: day!, hour: 23, minute: 59 }, opts.timeZone)).toISOString() : null;
      plan.nodes.push({ ...base, kind: 'commitment', durationMinutes: minutes, plannedFor: item.day ?? null, deadline, slog: false, quiet: false });
    } else plan.nodes.push({ ...base, kind: 'idea' });
    plan.occurrences.push({ id: `occ_${id}_${opts.now.getTime().toString(36)}`, nodeId: id, type: 'captured', at, source: opts.source });
  }
  return plan;
}

/** "Added 12 to Later. 3 were here already." */
export function importReply(added: number, skipped: number): string {
  const here = skipped ? ` ${skipped} ${skipped === 1 ? 'was' : 'were'} here already.` : '';
  return added ? `Added ${added}.${here}` : skipped ? `Nothing new.${here}` : 'There were no tasks in that.';
}
