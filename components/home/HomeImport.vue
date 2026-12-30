<template>
  <div>
    <p class="mt-5 font-serif text-xl">Import</p>
    <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">Paste a list of tasks, one on each line. New ones go to Later; what you have already is left as it is.</p>
    <textarea v-model="list" rows="4" aria-label="Paste a list of tasks" placeholder="Bus: fix the door" class="mt-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[16px] outline-none dark:border-white/10 dark:bg-dusk" />
    <button v-if="found.length" class="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 text-sm disabled:opacity-50 dark:border-white/10" :disabled="!fresh.nodes.length" @click="addList">
      {{ fresh.nodes.length ? `Add ${fresh.nodes.length} ${fresh.nodes.length === 1 ? 'task' : 'tasks'}` : 'Nothing new in this list' }}<span v-if="fresh.nodes.length && fresh.skipped" class="text-slate-500 dark:text-slate-400"> · {{ fresh.skipped }} here already</span>
    </button>
    <p v-if="listNote" class="mt-2 text-sm text-slate-600 dark:text-slate-300" aria-live="polite">{{ listNote }}</p>

    <p class="mt-4 text-sm text-slate-600 dark:text-slate-300">
      Read a Google Doc for ideas. It is read-only: Cadence never changes anything in Google, and nothing is added from a document until you tap Keep.
    </p>

    <p v-if="!signedIn" class="mt-2 text-sm text-slate-600 dark:text-slate-300">Sign in to import.</p>
    <p v-else-if="status && !status.configured" class="mt-2 text-sm text-slate-600 dark:text-slate-300">Google is not set up on this server yet.</p>
    <template v-else-if="status">
      <button v-if="!status.connected || needsReconnect" class="mt-2 min-h-[44px] w-full rounded-xl border border-slate-200 text-sm dark:border-white/10" :disabled="busy" @click="connect">
        {{ status.connected ? 'Reconnect Google to import' : 'Connect Google' }}
      </button>
      <template v-if="status.connected">
        <button class="mt-2 min-h-[44px] w-full rounded-xl border border-slate-200 text-sm disabled:opacity-50 dark:border-white/10" :disabled="busy || !status.canImportDocs" @click="importDoc">Pick a Google Doc to read for ideas</button>
      </template>
    </template>
    <p v-else class="mt-2 text-sm text-slate-500 dark:text-slate-400">One moment…</p>

    <button v-if="graph.importedTaskCount" class="mt-3 min-h-[44px] w-full rounded-xl border border-slate-200 text-sm dark:border-white/10" @click="clearImported">
      Remove the {{ graph.importedTaskCount }} {{ graph.importedTaskCount === 1 ? 'idea' : 'ideas' }} imported from Google Tasks
    </button>

    <p v-if="note" class="mt-2 text-sm text-slate-600 dark:text-slate-300" aria-live="polite">{{ note }}</p>
    <ProposalCards v-if="docProposals.length" class="mt-3" :proposals="docProposals" :kept="kept" @keep="keep" />
  </div>
</template>

<script setup lang="ts">
/**
 * Settings: a pasted list of tasks, and the Google Doc import. A Doc picked with the Google Picker is read on the server and run through
 * extraction, and each proposal waits for a tap. Read-only. (The Tasks import was dropped; one button clears what it added.)
 */
import { computed, reactive, ref, watch } from 'vue';
import { aiFetch } from '~/lib/ai-client';
import { fetchGoogleDoc, getGoogleStatus, startGoogleConnect, type GoogleStatus } from '~/lib/google-import-client';
import { pickGoogleDoc } from '~/lib/google-picker';
import { importReply, readTaskList } from '~/lib/home/task-import';
import type { KeepChoice, LinkProposal, NodeProposal } from '~/lib/home/proposals';
import { useAppStore } from '~/stores/app';
import { useGraphStore } from '~/stores/graph';

const props = defineProps<{ signedIn: boolean }>();
const app = useAppStore();
const graph = useGraphStore();
const cfg = useRuntimeConfig();

// ── a pasted list ──
const list = ref('');
const listNote = ref('');
const found = computed(() => readTaskList(list.value));
const fresh = computed(() => graph.previewImport(found.value));
function addList() {
  const r = graph.importTasks(found.value);
  listNote.value = importReply(r.added, r.skipped);
  list.value = '';
}

const status = ref<GoogleStatus | null>(null);
const busy = ref(false);
const note = ref('');
const reconnectNeeded = ref(false);
const docProposals = ref<NodeProposal[]>([]);
const kept = reactive(new Map<string, string>());

const needsReconnect = computed(() => reconnectNeeded.value || (!!status.value?.connected && !status.value.canImportDocs));
const token = () => app.session?.access_token;

// The session can arrive after the sheet opens (right after Google sends the user back), so load when it does.
watch(() => props.signedIn, async (signedIn) => {
  if (!signedIn) return;
  const r = await getGoogleStatus(token());
  status.value = r.status === 'ok' ? r.data : { configured: false, connected: false, email: null, canImportDocs: false };
}, { immediate: true });

/** Send the browser to Google's consent screen (the server builds the URL and asks for every scope). */
async function connect() {
  busy.value = true;
  note.value = '';
  const r = await startGoogleConnect(token());
  busy.value = false;
  if (r.status === 'ok') { window.location.href = r.data.url; return; }
  note.value = r.status === 'failed' ? r.message : 'Sign in first.';
}

function clearImported() {
  const n = graph.removeImportedTasks();
  note.value = n ? `Removed ${n} ${n === 1 ? 'idea' : 'ideas'}.` : '';
}

async function importDoc() {
  const apiKey = String(cfg.public.googlePickerApiKey || '');
  const clientId = String(cfg.public.googleClientId || '');
  if (!apiKey || !clientId) { note.value = 'Reading documents needs a Google Picker API key on this server.'; return; }
  busy.value = true;
  note.value = '';
  docProposals.value = [];
  kept.clear();
  try {
    const fileId = await pickGoogleDoc({ clientId, apiKey });
    if (!fileId) return;
    const doc = await fetchGoogleDoc(fileId, token());
    if (doc.status === 'reconnect') { reconnectNeeded.value = true; note.value = doc.message; return; }
    if (doc.status !== 'ok') { note.value = doc.status === 'failed' ? doc.message : 'Sign in first.'; return; }
    const r = await aiFetch<{ ok: true; nodes: NodeProposal[]; links: LinkProposal[] }>('/api/ai/extract', { text: doc.data.text }, { accessToken: token() });
    if (r.status === 'off') { note.value = 'AI is switched off, so documents cannot be read for ideas.'; return; }
    if (r.status !== 'ok') { note.value = 'The AI is not available right now.'; return; }
    docProposals.value = r.data.nodes;
    const first = doc.data.truncated ? 'It was a long document, so only the first part was read. ' : '';
    note.value = r.data.nodes.length
      ? `${first}Here is what I found. Nothing is saved unless you keep it.`
      : `${first}Nothing clear to propose from that document.`;
  } catch {
    note.value = 'Google could not open the picker. Check your connection and try again.';
  } finally {
    busy.value = false;
  }
}

function keep(p: NodeProposal, choice: KeepChoice) {
  const id = graph.keepProposedNode(p, choice);
  if (id) kept.set(p.ref, id);
}
</script>
