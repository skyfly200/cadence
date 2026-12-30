/**
 * Small per-device preferences for the new Home: display density and the last
 * time the app was opened (to show the warm "welcome back" greeting after a
 * break). Plain localStorage, wrapped so a blocked store never breaks Home.
 */
import type { TimeFormat } from '~/lib/domain/clock';
import { DAY_HOURS, DEFAULT_DAY_HOURS } from './day';
import { cleanPlaylistMinutes, DEFAULT_MUSIC, providerById, type MusicConfig } from './music';
import { DEFAULT_VOICE, type DelightState, type RewardPrefs, type VoicePrefs } from './rewards';
import { recordSetting } from './signals-state';

export type Density = 0 | 1 | 2; // Simple, Balanced (default), Rich

const DENSITY_KEY = 'cadence:homeDensity';
const OPENED_KEY = 'cadence:homeLastOpened';
const AWAY_AFTER_MS = 2 * 24 * 60 * 60 * 1000;

function read(key: string): string | null {
  try { return typeof window === 'undefined' ? null : window.localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string): void {
  try { if (typeof window !== 'undefined') window.localStorage.setItem(key, value); } catch { /* storage blocked */ }
}

export function getDensity(): Density {
  const raw = read(DENSITY_KEY);
  const v = raw === null ? NaN : Number(raw); // unset is Balanced, not Number(null) = 0 (Simple)
  return v === 0 || v === 1 || v === 2 ? v : 1;
}
export function setDensity(d: Density): void { write(DENSITY_KEY, String(d)); }

const EXTRAS_KEY = 'cadence:extras';
/**
 * Everything beyond planning the day: habits, goals, the garden, rewards, the AI chat, Go deeper and the
 * Planning session. Off unless switched on in Settings; nothing is deleted while it is off.
 */
export function getExtrasOn(): boolean { return read(EXTRAS_KEY) === 'true'; }
export function setExtrasOn(on: boolean): void { write(EXTRAS_KEY, String(on)); }

const DAY_HOURS_KEY = 'cadence:dayHours';
/** How many hours of tasks fill a day (the day screen measures the plan against it). */
export function getDayHours(): number {
  const v = Number(read(DAY_HOURS_KEY));
  return DAY_HOURS.includes(v) ? v : DEFAULT_DAY_HOURS;
}
export function setDayHours(h: number): void { write(DAY_HOURS_KEY, String(h)); }

/** True if the app has not been opened for two days or more (never on the very first open). */
export function wasAway(now: Date = new Date()): boolean {
  const last = Number(read(OPENED_KEY));
  return Number.isFinite(last) && last > 0 && now.getTime() - last >= AWAY_AFTER_MS;
}
/** The header greeting: "Welcome back." after days away, otherwise by the hour of the day. */
export function greeting(away: boolean, now: Date = new Date()): string {
  if (away) return 'Welcome back.';
  const h = now.getHours();
  return h >= 5 && h < 12 ? 'Good morning.' : h >= 12 && h < 17 ? 'Good afternoon.' : 'Good evening.';
}
export function markOpened(now: Date = new Date()): void { write(OPENED_KEY, String(now.getTime())); }

const MENTIONED_KEY = 'cadence:habitMentioned';
/** Habit period windows already given their one final-stretch mention, as `habitId|windowKey`. */
export function getMentioned(): string[] {
  try { const v = JSON.parse(read(MENTIONED_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
export function addMentioned(keys: string[]): void { write(MENTIONED_KEY, JSON.stringify([...new Set([...getMentioned(), ...keys])].slice(-200))); }

const LEGACY_VOLUME_KEY = 'cadence:nudgeVolume';
export const DEFAULT_VOLUME = 70;
export type SoundKind = 'tone' | 'speech';
const volumeKey = (k: SoundKind) => `cadence:${k}Volume`;
const onKey = (k: SoundKind) => `cadence:${k}On`;

/** Loudness of the tone or the speech, 0 to 100 (per device). The mute switch is separate. */
export function getVolume(kind: SoundKind): number {
  const raw = read(volumeKey(kind)) ?? read(LEGACY_VOLUME_KEY);
  const v = raw === null ? NaN : Number(raw);
  return Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : DEFAULT_VOLUME;
}
export function setVolume(kind: SoundKind, v: number): void { write(volumeKey(kind), String(Math.min(100, Math.max(0, Math.round(v))))); }
/** Tone and speech can each be switched off on their own. On by default. */
export function getSoundOn(kind: SoundKind): boolean { return read(onKey(kind)) !== 'false'; }
export function setSoundOn(kind: SoundKind, on: boolean): void { write(onKey(kind), String(on)); recordSetting(`sound:${kind}`, on); }
/** Peak gain of the soft tone: a squared curve so the slider feels even; 100 is 0.4. */
export function toneGain(volume: number): number { return 0.4 * (volume / 100) ** 2; }
/** SpeechSynthesisUtterance.volume (0 to 1). */
export function speechVolume(volume: number): number { return volume / 100; }

const TIME_FORMAT_KEY = 'cadence:timeFormat';
/** 12 or 24 hour clock; until chosen, whatever this device's locale uses. */
export function getTimeFormat(): TimeFormat {
  const v = read(TIME_FORMAT_KEY);
  if (v === '12' || v === '24') return v;
  try { return new Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions().hour12 === false ? '24' : '12'; } catch { return '12'; }
}
export function setTimeFormat(f: TimeFormat): void { write(TIME_FORMAT_KEY, f); }
/** What to play right now: the tone's peak gain and the speech volume, each 0 when switched off. */
export function toneLevel(): number { return getSoundOn('tone') ? toneGain(getVolume('tone')) : 0; }
export function speechLevel(): number {
  if (getInCar()) return 1;
  return getSoundOn('speech') ? speechVolume(getVolume('speech')) : 0;
}

const CLOUD_KEY = 'cadence:cloudVoice';
/** Cloud voices (opt-in, off by default): nudge lines go to a voice service. Never for Private items. */
export function getCloudVoiceOn(): boolean { return read(CLOUD_KEY) === 'true'; }
export function setCloudVoiceOn(on: boolean): void { write(CLOUD_KEY, String(on)); }

const CAR_KEY = 'cadence:inCar';
/** In the car (opt-in module, off by default): nudges are always spoken, at full volume. Mute and quiet hours still win. */
export function getInCar(): boolean { return read(CAR_KEY) === 'true'; }
export function setInCar(on: boolean): void { write(CAR_KEY, String(on)); }

const MUSIC_KEY = 'cadence:music';
/** Music for focus sessions: provider, playlist link and whether to open it on start (per device). */
export function getMusic(): MusicConfig {
  try {
    const v = JSON.parse(read(MUSIC_KEY) ?? 'null');
    if (v && typeof v === 'object') {
      return {
        provider: providerById(String(v.provider)).id,
        playlist: typeof v.playlist === 'string' ? v.playlist : '',
        onFocus: v.onFocus === true,
        playlistMinutes: cleanPlaylistMinutes(v.playlistMinutes),
      };
    }
  } catch { /* fall through */ }
  return { ...DEFAULT_MUSIC };
}
export function setMusic(m: MusicConfig): void { write(MUSIC_KEY, JSON.stringify(m)); }

const AI_KEY = 'cadence:aiOn';
/** The AI switch as this device last saw it (the server keeps the authoritative copy). On unless turned off. */
export function getAiOn(): boolean { return read(AI_KEY) !== 'false'; }
export function setAiOn(on: boolean): void { write(AI_KEY, String(on)); }

// v2: Discuss now also sends memories and can look up more of the list and the calendar, so the note shows again.
const DISCUSS_DISCLOSED_KEY = 'cadence:discussDisclosed:v2';
/** Whether this device has seen, and accepted, the one-line note on what Discuss sends. */
export function getDiscussDisclosed(): boolean { return read(DISCUSS_DISCLOSED_KEY) === 'true'; }
export function setDiscussDisclosed(on: boolean): void { write(DISCUSS_DISCLOSED_KEY, String(on)); }

const SPEAK_REPLIES_KEY = 'cadence:speakReplies';
/** Whether Cadence's replies in a conversation are also said aloud (per device). Text only unless turned on. */
export function getSpeakReplies(): boolean { return read(SPEAK_REPLIES_KEY) === 'true'; }
export function setSpeakReplies(on: boolean): void { write(SPEAK_REPLIES_KEY, String(on)); }

const PLANNING_FINISHED_KEY = 'cadence:planningFinished';
const PLANNING_REVIEWED_KEY = 'cadence:planningReviewed';
/** When the last Planning session was finished (ISO), or null if none yet. */
export function getPlanningFinished(): string | null { return read(PLANNING_FINISHED_KEY); }
/** Ideas already decided on in an unfinished session, so stopping part-way keeps the progress. */
export function getPlanningReviewed(): string[] {
  try { const v = JSON.parse(read(PLANNING_REVIEWED_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
export function addPlanningReviewed(id: string): void { write(PLANNING_REVIEWED_KEY, JSON.stringify([...new Set([...getPlanningReviewed(), id])].slice(-200))); }
/** Finishing a session starts the next one fresh: remember when, and forget the partial progress. */
export function finishPlanning(now: Date = new Date()): void {
  write(PLANNING_FINISHED_KEY, now.toISOString());
  write(PLANNING_REVIEWED_KEY, '[]');
}

export type RecapKind = 'week' | 'month' | 'quarter';
const recapKey = (k: RecapKind) => `cadence:recap:${k}`;
/** Recaps in the Planning session are opt-in: all off until switched on, each on its own. */
export function getRecapOn(kind: RecapKind): boolean { return read(recapKey(kind)) === 'true'; }
export function setRecapOn(kind: RecapKind, on: boolean): void { write(recapKey(kind), String(on)); recordSetting(`recap:${kind}`, on); }

const PLANNING_REMINDER_KEY = 'cadence:planningReminder';
/** A quiet in-app prompt when a week has passed since the last session. Off unless switched on. */
export function getPlanningReminder(): boolean { return read(PLANNING_REMINDER_KEY) === 'true'; }
export function setPlanningReminder(on: boolean): void { write(PLANNING_REMINDER_KEY, String(on)); recordSetting('planning_reminder', on); }
const PLANNING_NUDGED_KEY = 'cadence:planningNudged';
/** The id of the last weekly Planning invitation this device showed (ids carry the week, so it is once a week). */
export function getPlanningNudged(): string | null { return read(PLANNING_NUDGED_KEY); }
export function setPlanningNudged(id: string): void { write(PLANNING_NUDGED_KEY, id); }

const REWARD_KEYS: Record<keyof RewardPrefs, string> = { lines: 'cadence:rewardLines', tally: 'cadence:rewardTally', sound: 'cadence:rewardSound' };
/** Which reward pieces to show: coach lines, the weekly tally and the soft tone. Each on unless switched off (per device). */
export function getRewardPrefs(): RewardPrefs {
  return { lines: read(REWARD_KEYS.lines) !== 'false', tally: read(REWARD_KEYS.tally) !== 'false', sound: read(REWARD_KEYS.sound) !== 'false' };
}
export function setRewardPref(key: keyof RewardPrefs, on: boolean): void { write(REWARD_KEYS[key], String(on)); }

const VOICE_KEY = 'cadence:voice';
/** The coach's tone (gentle, plain, direct), literal-only and playful switches, per device. Plain until changed. */
export function getVoice(): VoicePrefs {
  try {
    const v = JSON.parse(read(VOICE_KEY) ?? 'null');
    if (v && typeof v === 'object') {
      return {
        tone: v.tone === 'gentle' || v.tone === 'direct' ? v.tone : 'plain',
        literal: v.literal === true,
        playful: v.playful === true,
      };
    }
  } catch { /* fall through */ }
  return { ...DEFAULT_VOICE };
}
export function setVoice(v: VoicePrefs): void { write(VOICE_KEY, JSON.stringify(v)); }

const EOD_KEY = 'cadence:endOfDayLine';
/** The end-of-day "here is what you kept" line on Home is opt-in: off until switched on. */
export function getEndOfDayOn(): boolean { return read(EOD_KEY) === 'true'; }
export function setEndOfDayOn(on: boolean): void { write(EOD_KEY, String(on)); }

const WELCOMED_KEY = 'cadence:welcomed';
/** The first-run welcome has been seen or skipped on this device. */
export function getWelcomed(): boolean { return read(WELCOMED_KEY) === 'true'; }
export function setWelcomed(done: boolean): void { write(WELCOMED_KEY, String(done)); }

const TRIPS_KEY = 'cadence:tripsModule';
/** Trips and Map in Go deeper: a module, off until switched on in Settings. */
export function getTripsOn(): boolean { return read(TRIPS_KEY) === 'true'; }
export function setTripsOn(on: boolean): void { write(TRIPS_KEY, String(on)); }

const DELIGHT_KEY = 'cadence:rewardDelight';
/** The day the last rare delight showed and how many showed that day (the cap is one a day). */
export function getDelightState(): DelightState | null {
  try {
    const v = JSON.parse(read(DELIGHT_KEY) ?? 'null');
    return v && typeof v.day === 'string' && Number.isInteger(v.shown) ? { day: v.day, shown: v.shown } : null;
  } catch { return null; }
}
export function setDelightState(s: DelightState): void { write(DELIGHT_KEY, JSON.stringify(s)); }

const SLOG_DISMISSED_KEY = 'cadence:slogDismissed';
/** Items the user said "no thanks" to when offered the slog tag, so it is not offered again. */
export function getSlogDismissed(): string[] {
  try { const v = JSON.parse(read(SLOG_DISMISSED_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
export function addSlogDismissed(id: string): void { write(SLOG_DISMISSED_KEY, JSON.stringify([...new Set([...getSlogDismissed(), id])].slice(-200))); }

const TAGS_KEY = 'cadence:tags';
/** The user's own tags for sorting the Heap (an area of life). Device-only and editable; starts with a few generic ones. */
export const DEFAULT_TAGS = ['Work', 'Home', 'Health', 'Errands'];
export function getTags(): string[] {
  try {
    const raw = read(TAGS_KEY);
    const v = raw === null ? null : JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [...DEFAULT_TAGS];
  } catch { return [...DEFAULT_TAGS]; }
}
export function setTags(tags: string[]): void { write(TAGS_KEY, JSON.stringify(tags)); }
