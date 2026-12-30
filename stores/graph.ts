/**
 * The Home's store: the Life graph (Nodes, Links, Occurrences) held locally and
 * synced by the existing engine. Local-first on purpose: capture works offline
 * and signed out, and the sync (lib/graph-sync.ts) carries it to the cloud.
 *
 * Capture uses the shared capture endpoint when signed in and online (dedupe, rate limits). Offline or
 * signed out it saves here and the normal sync carries it up. A capture with a date or time becomes a
 * Commitment (on-device parser); everything else stays an Idea.
 */
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { appendGraphOccurrences, getGraphLinks, getGraphNodes, getGraphOccurrences, saveGraphNodes, saveGraphOccurrences, saveGraphLinks } from '~/lib/graph-storage';
import { activeOccurrences, gardenState, goalRows, habitProgress, habitTap, homeHabitsPiece, keepDeleted, parseCapture, pressSeason, pressedBook, rankNow, weeklyKept } from '~/lib/domain';
import { getPressedPages, getSeasonDraft, resolveHemisphere, savePressedPages, saveSeasonDraft } from '~/lib/home/garden-state';
import type { Hemisphere } from '~/lib/domain';
import { attachable, movedOrder, newGoal, newStep, partOf } from '~/lib/home/goal-edit';
import { importedTaskIds } from '~/lib/home/import';
import { planImport, type ImportItem } from '~/lib/home/task-import';
import { quickKind, type QuickKind } from '~/lib/home/quick-kind';
import { matchTag, openBlockers } from '~/lib/home/heap';
import { getExtrasOn, getTags } from '~/lib/home/prefs';
import { dayItems, namedDay, readLength } from '~/lib/home/day';
import { acceptLink, defaultChoice, nodeFromProposal, type KeepChoice, type LinkProposal, type NodeProposal } from '~/lib/home/proposals';
import type { ParsedCapture, TimeFormat } from '~/lib/domain';
import { postCapture } from '~/lib/capture-client';
import type { Commitment, Habit, Idea, Link, Node, Occurrence, Period } from '~/lib/domain';
import { heapItems, keptToday, nodeState, reorderIds, stackDays, stopRecords } from '~/lib/home/derive';
import type { Density } from '~/lib/home/prefs';
import { applyEdit, deleteNode, restoreDeleted, type EditInput } from '~/lib/home/edit';
import { addMemory, editMemory, forgetMemory, getMemories, liveMemories, markUsed, saveMemories, type Memory, type MemoryOrigin } from '~/lib/home/memory';
import { useAppStore } from './app';

const MAX_CAPTURE = 4000; // same limit as the server route
const uid = () => globalThis.crypto.randomUUID();

export const useGraphStore = defineStore('graph', () => {
  const app = useAppStore();
  const nodes = ref<Node[]>([]);
  const links = ref<Link[]>([]);
  const occurrences = ref<Occurrence[]>([]);
  /** What Cadence remembers about the person (tombstones included, for sync). */
  const memories = ref<Memory[]>([]);
  /** "Now" for derivations. Refreshed when Home opens and after each action, never on a timer. */
  const asOf = ref(new Date());
  const loaded = ref(false);
  /** How much Home shows (the strip length); set by the Home screen from its preference. */
  const density = ref<Density>(1);
  /** 12 or 24 hour clock for every time shown or spoken. */
  const timeFormat = ref<TimeFormat>('12');
  /** Which hemisphere the season names follow (from the time zone unless chosen in Settings). */
  const hemisphere = ref<Hemisphere>(resolveHemisphere());
  /** What the last action appended, so it can be undone (every action is undoable). */
  const lastAction = ref<{ label: string; occurrences: Occurrence[]; addedNodeIds: string[]; removed?: { nodes: Node[]; links: Link[] } } | null>(null);

  function load() {
    nodes.value = getGraphNodes();
    links.value = getGraphLinks();
    occurrences.value = getGraphOccurrences();
    memories.value = getMemories();
    asOf.value = new Date();
    loaded.value = true;
    adoptDated();
    tendBook();
  }

  /**
   * Keep the Pressed book: press any past season not yet pressed, and refresh the rolling draft of this
   * season so a habit deleted mid-season still appears on its page when the season turns. Device-only.
   */
  function tendBook() {
    const now = asOf.value;
    const draft = getSeasonDraft();
    const opts = { hemisphere: hemisphere.value };
    savePressedPages(pressedBook(nodes.value, links.value, occurrences.value, now, getPressedPages(), opts, draft).fresh);
    const current = gardenState(nodes.value, links.value, occurrences.value, now, opts).season;
    saveSeasonDraft(keepDeleted(pressSeason(nodes.value, links.value, occurrences.value, current, opts), draft?.key === current.key ? draft : undefined, nodes.value));
  }

  /**
   * An Idea whose text carries a date or time (for example one saved by the server, which does not parse)
   * is really a Commitment: it goes on the Stack, not into the Heap.
   */
  function adoptDated() {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    let changed = false;
    nodes.value = nodes.value.map((n) => {
      if (n.kind !== 'idea' || n.external) return n; // an imported title is kept as it was written
      const { text, minutes } = readLength(n.title);
      const p = parseCapture(text, { now: new Date(n.createdAt), timeZone: tz });
      if (p.kind !== 'commitment') return n;
      changed = true;
      return { ...nodeFromCapture(n.id, p, new Date(n.createdAt), minutes ?? n.estimateMinutes ?? null), createdAt: n.createdAt, updatedAt: new Date().toISOString() };
    });
    if (changed) persistNodes();
  }

  function persistNodes() {
    saveGraphNodes(nodes.value);
    app.queuePush();
  }
  function append(list: Occurrence[]) {
    if (!list.length) return;
    appendGraphOccurrences(list);
    occurrences.value = getGraphOccurrences();
    app.queuePush();
  }
  const occ = (nodeId: string, type: Occurrence['type'], now: Date, extra: Partial<Occurrence> = {}): Occurrence =>
    ({ id: uid(), nodeId, type, at: now.toISOString(), source: 'app', ...extra });

  // ── derived ──────────────────────────────────────────
  const rankInput = (d: Density) => ({ now: asOf.value, nodes: nodes.value, links: links.value, occurrences: occurrences.value, density: d, timeFormat: timeFormat.value });
  /** The Now card and strip (ticket 23). */
  const rank = computed(() => rankNow(rankInput(density.value)));
  /** The Today lens list: always the fullest strip. */
  /** The Heap: unsorted Ideas and parked Commitments. */
  const heap = computed(() => heapItems(nodes.value, occurrences.value, links.value));
  /** What each item still waits on (open `requires` targets), by item id. */
  const blockers = computed(() => openBlockers(nodes.value, links.value, occurrences.value));
  /** The Stack: this week's open Commitments by day. */
  const stack = computed(() => stackDays(nodes.value, occurrences.value, asOf.value));
  /** The day screen: everything on today, with lengths; what is done stays at the end. */
  const today = computed(() => dayItems(nodes.value, occurrences.value, asOf.value));
  const kept = computed(() => keptToday(nodes.value, occurrences.value, asOf.value));
  const habits = computed(() => nodes.value.filter((n): n is Habit => n.kind === 'habit'));
  const habitsPiece = computed(() => homeHabitsPiece(habits.value, occurrences.value, asOf.value));
  const weeklyTally = computed(() => weeklyKept(occurrences.value, asOf.value));
  const habitRows = computed(() => habits.value.map((habit) => ({ habit, progress: habitProgress(habit, occurrences.value, asOf.value) })));
  const goalList = computed(() => goalRows(nodes.value, links.value, occurrences.value, asOf.value));
  /** This season's garden, grown from everything kept. */
  const garden = computed(() => gardenState(nodes.value, links.value, occurrences.value, asOf.value, { hemisphere: hemisphere.value }));
  /** The Pressed book: pages kept on this device, plus any past season not yet pressed. Newest first. */
  const pressed = () => pressedBook(nodes.value, links.value, occurrences.value, asOf.value, getPressedPages(), { hemisphere: hemisphere.value }, getSeasonDraft()).seasons;
  /** Open Commitments that could still be attached under a Goal or milestone. */
  const attachableTo = (parentId: string) => attachable(nodes.value, links.value, parentId, new Set(activeOccurrences(occurrences.value).filter((o) => o.type === 'done').map((o) => o.nodeId)));
  const currentState = computed(() => (rank.value.now ? nodeState(rank.value.now.node.id, occurrences.value) : null));

  // ── actions ──────────────────────────────────────────
  const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit', hour12: timeFormat.value === '12' });

  const dayName = (key: string, now: Date) => {
    const at = new Date(`${key}T12:00:00`);
    const away = Math.round((at.getTime() - new Date(now).setHours(12, 0, 0, 0)) / 86_400_000);
    return away === 0 ? 'today' : away === 1 ? 'tomorrow' : at.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  };

  function nodeFromCapture(id: string, p: ParsedCapture, now: Date, minutes: number | null = null): Node {
    const t = now.toISOString();
    const category = matchTag(p.title, getTags());
    if (p.kind === 'idea') return { id, kind: 'idea', title: p.title, private: false, category, estimateMinutes: minutes, createdAt: t, updatedAt: t };
    const day = namedDay(p, Intl.DateTimeFormat().resolvedOptions().timeZone);
    return {
      id, kind: 'commitment', title: p.title, notes: p.text !== p.title && !day ? p.text : null, private: false, category, createdAt: t, updatedAt: t,
      fixedTime: p.fixedAt ?? null, deadline: day ? null : p.deadline ?? null, plannedFor: day, windowStart: p.windowStart ?? null, windowEnd: p.windowEnd ?? null,
      durationMinutes: p.durationMinutes ?? minutes, slog: false, quiet: false,
    };
  }

  /**
   * Save a Capture. Signed in and online: through /api/capture (it stores the Idea; we keep the same id here).
   * Otherwise (signed out, offline, or the request failed): saved on this device and carried up by the normal sync.
   * Text with a date or time becomes a Commitment; everything else stays an Idea. "goal: ..." and a habit
   * with how often ("stretch every day") become a Goal or a Habit here (one capture box for everything),
   * but only while the extras are on: otherwise they would land on a screen that is hidden.
   * A length ("45 min") is read off the text. `day` puts something with no date of its own on that local day.
   */
  async function capture(text: string, opts: { private?: boolean; day?: string | null } = {}): Promise<{ ok: true; reply: string } | { ok: false; message: string }> {
    const title = text.trim();
    if (!title) return { ok: false, message: 'Nothing to add yet.' };
    if (title.length > MAX_CAPTURE) return { ok: false, message: 'That is a bit long to add at once. Try splitting it.' };
    const now = new Date();
    const quick = opts.private || !getExtrasOn() ? null : quickKind(title);
    if (quick) return captureQuick(quick, now);
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const { text: words, minutes } = readLength(title);
    const parsed = parseCapture(words, { now, timeZone: tz });
    const day = namedDay(parsed, tz) ?? (parsed.kind === 'idea' ? opts.day ?? null : null);

    let id: string = uid();
    let viaServer = false;
    const token = app.session?.access_token;
    // The server keeps only the raw words, so anything with a day or a length is saved here and synced up whole.
    if (token && !day && !minutes) {
      const r = await postCapture(title, { accessToken: token, private: opts.private });
      if (r.status === 'saved') { id = r.id; viaServer = true; }
      else if (r.status === 'rejected') return { ok: false, message: r.message };
      // signed_out, queued or failed: fall through and keep it on this device.
    }

    const reply = day ? `Added to ${dayName(day, now)}.` : parsed.kind === 'commitment'
      ? `Got it. ${parsed.fixedAt ? when(parsed.fixedAt) : parsed.deadline ? `by ${when(parsed.deadline)}` : 'Added'}.${parsed.ambiguous ? ' I guessed the time.' : ''}`
      : 'Added to Later.';

    if (nodes.value.some((n) => n.id === id)) return { ok: true, reply }; // a replayed or duplicate capture

    let node = nodeFromCapture(id, parsed, now, minutes);
    if (node.kind === 'idea' && day) {
      const last = Math.max(-1, ...nodes.value.map((n) => (n.kind === 'commitment' && n.plannedFor === day ? n.dayOrder ?? -1 : -1)));
      node = { ...node, kind: 'commitment', durationMinutes: minutes, plannedFor: day, dayOrder: last + 1, slog: false, quiet: false };
    }
    nodes.value = [...nodes.value, opts.private ? { ...node, private: true } : node];
    persistNodes();
    if (viaServer) {
      // The server already wrote the captured record and cannot be undone from here.
      lastAction.value = null;
    } else {
      const o = occ(id, 'captured', now);
      append([o]);
      lastAction.value = { label: 'Added', occurrences: [o], addedNodeIds: [id] };
    }
    asOf.value = now;
    return { ok: true, reply };
  }

  /** A Goal or Habit typed into the capture box: saved here (the sync carries it up) and undoable. */
  function captureQuick(q: QuickKind, now: Date): { ok: true; reply: string } {
    const t = now.toISOString();
    const id = uid();
    const node: Node = q.kind === 'goal'
      ? newGoal(q.title, now, id, false)!
      : { id, kind: 'habit', title: q.title, private: false, createdAt: t, updatedAt: t, recurrence: { period: q.period, target: q.target }, pin: null, quiet: false };
    nodes.value = [...nodes.value, node];
    persistNodes();
    lastAction.value = { label: 'Added', occurrences: [], addedNodeIds: [id] };
    asOf.value = now;
    return { ok: true, reply: q.kind === 'goal' ? `Goal added: ${q.title}.` : `Habit added: ${q.title}.` };
  }

  /** "Do this today": turn a parked Idea into a Commitment (no bucket questions). */
  function promote(id: string) {
    const now = new Date();
    nodes.value = nodes.value.map((n) => {
      if (n.id !== id || n.kind !== 'idea') return n;
      const c: Commitment = { ...n, kind: 'commitment', slog: false, quiet: false, updatedAt: now.toISOString() };
      return c;
    });
    persistNodes();
    asOf.value = now;
  }

  function act(id: string, type: Occurrence['type'], label: string, extra: Partial<Occurrence> = {}) {
    const now = new Date();
    const o = occ(id, type, now, extra);
    append([o]);
    asOf.value = now;
    lastAction.value = { label, occurrences: [o], addedNodeIds: [] };
  }
  const start = (id: string) => act(id, 'started', 'Started');
  /** Stop something started and not finished: cancels its 'started' records (the log itself is never edited). */
  function stop(id: string) {
    const now = new Date();
    const cancels = stopRecords(id, occurrences.value, (nodeId, undoes) => occ(nodeId, 'undone', now, { undoes }));
    if (cancels.length === 0) return;
    append(cancels);
    asOf.value = now;
    lastAction.value = null;
  }
  /** `on` back-dates it to a day that has passed; the log is append-only, so this just stamps the record. */
  const complete = (id: string, on?: Date) => act(id, 'done', 'Done', on ? { at: on.toISOString() } : {});
  /** Finish something from the Plan: an Idea becomes a Commitment and a parked one comes back first, then it is done. */
  function finish(id: string, on?: Date) {
    const node = nodes.value.find((n) => n.id === id);
    if (!node || (node.kind !== 'idea' && node.kind !== 'commitment')) return;
    if (node.kind === 'idea') promote(id);
    else bringBack(id);
    complete(id, on);
  }
  /** Take back a finish: cancels its 'done' records (the log itself is never edited). */
  function reopen(id: string) {
    const now = new Date();
    append(activeOccurrences(occurrences.value).filter((o) => o.nodeId === id && o.type === 'done').map((o) => occ(id, 'undone', now, { undoes: o.id })));
    asOf.value = now;
    lastAction.value = null;
  }
  const park = (id: string) => act(id, 'parked', 'Moved to Later');
  const notNow = (id: string) => act(id, 'moved', 'Moved to later');

  /**
   * Put a Heap item on the Stack on a local day ('YYYY-MM-DD'), or take its planned day off with null.
   * An Idea becomes a Commitment; a parked Commitment is brought back first.
   */
  function plan(id: string, day: string | null, beforeId: string | null = null) {
    const node = nodes.value.find((n) => n.id === id);
    if (!node || (node.kind !== 'idea' && node.kind !== 'commitment')) return;
    if (node.kind === 'idea') promote(id);
    else bringBack(id);
    const now = new Date();
    nodes.value = nodes.value.map((n) => (n.id === id && n.kind === 'commitment' ? { ...n, plannedFor: day, dayOrder: null, backlog: false, updatedAt: now.toISOString() } : n));
    if (day) {
      // Place it among the day's untimed items: before `beforeId`, or last.
      const items = stackDays(nodes.value, occurrences.value, now).find((d) => d.key === day)?.items ?? [];
      const ids = reorderIds(items.filter((i) => !i.time || i.id === id).map((i) => i.id), id, beforeId);
      const at = new Map(ids.map((x, i) => [x, i] as const));
      nodes.value = nodes.value.map((n) => (n.kind === 'commitment' && at.has(n.id) ? { ...n, dayOrder: at.get(n.id)! } : n));
    }
    persistNodes();
    lastAction.value = null;
    asOf.value = now;
  }

  /** Set how long something takes, in minutes (null clears it). */
  function setLength(id: string, minutes: number | null) {
    const now = new Date();
    nodes.value = nodes.value.map((n) => {
      if (n.id !== id || (n.kind !== 'commitment' && n.kind !== 'idea')) return n;
      const t = now.toISOString();
      return n.kind === 'commitment' ? { ...n, durationMinutes: minutes, estimateMinutes: null, updatedAt: t } : { ...n, estimateMinutes: minutes, updatedAt: t };
    });
    persistNodes();
    lastAction.value = null;
    asOf.value = now;
  }

  /** Bring a parked Commitment back (cancels the parked record) or promote a parked Idea. */
  function bringBack(id: string) {
    const node = nodes.value.find((n) => n.id === id);
    if (!node) return;
    if (node.kind === 'idea') return promote(id);
    const parkedOcc = [...occurrences.value].reverse().find((o) => o.nodeId === id && o.type === 'parked'
      && !occurrences.value.some((u) => u.type === 'undone' && u.undoes === o.id));
    if (parkedOcc) act(id, 'undone', 'Brought back', { undoes: parkedOcc.id });
  }

  /** Undo the most recent action: cancel what it appended, and drop a just-added Idea. */
  function undoLast(): string | null {
    const last = lastAction.value;
    if (!last) return null;
    const now = new Date();
    const cancels = last.occurrences.map((o) => occ(o.nodeId, 'undone', now, { undoes: o.id }));
    append(cancels);
    if (last.addedNodeIds.length) {
      nodes.value = nodes.value.filter((n) => !last.addedNodeIds.includes(n.id));
      persistNodes();
    }
    if (last.removed) {
      const back = restoreDeleted(last.removed, nodes.value, links.value, now.toISOString());
      nodes.value = back.nodes;
      links.value = back.links;
      persistNodes();
      persistLinks();
    }
    asOf.value = now;
    lastAction.value = null;
    return last.label;
  }

  function createHabit(input: { title: string; period: Period; target: number }): boolean {
    const title = input.title.trim();
    if (!title) return false;
    const now = new Date().toISOString();
    const habit: Habit = {
      id: uid(), kind: 'habit', title, private: false, createdAt: now, updatedAt: now,
      recurrence: { period: input.period, target: Math.max(1, Math.round(input.target)) }, pin: null, quiet: false,
    };
    nodes.value = [...nodes.value, habit];
    persistNodes();
    asOf.value = new Date();
    return true;
  }

  /** A new Goal, or (with a parent) a milestone under it. Returns the new Goal's id. */
  function createGoal(title: string, parentId: string | null = null): string | null {
    const now = new Date();
    const g = newGoal(title, now, uid(), parentId !== null);
    if (!g) return null;
    nodes.value = [...nodes.value, g];
    persistNodes();
    if (parentId) attachTo(g.id, parentId);
    asOf.value = now;
    return g.id;
  }

  /** Make an existing Commitment or milestone part of a Goal or milestone (a stated Link). */
  function attachTo(childId: string, parentId: string): boolean {
    const now = new Date();
    const l = partOf(links.value, childId, parentId, now, uid());
    if (!l) return false;
    links.value = [...links.value, l];
    persistLinks();
    asOf.value = now;
    return true;
  }

  /** Save a connection the AI proposed and the user tapped "Connect" on (origin proposed_accepted). */
  function acceptConnection(p: LinkProposal): boolean {
    const now = new Date();
    const l = acceptLink(p, links.value, now, uid());
    if (!l) return false;
    links.value = [...links.value, l];
    persistLinks();
    asOf.value = now;
    return true;
  }

  /** Save a Node the AI proposed in Discuss and the user tapped "Keep" on. Returns its id, or null if it had no title. */
  function keepProposedNode(p: NodeProposal, choice: KeepChoice = defaultChoice(p)): string | null {
    const now = new Date();
    const node = nodeFromProposal(p, now, uid(), choice);
    if (!node) return null;
    nodes.value = [...nodes.value, node];
    persistNodes();
    const o = occ(node.id, 'captured', now);
    append([o]);
    asOf.value = now;
    return node.id;
  }

  /** How many Ideas came from the old Google Tasks import. */
  const importedTaskCount = computed(() => importedTaskIds(nodes.value).size);

  /** Remove the Ideas the old Google Tasks import added (they were never part of anything else, unless planned). */
  function removeImportedTasks(): number {
    const ids = importedTaskIds(nodes.value);
    if (ids.size === 0) return 0;
    nodes.value = nodes.value.filter((n) => !ids.has(n.id));
    links.value = links.value.filter((l) => !ids.has(l.fromId) && !ids.has(l.toId));
    persistNodes();
    persistLinks();
    lastAction.value = null;
    asOf.value = new Date();
    return ids.size;
  }

  /** What a pasted list would add, without adding it. */
  const previewImport = (items: readonly ImportItem[]) => planImport(items, { nodes: nodes.value, occurrences: occurrences.value }, { now: new Date(), source: 'app', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });

  /** Add the new tasks of a list to Later. Undoable as one step; what is here already is left as it is. */
  function importTasks(items: readonly ImportItem[]): { added: number; skipped: number } {
    const plan = previewImport(items);
    if (plan.nodes.length) {
      nodes.value = [...nodes.value, ...plan.nodes];
      persistNodes();
      append(plan.occurrences);
      lastAction.value = { label: 'Import', occurrences: plan.occurrences, addedNodeIds: plan.nodes.map((n) => n.id) };
      asOf.value = new Date();
    }
    return { added: plan.nodes.length, skipped: plan.skipped };
  }

  /** Send a Heap item to the bottom of the Heap, or bring it back up. */
  function setBacklog(id: string, on: boolean) {
    edit(id, { backlog: on });
  }

  /** Give untagged Heap items a tag when a tag's name appears in the title. Returns how many were tagged. */
  function autoTagHeap(): number {
    const tags = getTags();
    const ids = new Map<string, string>();
    for (const h of heap.value) {
      const n = nodes.value.find((x) => x.id === h.id);
      const hit = n && !n.category ? matchTag(n.title, tags) : null;
      if (hit) ids.set(h.id, hit);
    }
    if (ids.size === 0) return 0;
    const stamp = new Date().toISOString();
    nodes.value = nodes.value.map((n) => (ids.has(n.id) ? { ...n, category: ids.get(n.id)!, updatedAt: stamp } : n));
    persistNodes();
    asOf.value = new Date();
    return ids.size;
  }

  /**
   * Apply what the heap AI answered: a tag and a time guess only where the item has none, so nothing the user
   * set is overwritten. Returns how many tags and estimates were added.
   */
  function applyHeapAi(answers: { id: string; category: string | null; minutes: number | null }[]): { tagged: number; estimated: number } {
    const stamp = new Date().toISOString();
    let tagged = 0;
    let estimated = 0;
    const by = new Map(answers.map((a) => [a.id, a] as const));
    nodes.value = nodes.value.map((n) => {
      const a = by.get(n.id);
      if (!a || n.private) return n;
      const next = { ...n };
      if (a.category && !n.category) { next.category = a.category; tagged++; }
      const has = n.kind === 'commitment' ? (n.durationMinutes ?? n.estimateMinutes) : n.estimateMinutes;
      if (a.minutes && !has) { next.estimateMinutes = a.minutes; estimated++; }
      return next === n || (next.category === n.category && next.estimateMinutes === n.estimateMinutes) ? n : { ...next, updatedAt: stamp };
    });
    if (tagged || estimated) { persistNodes(); asOf.value = new Date(); }
    return { tagged, estimated };
  }

  /** Move a goal one place up (-1) or down (1) in the Goals list. */
  function moveGoal(id: string, dir: -1 | 1) {
    const order = movedOrder(goalList.value.map((r) => r.goal.id), id, dir);
    if (order.size === 0) return;
    const stamp = new Date().toISOString();
    nodes.value = nodes.value.map((n) => (n.kind === 'goal' && order.has(n.id) ? { ...n, order: order.get(n.id)!, updatedAt: stamp } : n));
    persistNodes();
    asOf.value = new Date();
  }

  /** A new open step (Commitment) under a Goal or milestone. */
  function addStep(title: string, parentId: string): boolean {
    const now = new Date();
    const step = newStep(title, now, uid());
    if (!step) return false;
    nodes.value = [...nodes.value, step];
    persistNodes();
    attachTo(step.id, parentId);
    asOf.value = now;
    return true;
  }

  /** One tap on a habit: logs one, or (at or past the target) undoes back to zero. Returns whether it is now met, and whether the tap logged (an undo is not a reward moment). */
  function tapHabit(id: string): { met: boolean; logged: boolean } | null {
    const habit = habits.value.find((h) => h.id === id);
    if (!habit) return null;
    const now = new Date();
    const added = habitTap(habit, occurrences.value, now, 'app', uid);
    append(added);
    asOf.value = now;
    lastAction.value = { label: 'Habit', occurrences: added, addedNodeIds: [] };
    return { met: habitProgress(habit, occurrences.value, now).met, logged: added.some((o) => o.type === 'logged') };
  }

  /** Log one for a day that has passed. It only adds: undoing a past day is done by tapping it again for that period. */
  function logHabitOn(id: string, on: Date): boolean {
    if (!habits.value.some((h) => h.id === id)) return false;
    const o = occ(id, 'logged', on);
    append([o]);
    asOf.value = new Date();
    lastAction.value = { label: 'Habit', occurrences: [o], addedNodeIds: [] };
    return true;
  }

  function refresh() { asOf.value = new Date(); }

  // ── memory ─────────────────────────────────────────────────

  const memoryList = computed(() => liveMemories(memories.value).slice().reverse());

  function persistMemories(list: Memory[], push = true) {
    memories.value = list;
    saveMemories(list);
    if (push) app.queuePush();
  }
  /** Remember one thing; returns the memory (an existing one when the same words are already kept). */
  function remember(text: string, origin: MemoryOrigin): Memory | null {
    const r = addMemory(memories.value, text, origin, new Date(), uid());
    if (r.list.length !== memories.value.length) persistMemories(r.list);
    return r.memory;
  }
  function editMemoryText(id: string, change: { text?: string; private?: boolean }) { persistMemories(editMemory(memories.value, id, change, new Date())); }
  function forget(id: string) { persistMemories(forgetMemory(memories.value, id, new Date())); }
  /** Not a content change, so it is saved here but not pushed on its own. */
  function memoriesUsed(ids: string[]) { if (ids.length) persistMemories(markUsed(memories.value, ids, new Date()), false); }

  function persistLinks() {
    saveGraphLinks(links.value);
    app.queuePush();
  }

  function edit(nodeId: string, input: EditInput) {
    const createdNodes: Node[] = [];
    const createdLinks: Link[] = [];

    const result = applyEdit(nodeId, input, nodes.value, links.value, (n) => createdNodes.push(n), (l) => createdLinks.push(l));

    nodes.value = result.nodes;
    links.value = result.links;
    persistNodes();
    persistLinks();
    asOf.value = new Date();
  }

  /** Delete a Node and its Links. Undoable: what was removed is kept for the Undo. */
  function removeNode(nodeId: string) {
    const result = deleteNode(nodeId, nodes.value, links.value);
    const removed = { nodes: nodes.value.filter((n) => n.id === nodeId), links: links.value.filter((l) => !result.links.includes(l)) };
    nodes.value = result.nodes;
    links.value = result.links;
    persistNodes();
    persistLinks();
    lastAction.value = { label: 'Delete', occurrences: [], addedNodeIds: [], removed };
    asOf.value = new Date();
  }

  return {
    nodes, links, occurrences, memories, memoryList, asOf, loaded, lastAction, density, timeFormat, hemisphere,
    rank, heap, blockers, stack, today, kept, habits, habitsPiece, weeklyTally, habitRows, currentState, goalList, garden, pressed, logHabitOn, attachableTo,
    load, refresh, capture, promote, plan, setLength, start, stop, complete, finish, reopen, park, notNow, bringBack, undoLast, createHabit, createGoal, attachTo, acceptConnection, keepProposedNode, importedTaskCount, removeImportedTasks, previewImport, importTasks, setBacklog, moveGoal, autoTagHeap, applyHeapAi, addStep, tapHabit, edit, removeNode,
    remember, editMemoryText, forget, memoriesUsed,
  };
});
