<script setup lang="ts">
import { computed } from 'vue'
import type { UiState } from '../game/GameCore'
import { t } from '../i18n'

const props = defineProps<{ match: NonNullable<UiState['match']> }>()

const show = computed(() => props.match.on || props.match.result !== null)
const clock = computed(() => {
  const s = props.match.secsLeft
  return s === null ? null : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
})
const low = computed(() => props.match.secsLeft !== null && props.match.secsLeft <= 10)
const sub = computed(() =>
  [props.match.sport, props.match.target === null ? null : t('match.target', { n: props.match.target }), clock.value].filter(Boolean),
)
/** 結果：winner 0 龍、1 虎、2 平手 */
const banner = computed(() => {
  const r = props.match.result
  if (!r) return null
  const [a, b] = r.score
  if (r.winner === 2) return { cls: 'draw', text: t('match.draw', { a, b }) }
  const dragon = r.winner === 0
  return { cls: dragon ? 'dragon' : 'tiger', text: t('match.won', { side: t(dragon ? 'team.dragon' : 'team.tiger'), a, b }) }
})
</script>

<template>
  <!-- 畫面上方中央（頂部列下方）：不擋點擊 -->
  <div v-if="show" class="board" role="status" aria-live="polite">
    <p v-if="banner" class="banner" :class="banner.cls">{{ banner.text }}</p>
    <template v-else>
      <p class="score">
        <span class="side" :class="{ mine: match.myTeam === 1 }"><i class="chip dragon" aria-hidden="true"></i>{{ t('team.short.dragon') }}</span>
        <b>{{ match.score[0] }}</b><span class="colon">:</span><b>{{ match.score[1] }}</b>
        <span class="side" :class="{ mine: match.myTeam === 2 }">{{ t('team.short.tiger') }}<i class="chip tiger" aria-hidden="true"></i></span>
      </p>
      <p class="sub">
        <template v-for="(s, i) in sub" :key="i"><span v-if="i" aria-hidden="true"> · </span><span :class="{ low: low && s === clock }">{{ s }}</span></template>
      </p>
    </template>
  </div>
</template>

<style scoped>
.board {
  position: absolute;
  top: calc(max(12px, env(safe-area-inset-top)) + 52px);
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100% - 24px);
  padding: 6px 16px 7px;
  border-radius: 16px;
  border: 1px solid var(--line);
  background: var(--panel);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: var(--ink);
  text-align: center;
  pointer-events: none;
  z-index: 10;
  animation: board-in 0.3s ease-out;
}
@keyframes board-in { from { opacity: 0; } }
.score, .sub, .banner { margin: 0; }
.score {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-variant-numeric: tabular-nums;
  font-size: 1.3rem;
}
.score b { min-width: 1.2ch; font-size: 1.5rem; }
.colon { color: var(--ink-faint); }
.side {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.9rem;
  padding-bottom: 1px;
  border-bottom: 2px solid transparent;
}
.side.mine { border-bottom-color: var(--accent); }
.chip { width: 12px; height: 12px; border-radius: 3px; }
.chip.dragon { background: #b3261e; }
.chip.tiger { background: #1c1a1a; box-shadow: 0 0 0 1px rgba(244, 239, 230, 0.7); }
.sub { font-size: 0.78rem; color: var(--ink-soft); font-variant-numeric: tabular-nums; }
.low { color: #ff8a7a; font-weight: 700; }
.banner { white-space: nowrap; font-size: 1.5rem; font-weight: 700; padding: 4px 10px; font-variant-numeric: tabular-nums; }
.banner.dragon { color: #ff7d70; }
.banner.tiger { color: var(--ink); text-shadow: 0 0 6px rgba(244, 239, 230, 0.5); }
.banner.draw { color: var(--accent); }
@media (prefers-reduced-motion: reduce) { .board { animation: none; } }
@media (orientation: landscape) and (max-height: 500px) {
  .board { top: calc(max(8px, env(safe-area-inset-top)) + 44px); padding: 3px 12px 4px; }
  .score { font-size: 1.05rem; }
  .score b { font-size: 1.2rem; }
  .banner { font-size: 1.15rem; padding: 2px 8px; }
}
</style>
