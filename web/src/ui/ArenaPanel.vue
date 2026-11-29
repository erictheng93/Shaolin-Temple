<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { UiState } from '../game/GameCore'
import { t } from '../i18n'

defineProps<{ arena: NonNullable<UiState['arena']>; match: NonNullable<UiState['match']> }>()
const emit = defineEmits<{ pick: [id: number]; match: []; team: [team: number] }>()

// 隊伍編號：0 觀戰、1 龍隊、2 虎隊
const TEAMS = [
  { id: 1, label: 'team.dragon', cls: 'dragon' },
  { id: 2, label: 'team.tiger', cls: 'tiger' },
  { id: 0, label: 'team.watch', cls: 'watch' },
] as const

const open = ref(false)
const root = ref<HTMLElement | null>(null)

const onKey = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && open.value) open.value = false
}
const onDown = (e: PointerEvent) => {
  if (open.value && root.value && !root.value.contains(e.target as Node)) open.value = false
}
onMounted(() => {
  window.addEventListener('keydown', onKey)
  window.addEventListener('pointerdown', onDown)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('pointerdown', onDown)
})
const pick = (id: number) => {
  open.value = false
  emit('pick', id)
}
</script>

<template>
  <!-- 右側欄、說話按鈕上方（與庭院的上車／廟會同一格，兩者不會同時出現） -->
  <div ref="root" class="arena-box">
    <ul v-if="open" class="arena-list" role="group" :aria-label="t('arena.button')">
      <li v-for="l in arena.layouts" :key="l.id">
        <button type="button" class="arena-item" :aria-pressed="l.id === arena.layout" @click="pick(l.id)">{{ l.label }}</button>
      </li>
    </ul>
    <div class="team" role="group" :aria-label="t('team.pick')">
      <button v-for="tm in TEAMS" :key="tm.id" type="button" class="team-btn" :class="tm.cls" :aria-pressed="match.myTeam === tm.id" @click="emit('team', tm.id)">
        <i class="dot" aria-hidden="true"></i>{{ t(tm.label) }}
      </button>
    </div>
    <div class="btns">
      <!-- 以伺服器廣播為準：只送出，不自己改狀態 -->
      <button v-if="match.canStart" type="button" class="arena-btn match-btn" :class="{ on: match.on }" @click="emit('match')">{{ t(match.on ? 'match.stop' : 'match.start') }}</button>
      <button type="button" class="arena-btn" :aria-expanded="open" @click="open = !open">{{ t('arena.button') }}</button>
    </div>
  </div>
</template>

<style scoped>
.arena-box {
  position: absolute;
  right: max(12px, env(safe-area-inset-right));
  bottom: calc(max(16px, env(safe-area-inset-bottom)) + 140px + var(--jump-slot, 0px));
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  z-index: 10;
}
.arena-btn {
  min-width: 44px;
  height: 44px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--accent);
  background: var(--panel);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  font-size: 0.9rem;
  color: var(--ink);
  cursor: pointer;
}
.arena-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 6px;
  list-style: none;
  border-radius: 16px;
  border: 1px solid var(--line);
  background: var(--panel);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
}
.arena-item {
  width: 100%;
  min-height: 40px;
  padding: 0 14px;
  border: 1px solid transparent;
  border-radius: 12px;
  background: none;
  color: var(--ink);
  font-size: 0.9rem;
  text-align: left;
  cursor: pointer;
}
.arena-item[aria-pressed='true'] { border-color: var(--accent); font-weight: 700; }
.arena-btn:focus-visible, .arena-item:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.btns { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
.match-btn { border-color: var(--line); }
.match-btn.on { border-color: var(--accent); }
.team {
  display: flex;
  padding: 3px;
  gap: 3px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--panel);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
}
.team-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 44px;
  padding: 0 11px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: none;
  color: var(--ink);
  font-size: 0.85rem;
  white-space: nowrap;
  cursor: pointer;
}
.dot { width: 10px; height: 10px; border-radius: 50%; background: var(--ink-faint); }
.team-btn.dragon .dot { background: #b3261e; }
.team-btn.tiger .dot { background: #1c1a1a; box-shadow: 0 0 0 1px rgba(244, 239, 230, 0.7); }
.team-btn[aria-pressed='true'] { font-weight: 700; }
.team-btn.dragon[aria-pressed='true'] { background: #b3261e; border-color: #e06a60; }
.team-btn.tiger[aria-pressed='true'] { background: #1c1a1a; border-color: rgba(244, 239, 230, 0.7); }
.team-btn.watch[aria-pressed='true'] { background: rgba(244, 239, 230, 0.2); border-color: var(--ink-soft); }
.team-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
/* 橫向矮畫面：與上車按鈕同一格（右側欄由下往上：說話 → 場地） */
@media (orientation: landscape) and (max-height: 500px) {
  .arena-box { bottom: calc(max(12px, env(safe-area-inset-bottom)) + 52px + var(--jump-slot, 0px)); }
  /* 比賽與場地按鈕並排；高度縮到 40px */
  .btns { flex-direction: row; }
  .arena-btn { height: 40px; }
  .team-btn { min-height: 40px; padding: 0 9px; }
  .arena-list { max-height: calc(100vh - 140px); overflow-y: auto; }
}
</style>
