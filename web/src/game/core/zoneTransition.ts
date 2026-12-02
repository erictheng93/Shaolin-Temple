/**
 * 場景轉場開始時對本機玩家的處理。不依賴 Three.js／DOM，GameCore 委派給它（zoneTransition.test.ts 直接測）。
 */

/** 鎖住移動到 `until`；閃身由動畫驅動位移，進入出入口後要停在觸發位置，所以取消它的片段。 */
export function freezeForZoneFade(local: { anim: { clip: string | null }; lockedUntil: number }, until: number): void {
  if (local.anim.clip === 'flash_step_left' || local.anim.clip === 'flash_step_right') local.anim.clip = null
  local.lockedUntil = until
}
