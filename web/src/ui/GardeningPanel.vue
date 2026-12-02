<script setup lang="ts">
import { ref, watchPostEffect } from 'vue'
import type { UiState } from '../game/GameCore'
import { t } from '../i18n'

const props = defineProps<{ gardening: UiState['gardening']; rideShortcut: boolean }>()
const emit = defineEmits<{ open: []; close: []; exchange: []; release: []; sweep: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)

watchPostEffect(() => {
  const el = dialog.value
  if (el && props.gardening.shedOpen !== el.open) {
    if (props.gardening.shedOpen) el.showModal()
    else el.close()
  }
})
</script>

<template>
  <div v-if="gardening.canRelease || gardening.nearShed || gardening.canSweep || gardening.stroke" class="prompt" @keydown.space.stop @keyup.space.stop>
    <button v-if="gardening.nearShed && !gardening.stroke" class="icon-btn" type="button" @click="emit('open')">
      <kbd v-if="!rideShortcut" aria-hidden="true">E</kbd>{{ t('garden.shed') }}
    </button>
    <button v-if="gardening.canRelease" class="icon-btn" type="button" @click="emit('release')">
      <kbd v-if="!rideShortcut" aria-hidden="true">E</kbd>{{ gardening.recipient ? t('garden.give', { name: gardening.recipient }) : t('garden.drop') }}
    </button>
    <button v-if="gardening.canSweep && !gardening.stroke" class="icon-btn" type="button" @click="emit('sweep')">
      {{ t('garden.sweep') }}
    </button>
    <span v-if="gardening.stroke" class="stroke" role="status">{{ t('garden.sweeping', { stroke: gardening.stroke }) }}</span>
  </div>

  <dialog ref="dialog" aria-labelledby="shed-title" @cancel.prevent="emit('close')" @keydown.stop @keyup.stop @click.self="emit('close')">
    <section class="shelf">
      <header>
        <h2 id="shed-title">{{ t('garden.shed') }}</h2>
        <button class="close" type="button" :aria-label="t('ride.modal.close')" @click="emit('close')">×</button>
      </header>
      <button class="tool" type="button" @click="emit('exchange')">
        <span class="broom" aria-hidden="true">🧹</span>
        <strong>{{ t('garden.broom') }}</strong>
        <span class="choice">{{ t(gardening.hasBroom ? 'garden.return' : 'garden.take') }}</span>
      </button>
    </section>
  </dialog>
</template>

<style scoped>
.prompt {
  position: absolute;
  left: var(--gardening-x, -9999px);
  top: var(--gardening-y, -9999px);
  transform: translate(-50%, -100%);
  display: flex;
  gap: 4px;
  align-items: center;
  z-index: 9;
  white-space: nowrap;
}

.prompt button, .stroke {
  background: var(--panel-strong);
  border: 1px solid var(--accent);
  border-radius: 999px;
  color: var(--ink);
  padding: 0 14px;
  font-size: .9rem;
}

.prompt button { display: inline-flex; align-items: center; gap: .45rem; }
.stroke { padding-block: 6px; }
kbd { padding: 1px 5px; border: 1px solid var(--line); border-radius: 4px; font-size: .75rem; }
@media (pointer: coarse) { kbd { display: none; } }

dialog {
  padding: 0;
  width: min(360px, calc(100% - 32px));
  color: #352a1d;
  background: #f4ecda;
  border: 1px solid #bfa77a;
  border-radius: var(--radius);
  box-shadow: 0 12px 42px #17140e66;
}
dialog::backdrop { background: #15120d80; }
.shelf { padding: 14px 20px 22px; }
header, .tool { display: flex; align-items: center; }
header { justify-content: space-between; margin-bottom: 12px; }
h2 { margin: 0; font: bold 1.4rem var(--font-title); }
.close { width: 44px; height: 44px; background: transparent; border: 0; font-size: 1.6rem; }
.tool { width: 100%; gap: 12px; padding: 12px; border: 1px solid #ae9970; border-radius: 8px; background: #fffbf1; }
.tool:disabled { color: #51483b; cursor: default; }
.broom { font-size: 2rem; }
.choice { margin-inline-start: auto; color: #645134; font-size: .85rem; }
</style>
