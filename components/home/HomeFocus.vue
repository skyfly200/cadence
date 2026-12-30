<template>
  <div v-if="item" class="fixed inset-0 z-40 grid place-items-center bg-sage px-6 text-slate-800 dark:bg-dusk dark:text-slate-100" role="dialog" aria-modal="true" aria-label="One task">
    <button class="absolute left-4 top-4 flex min-h-[44px] items-center gap-1 rounded-xl px-3 text-sm text-slate-600 hover:bg-white/60 dark:text-slate-300 dark:hover:bg-white/5" @click="$emit('close')"><ChevronLeft class="size-4" />Today</button>
    <div class="w-full max-w-lg text-center">
      <h1 class="break-words font-serif text-3xl leading-tight">{{ item.title }}</h1>
      <p v-if="item.minutes" class="mt-3 text-slate-500 dark:text-slate-400">{{ formatLength(item.minutes) }}</p>
      <button ref="doneButton" class="mt-10 min-h-[52px] w-full rounded-2xl bg-ember text-lg font-semibold text-white" @click="$emit('done', item.id)">Done</button>
      <button class="mt-2 min-h-[44px] w-full rounded-2xl text-sm text-slate-600 hover:bg-white/60 dark:text-slate-300 dark:hover:bg-white/5" @click="$emit('stop', item.id)">Stop for now</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ChevronLeft } from 'lucide-vue-next';
import { formatLength, type DayItem } from '~/lib/home/day';

/** One task and nothing else, from Start on the day screen. Closing it leaves the task started. */
const props = defineProps<{ item: DayItem | null }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'done', id: string): void; (e: 'stop', id: string): void }>();
const doneButton = ref<HTMLButtonElement | null>(null);
watch(() => props.item?.id, async (id) => { if (id) { await nextTick(); doneButton.value?.focus(); } });
const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && props.item) emit('close'); };
onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));
</script>
