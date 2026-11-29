<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { UiAction } from '../game/GameCore'
import { t } from '../i18n'

const props = defineProps<{ actions: UiAction[] }>()
defineEmits<{ perform: [id: string] }>()

// 只有在有動作冷卻中時才計時，平常不佔用 CPU。
const now = ref(performance.now())
let timer: ReturnType<typeof setInterval> | null = null

function tick() {
  now.value = performance.now()
  if (!props.actions.some((a) => a.readyAt > now.value) && timer) {
    clearInterval(timer)
    timer = null
  }
}

watch(
  () => props.actions,
  (list) => {
    now.value = performance.now()
    if (!timer && list.some((a) => a.readyAt > now.value)) timer = setInterval(tick, 100)
  },
  { immediate: true },
)

// 按鈕超出寬度（窄螢幕）時可橫向捲動：在還有按鈕的那一側邊緣淡出，提示可以滑動。
const nav = ref<HTMLElement | null>(null)
// 動作平常收在左側，按「動作」鈕才向右展開。
const open = ref(false)
const fadeLeft = ref(false)
const fadeRight = ref(false)
function updateFade() {
  const el = nav.value
  if (!el) return
  fadeLeft.value = el.scrollLeft > 2
  fadeRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 2
}
const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateFade)
watch(nav, (el, old) => {
  if (old) resize?.unobserve(old)
  if (el) resize?.observe(el)
  updateFade()
})
watch(
  () => props.actions.length,
  () => void nextTick(updateFade),
)
onMounted(updateFade)

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  resize?.disconnect()
})

const progress = (a: UiAction) => (a.readyAt > now.value ? (a.readyAt - now.value) / a.cooldownMs : 0)
</script>

<template>
  <nav v-if="actions.length" class="bar" :class="{ open }" :aria-label="t('actions.label')">
    <button
      type="button"
      class="action toggle"
      :aria-expanded="open"
      aria-controls="action-items"
      @click="open = !open"
    >
      <span class="label">{{ t('actions.label') }}</span>
      <span class="chevron" aria-hidden="true">›</span>
    </button>
    <div
      id="action-items"
      ref="nav"
      class="items"
      :class="{ 'fade-left': fadeLeft, 'fade-right': fadeRight }"
      :inert="!open"
      @scroll.passive="updateFade"
    >
      <button
        v-for="a in actions"
        :key="a.id"
        type="button"
        class="action"
        :class="{ unavailable: a.unavailable }"
        :disabled="!a.unavailable && progress(a) > 0"
        :aria-disabled="a.unavailable ? 'true' : undefined"
        :title="a.unavailable"
        :style="{ '--p': a.unavailable ? 0 : progress(a) }"
        @click="$emit('perform', a.id)"
      >
        <span class="ring" aria-hidden="true" />
        <span v-if="a.glyph" class="glyph" aria-hidden="true">{{ a.glyph }}</span>
        <span class="label">{{ a.label }}</span>
      </button>
    </div>
  </nav>
</template>

<style scoped>
.bar {
  --gap: 10px;
  --size: 64px;
  position: absolute;
  left: calc(12px + env(safe-area-inset-left));
  bottom: max(16px, env(safe-area-inset-bottom));
  display: flex;
  padding: 8px;
  max-width: calc(100% - 24px - env(safe-area-inset-left) - env(safe-area-inset-right));
  border-radius: 999px;
  background: var(--panel);
  border: 1px solid var(--line);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  scrollbar-width: none;
  overscroll-behavior-x: contain;
}

.items {
  display: flex;
  gap: var(--gap);
  /* 收合時寬度為 0；展開時最多到列的剩餘寬度，放不下時橫向捲動 */
  max-width: 0;
  opacity: 0;
  overflow-x: auto;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
  transition: max-width 0.3s ease, opacity 0.2s, margin-left 0.3s ease;
}

.bar.open .items {
  max-width: 100vw;
  margin-left: var(--gap);
  opacity: 1;
}

.items::-webkit-scrollbar {
  display: none;
}

.chevron {
  font-size: 1rem;
  line-height: 1;
  transition: transform 0.3s;
}

.bar.open .chevron {
  transform: rotate(180deg);
}

/* 還有按鈕在畫面外的一側淡出 */
.items.fade-right {
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
}

.items.fade-left {
  -webkit-mask-image: linear-gradient(to left, #000 calc(100% - 36px), transparent);
  mask-image: linear-gradient(to left, #000 calc(100% - 36px), transparent);
}

.items.fade-left.fade-right {
  -webkit-mask-image: linear-gradient(to right, transparent, #000 36px, #000 calc(100% - 36px), transparent);
  mask-image: linear-gradient(to right, transparent, #000 36px, #000 calc(100% - 36px), transparent);
}

.action {
  position: relative;
  flex: none;
  display: grid;
  place-items: center;
  align-content: center;
  gap: 2px;
  width: var(--size);
  height: var(--size);
  border-radius: 50%;
  border: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.06);
  transition: background 0.2s, transform 0.12s;
}

.action:hover:not(:disabled) {
  background: rgba(214, 180, 110, 0.22);
}

.action:active:not(:disabled) {
  transform: scale(0.95);
}

.action:disabled {
  cursor: default;
  color: var(--ink-faint);
}

/* 目前場景不能用：變暗但仍可按，按下時由遊戲核心提示原因（手機沒有滑鼠提示） */
.action.unavailable {
  color: var(--ink-faint);
  opacity: 0.55;
  border-style: dashed;
}

/* 冷卻遮罩：--p 從 1 降到 0 */
.ring {
  position: absolute;
  inset: -1px;
  border-radius: 50%;
  background: conic-gradient(rgba(0, 0, 0, 0.45) calc(var(--p) * 360deg), transparent 0);
  pointer-events: none;
}

.glyph {
  font-size: 1.3rem;
  line-height: 1;
}

.label {
  font-size: 0.75rem;
  letter-spacing: 0.1em;
}

/* 英文、越南文的標籤較長：縮小字級、取消字距，最多兩行置中（按鈕是圓形，寬度約 50px） */
.label:is(:lang(en), :lang(vi)) {
  max-width: 54px;
  font-size: 0.64rem;
  line-height: 1.1;
  letter-spacing: 0;
  text-align: center;
}

.label:lang(ja) {
  font-size: 0.7rem;
  letter-spacing: 0.02em;
}

/* 手機直式：五個按鈕在 390 寬（含 360 寬）排得下；更窄時可橫向捲動 */
@media (max-width: 420px) {
  .bar {
    --gap: 8px;
    --size: 60px;
    padding: 7px;
  }
}

@media (max-width: 370px) {
  .bar {
    --gap: 6px;
    --size: 56px;
  }
}

/* 橫向矮畫面：按鈕縮小（仍 ≥ 44px），左側讓給搖桿提示圈、右側讓給說話與上車鈕，放不下時橫向捲動 */
@media (orientation: landscape) and (max-height: 500px) {
  .bar {
    --gap: 8px;
    --size: 52px;
    left: calc(160px + env(safe-area-inset-left));
    bottom: max(12px, env(safe-area-inset-bottom));
    padding: 6px;
    max-width: calc(100% - 320px - env(safe-area-inset-left) - env(safe-area-inset-right));
  }
}
</style>
