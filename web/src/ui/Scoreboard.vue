<script setup lang="ts">
import { computed, onUnmounted, ref, watchEffect } from 'vue'
import type { UiState } from '../game/GameCore'
import { finishedLines, resultLines, roundStatus } from '../game/sports/roundUi'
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
/** 躲避球的計時與倒數在這裡每 0.1 秒自己走（UiState 是低頻摘要，只帶起算的時刻）。 */
const now = ref(performance.now())
let timer: ReturnType<typeof setInterval> | null = null
const stopTimer = () => {
  if (timer !== null) clearInterval(timer)
  timer = null
}
watchEffect(() => {
  const r = props.match.round
  stopTimer()
  if (r && (r.startedAt !== null || r.countdownEndsAt !== null)) timer = setInterval(() => (now.value = performance.now()), 100)
})
onUnmounted(stopTimer)
/** 躲避球：第一行是這一輪的狀態，第二行是已經打完的輪。 */
const round = computed(() => {
  const r = props.match.round
  return r ? { status: roundStatus(r, now.value), done: finishedLines(r, props.match.score) } : null
})
/** 結果：winner 0 龍、1 虎、2 平手 */
const banner = computed(() => {
  const r = props.match.result
  if (!r) return null
  const cls = r.winner === 2 ? 'draw' : r.winner === 0 ? 'dragon' : 'tiger'
  // 躲避球比平均每次命中的用時，比分大的不一定贏：橫幅顯示兩隊的時間，不顯示比分
  if (r.round) return { cls, text: '', lines: resultLines(r.winner, r.round, r.score) }
  const [a, b] = r.score
  if (r.winner === 2) return { cls, text: t('match.draw', { a, b }), lines: null }
  return { cls, text: t('match.won', { side: t(r.winner === 0 ? 'team.dragon' : 'team.tiger'), a, b }), lines: null }
})
/** 給螢幕閱讀器的播報：只有比分與結果（時鐘每秒變動，不放進 live 區域）。 */
const announcement = computed(() => {
  if (!show.value) return ''
  const b = banner.value
  if (b) return b.lines ? b.lines.join(' ') : b.text
  const [a, c] = props.match.score
  return `${t('team.short.dragon')} ${a} : ${c} ${t('team.short.tiger')}`
})
</script>

<template>
  <!-- 畫面上方中央（頂部列下方）：不擋點擊 -->
  <!-- live 區域要在文字改變之前就存在，所以放在 v-if 外面 -->
  <p class="sr-only" role="status" aria-live="polite">{{ announcement }}</p>
  <div v-if="show" class="board">
    <template v-if="banner && banner.lines">
      <p class="banner" :class="banner.cls">{{ banner.lines[0] }}</p>
      <p v-for="(l, i) in banner.lines.slice(1)" :key="i" class="sub">{{ l }}</p>
    </template>
    <p v-else-if="banner" class="banner" :class="banner.cls">{{ banner.text }}</p>
    <template v-else>
      <p class="score">
        <span class="side" :class="{ mine: match.myTeam === 1 }"><i class="chip dragon" aria-hidden="true"></i>{{ t('team.short.dragon') }}<i v-if="match.serving === 0" class="serve" role="img" :aria-label="t('serve.label')"></i></span>
        <b>{{ match.score[0] }}</b><span class="colon">:</span><b>{{ match.score[1] }}</b>
        <span class="side" :class="{ mine: match.myTeam === 2 }"><i v-if="match.serving === 1" class="serve" role="img" :aria-label="t('serve.label')"></i>{{ t('team.short.tiger') }}<i class="chip tiger" aria-hidden="true"></i></span>
      </p>
      <template v-if="round">
        <p class="sub">
          <template v-for="(s, i) in round.status" :key="i"><span v-if="i" aria-hidden="true"> · </span><span>{{ s }}</span></template>
        </p>
        <p v-for="(l, i) in round.done" :key="i" class="sub">{{ l }}</p>
      </template>
      <p v-else class="sub">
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
/* 發球方：隊名靠比分那一側的小圓點 */
.serve { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); }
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
