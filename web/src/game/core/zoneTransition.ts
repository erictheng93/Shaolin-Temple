/**
 * 場景轉場開始時對本機玩家的處理。不依賴 Three.js／DOM，GameCore 委派給它（zoneTransition.test.ts 直接測）。
 */

/** 鎖住移動到 `until`；閃身由動畫驅動位移，進入出入口後要停在觸發位置，所以取消它的片段。 */
export function freezeForZoneFade(local: { anim: { clip: string | null }; lockedUntil: number }, until: number): void {
  if (local.anim.clip === 'flash_step_left' || local.anim.clip === 'flash_step_right') local.anim.clip = null
  local.lockedUntil = until
}

/** 場景轉場的計時：淡出（fadeMs）→ swap → 停留（holdMs）→ done。welcome 到達時以 cancel 放棄，伺服器的位置為準。 */
export class ZoneFade {
  active = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly fadeMs: number,
    private readonly holdMs: number,
  ) {}

  start(local: Parameters<typeof freezeForZoneFade>[0], now: number, swap: () => void, done: () => void): void {
    this.active = true
    freezeForZoneFade(local, now + this.fadeMs * 2 + this.holdMs)
    this.timer = setTimeout(() => {
      swap()
      this.timer = setTimeout(() => {
        this.active = false
        done()
      }, this.holdMs)
    }, this.fadeMs)
  }

  /** 沒有轉場時不動作：其他來源的移動鎖定要留著。 */
  cancel(local: { lockedUntil: number }): void {
    if (!this.active) return
    if (this.timer) clearTimeout(this.timer)
    this.active = false
    local.lockedUntil = 0
  }
}
