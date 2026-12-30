<template>
  <section v-if="graph.loaded" class="px-4 pt-4 lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-x-10 lg:pt-6">
    <!-- today's tasks -->
    <div>
      <div class="flex items-baseline justify-between gap-3">
        <h1 class="text-2xl font-semibold">Today</h1>
        <p class="relative text-[15px]">
          {{ total.planned ? `${formatLength(total.planned)} planned of` : 'Room for' }} <span class="border-b border-dotted border-slate-400">{{ hours }} h</span>
          <select :value="hours" class="absolute inset-0 w-full cursor-pointer opacity-0" aria-label="Hours for tasks in a full day" @change="saveHours(Number(($event.target as HTMLSelectElement).value))">
            <option v-for="h in DAY_HOURS" :key="h" :value="h">{{ h === 1 ? '1 hour' : `${h} hours` }}</option>
          </select>
        </p>
      </div>
      <div class="mt-3 h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10" role="progressbar" aria-label="How full today is" :aria-valuenow="total.percent" aria-valuemin="0" aria-valuemax="100">
        <div :class="['h-full rounded-full transition-[width]', total.over ? 'bg-ember' : 'bg-teal-600 dark:bg-lavender']" :style="{ width: `${total.percent}%` }" />
      </div>
      <p class="mt-1.5 min-h-5 text-sm" aria-live="polite">
        <span v-if="total.over" class="font-medium text-amber-800 dark:text-peach">{{ formatLength(total.over) }} too much. Move something to tomorrow?</span>
        <span v-else-if="total.unset" class="text-slate-500 dark:text-slate-400">{{ total.unset === 1 ? '1 task has no length yet' : `${total.unset} tasks have no length yet` }}</span>
      </p>

      <ul class="mt-2 space-y-2">
        <li
          v-for="it in items" :key="it.id" :data-drop="it.done || it.at ? undefined : `before:${it.id}`"
          :class="['group relative rounded-xl border bg-white transition-colors data-[over]:border-ember dark:bg-dusk-card', it.started ? 'border-ember' : 'border-slate-200 dark:border-white/10', it.done && 'border-transparent bg-transparent dark:bg-transparent']"
        >
          <div class="flex min-h-[52px] items-center gap-1 pl-1.5 pr-3">
            <button class="grid size-11 shrink-0 place-items-center" :aria-label="it.done ? `Mark ${it.title} not done` : `Mark ${it.title} done`" @click="toggleDone(it)">
              <span :class="['grid size-5 place-items-center rounded-full border-[1.5px]', it.done ? 'border-teal-600 bg-teal-600 text-white dark:border-lavender dark:bg-lavender dark:text-dusk' : 'border-slate-400 hover:border-teal-600']"><Check v-if="it.done" class="size-3.5" /></span>
            </button>
            <button v-if="!it.done" class="min-w-0 flex-1 py-2 text-left" :aria-expanded="openId === it.id" @click="openId = openId === it.id ? null : it.id">
              <span class="block break-words text-[15px]">{{ it.title }}</span>
              <span v-if="under(it)" class="block text-xs text-slate-500 dark:text-slate-400">{{ under(it) }}</span>
            </button>
            <span v-else class="min-w-0 flex-1 break-words py-2 text-[15px] text-slate-400 line-through">{{ it.title }}</span>
            <button v-if="!it.done && !it.at" class="grid h-11 w-6 shrink-0 touch-none cursor-grab place-items-center text-slate-400 active:cursor-grabbing lg:opacity-0 lg:group-hover:opacity-100" :aria-label="`Move ${it.title}`" title="Drag to reorder" @pointerdown.prevent="drag($event, it.id, it.title)"><GripVertical class="size-4" /></button>
            <span :class="['relative min-w-[4.75rem] shrink-0 text-right text-sm', it.minutes ? 'text-slate-600 dark:text-slate-300' : 'text-slate-400', it.done && 'text-slate-400']">
              {{ it.minutes ? formatLength(it.minutes) : it.done ? '' : 'Length' }}
              <select v-if="!it.done" :value="it.minutes ?? 0" class="absolute -inset-y-3 -left-2 right-0 cursor-pointer opacity-0" :aria-label="`Length of ${it.title}`" @change="graph.setLength(it.id, Number(($event.target as HTMLSelectElement).value) || null)">
                <option :value="0">No length</option>
                <option v-for="m in lengthsFor(it.minutes)" :key="m" :value="m">{{ formatLength(m) }}</option>
              </select>
            </span>
          </div>
          <div v-if="openId === it.id && !it.done" class="flex flex-wrap gap-2 px-3 pb-3 pl-[3.25rem]">
            <button class="min-h-[40px] rounded-xl bg-ember px-4 text-sm font-semibold text-white" @click="begin(it)">{{ it.started ? 'Keep going' : 'Start' }}</button>
            <button v-if="!it.at && !it.due" :class="chip" @click="moveTo(it.id, tomorrow, 'Moved to tomorrow.')">Tomorrow</button>
            <button :class="chip" @click="later(it.id)">Later</button>
            <button :class="chip" @click="openId = null; $emit('edit', it.id)">Edit</button>
          </div>
        </li>
      </ul>
      <p v-if="!items.length" class="rounded-xl py-3 text-[15px] text-slate-500 dark:text-slate-400" data-drop="end">Nothing on today yet.{{ graph.heap.length ? ' Add something, or pull a task from Later.' : '' }}</p>

      <!-- on a phone the + button does this -->
      <form class="mt-2 hidden min-h-[48px] items-center rounded-xl border border-dashed border-slate-300 pl-4 pr-1 focus-within:border-teal-600 data-[over]:border-ember lg:flex dark:border-white/20" data-drop="end" @submit.prevent="add">
        <input v-model="text" type="text" maxlength="4000" placeholder="Add something, like “print the test plate 30 min”" aria-label="Add something to today" class="min-w-0 flex-1 bg-transparent py-3 text-[15px] outline-none placeholder:text-slate-500 dark:placeholder:text-slate-400" />
        <button v-if="text.trim()" type="submit" class="min-h-[40px] rounded-lg px-3 text-sm font-semibold text-teal-800 dark:text-peach" :disabled="busy">Add</button>
        <button v-else type="button" class="grid size-10 place-items-center rounded-lg text-slate-500 hover:bg-white dark:hover:bg-white/10" aria-label="Say it instead" @click="$emit('talk')"><Mic class="size-4" /></button>
      </form>
      <p v-if="error" class="mt-1 text-sm text-amber-700 dark:text-amber-300">{{ error }}</p>
    </div>

    <!-- the calendar beside it -->
    <div :class="['mt-8 lg:mt-0', !cal.blocks.length && !cal.allDay.length && 'max-lg:mt-4']">
      <div class="flex min-h-8 items-baseline justify-between gap-3">
        <h2 class="text-lg font-semibold">Calendar</h2>
        <button v-if="calendarAsk" class="text-sm text-teal-800 underline underline-offset-2 dark:text-lavender" @click="connect">{{ calendarAsk }}</button>
      </div>
      <p v-if="calendarNote" class="text-sm text-slate-500 dark:text-slate-400">{{ calendarNote }}</p>
      <p v-for="t in cal.allDay" :key="t" class="mt-1 rounded-lg bg-slate-200/60 px-3 py-1 text-sm dark:bg-white/10">{{ t }}</p>
      <div :class="['relative mt-3', !cal.blocks.length && 'max-lg:hidden']" :style="{ height: `${(cal.lastHour - cal.firstHour) * HOUR}px` }">
        <div v-for="h in hoursShown" :key="h" class="absolute inset-x-0 border-t border-slate-200 dark:border-white/10" :style="{ top: `${(h - cal.firstHour) * HOUR}px` }">
          <span class="absolute -top-2 bg-sage pr-2 text-[11px] text-slate-500 dark:bg-dusk dark:text-slate-400">{{ hourLabel(h) }}</span>
        </div>
        <div class="absolute inset-y-0 left-14 right-0">
          <div
            v-for="b in cal.blocks" :key="b.key"
            :class="['absolute overflow-hidden rounded-lg border px-2 text-[13px]', (b.to - b.from) * HOUR < 26 ? 'flex items-center leading-none' : 'py-0.5 leading-snug', b.kind === 'task' ? 'border-teal-600 bg-teal-100 text-teal-950 dark:border-lavender dark:bg-dusk-raised dark:text-slate-100' : 'border-slate-300 bg-slate-200/70 dark:border-white/10 dark:bg-white/10']"
            :style="{ top: `${(b.from - cal.firstHour) * HOUR + 1}px`, height: `${(b.to - b.from) * HOUR - 2}px`, left: `${(b.lane / b.lanes) * 100}%`, width: `calc(${100 / b.lanes}% - 2px)` }"
            :title="b.title"
          ><span :class="(b.to - b.from) * HOUR < 26 && 'truncate leading-tight'">{{ b.title }}</span></div>
          <div v-if="nowHour >= cal.firstHour && nowHour <= cal.lastHour" class="absolute -left-2 right-0 border-t-2 border-ember" :style="{ top: `${(nowHour - cal.firstHour) * HOUR}px` }" aria-hidden="true" />
        </div>
      </div>
    </div>

    <!-- everything else, closed until it is wanted -->
    <div class="mt-8 lg:col-span-2" data-drop="later">
      <button class="flex min-h-[48px] w-full items-center gap-2 rounded-xl bg-slate-200/50 px-4 text-left dark:bg-white/5" :aria-expanded="laterOpen" @click="laterOpen = !laterOpen">
        <span class="font-semibold">Later</span><span class="text-sm text-slate-500 dark:text-slate-400">{{ graph.heap.length || 'empty' }}</span>
        <ChevronDown :class="['ml-auto size-4 text-slate-500 transition-transform', laterOpen && 'rotate-180']" />
      </button>
      <div v-if="laterOpen" class="px-1 pt-3">
        <input v-if="graph.heap.length > 8" v-model="query" type="search" placeholder="Search Later" aria-label="Search Later" class="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-[16px] outline-none dark:border-white/10 dark:bg-dusk-card" />
        <template v-for="g in groups" :key="g.someday ? '~someday' : g.project ?? ''">
          <h3 v-if="g.project || groups.length > 1" class="mt-4 text-sm font-semibold text-slate-500 dark:text-slate-400">{{ g.someday ? 'Someday' : g.project ?? 'No project' }}</h3>
          <ul class="mt-1 divide-y divide-slate-200 dark:divide-white/10">
            <li v-for="h in g.items" :key="h.id" class="flex min-h-[48px] items-center gap-2">
              <button class="min-w-0 flex-1 break-words py-2 text-left text-[15px]" @click="$emit('edit', h.id)">{{ h.title }}<span v-if="g.someday && h.category" class="text-sm text-slate-500 dark:text-slate-400"> · {{ h.category }}</span></button>
              <span v-if="h.priority === 'high'" class="shrink-0 text-sm font-medium text-amber-700 dark:text-amber-300">High</span>
              <span v-if="h.minutes" class="shrink-0 text-sm text-slate-500 dark:text-slate-400">{{ formatLength(h.minutes) }}</span>
              <button :class="[chip, 'shrink-0']" :aria-label="`Put ${h.title} on today`" @click="moveTo(h.id, todayKey, 'Added to today.')">Today</button>
            </li>
          </ul>
        </template>
        <p v-if="!groups.length" class="py-3 text-[15px] text-slate-500 dark:text-slate-400">{{ query ? 'Nothing matches.' : 'Nothing here. What you put off lands here.' }}</p>
      </div>
    </div>

    <HomeFocus :item="focused" @close="focusId = null" @done="finishFocus" @stop="(id) => { graph.stop(id); focusId = null; }" />
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { Check, ChevronDown, GripVertical, Mic } from 'lucide-vue-next';
import { dayKey } from '~/lib/domain';
import { startDrag } from '~/lib/home/drag';
import { DAY_HOURS, DEFAULT_DAY_HOURS, dayCalendar, dayTotal, dropBefore, formatLength, laterGroups, LENGTHS, type DayEvent, type DayItem } from '~/lib/home/day';
import { getDayHours, setDayHours } from '~/lib/home/prefs';
import { useAppStore } from '~/stores/app';
import { useGraphStore } from '~/stores/graph';

/** The day screen: today's tasks with lengths, one total against the hours there are, the calendar, and Later folded away. */
const emit = defineEmits<{ (e: 'said', msg: string): void; (e: 'edit', nodeId: string): void; (e: 'talk'): void; (e: 'account'): void }>();
const graph = useGraphStore();
const app = useAppStore();
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const HOUR = 44; // px per hour in the calendar
const chip = 'min-h-[40px] rounded-xl bg-stone-100 px-3 text-sm font-medium hover:bg-stone-200 dark:bg-white/10 dark:hover:bg-white/15';

// ── the list and its total ──
const items = computed(() => graph.today);
const hours = ref(DEFAULT_DAY_HOURS);
const total = computed(() => dayTotal(items.value, hours.value));
function saveHours(h: number) { hours.value = h; setDayHours(h); }
/** The offered lengths, plus this task's own when it is something else. */
const lengthsFor = (m: number | null) => (m && !LENGTHS.includes(m) ? [...LENGTHS, m].sort((a, b) => a - b) : LENGTHS);
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: graph.timeFormat === '12' });
const under = (it: DayItem) => [it.started && 'Started', it.at && clock(it.at), it.due && `by ${clock(it.due)}`, it.project, it.addedBy && `added by ${it.addedBy}`].filter(Boolean).join(' · ');

/** The row whose actions are showing. */
const openId = ref<string | null>(null);
const todayKey = computed(() => dayKey(graph.asOf, tz));
const tomorrow = computed(() => dayKey(new Date(new Date(`${todayKey.value}T12:00:00`).getTime() + 86_400_000), tz));

function toggleDone(it: DayItem) {
  openId.value = null;
  if (it.done) { graph.reopen(it.id); return; }
  graph.complete(it.id);
  emit('said', 'Done.');
}
function moveTo(id: string, day: string, said: string) { openId.value = null; graph.plan(id, day); emit('said', said); }
function later(id: string) { openId.value = null; graph.park(id); emit('said', 'Moved to Later.'); }
function drag(e: PointerEvent, id: string, title: string) {
  openId.value = null;
  startDrag(e, {
    label: title,
    onDrop: (zone) => {
      if (zone === 'later') later(id);
      else if (zone === 'end') graph.plan(id, todayKey.value);
      else if (zone !== `before:${id}`) {
        const order = items.value.filter((i) => !i.done && !i.at).map((i) => i.id);
        graph.plan(id, todayKey.value, dropBefore(order, id, zone.slice('before:'.length)));
      }
    },
  });
}

const text = ref('');
const busy = ref(false);
const error = ref('');
async function add() {
  if (busy.value || !text.value.trim()) return;
  busy.value = true;
  error.value = '';
  const r = await graph.capture(text.value, { day: todayKey.value });
  busy.value = false;
  if (!r.ok) { error.value = r.message; return; }
  text.value = '';
  emit('said', r.reply);
}

// ── one task at a time ──
const focusId = ref<string | null>(null);
const focused = computed(() => items.value.find((i) => i.id === focusId.value && !i.done) ?? null);
function begin(it: DayItem) {
  if (!it.started) graph.start(it.id);
  openId.value = null;
  focusId.value = it.id;
}
function finishFocus(id: string) { graph.complete(id); focusId.value = null; emit('said', 'Done.'); }

// ── Later ──
const laterOpen = ref(false);
const query = ref('');
const groups = computed(() => laterGroups(graph.heap, query.value));

// ── the calendar ──
const events = ref<DayEvent[]>([]);
const calendarState = ref<'ok' | 'reconnect' | 'failed'>('ok');
const cal = computed(() => dayCalendar(events.value, items.value, graph.asOf, tz));
const hoursShown = computed(() => Array.from({ length: cal.value.lastHour - cal.value.firstHour + 1 }, (_, i) => cal.value.firstHour + i));
const hourLabel = (h: number) => (graph.timeFormat === '24' ? `${h % 24}:00` : `${h % 12 || 12} ${h % 24 < 12 ? 'AM' : 'PM'}`);
const nowHour = ref(0);
const calendarAsk = computed(() => {
  if (!app.authReady) return '';
  if (!app.signedIn) return 'Sign in to add yours';
  if (!app.googleCalendar.connected || calendarState.value === 'reconnect') return 'Connect Google Calendar';
  return calendarState.value === 'failed' ? 'Try again' : '';
});
const calendarNote = ref('');
async function connect() {
  calendarNote.value = '';
  if (!app.signedIn) { emit('account'); return; }
  if (app.googleCalendar.connected && calendarState.value === 'failed') { void loadEvents(); return; }
  const r = await app.connectGoogleCalendar();
  if (!r.ok) calendarNote.value = 'Google Calendar could not connect just now.';
}
async function loadEvents() {
  const token = app.session?.access_token;
  if (!token || !app.googleCalendar.connected) { events.value = []; return; }
  const start = new Date(`${todayKey.value}T00:00:00`);
  const end = new Date(start); end.setDate(end.getDate() + 1);
  try {
    const res = await fetch(`/api/google-calendar/events?${new URLSearchParams({ timeMin: start.toISOString(), timeMax: end.toISOString() })}`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) events.value = ((await res.json()) as { items?: DayEvent[] }).items ?? [];
    calendarState.value = res.ok ? 'ok' : res.status === 409 ? 'reconnect' : 'failed';
  } catch { calendarState.value = 'failed'; }
}
watch([() => app.signedIn, () => app.googleCalendar.connected, todayKey], () => void loadEvents());

// Keep "now" and "today" true on a page left open: the time line moves, and the day turns over at midnight.
function tick() {
  const n = new Date();
  nowHour.value = n.getHours() + n.getMinutes() / 60;
  if (dayKey(n, tz) !== todayKey.value) graph.refresh();
}
function onVisible() { if (document.visibilityState === 'visible') { tick(); void loadEvents(); } }
let timer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  hours.value = getDayHours();
  tick();
  timer = setInterval(tick, 60_000);
  document.addEventListener('visibilitychange', onVisible);
  void loadEvents();
});
onUnmounted(() => {
  if (timer) clearInterval(timer);
  document.removeEventListener('visibilitychange', onVisible);
});
</script>
