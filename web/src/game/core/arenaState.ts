import { normalizeArenaLayout } from '../world/arena'

/** 演武場目前的佈置（全房共用，不論玩家在哪個場景都記住）。不依賴 Three.js／DOM。 */
export class ArenaState {
  /** 一律是正規化後的值。 */
  layout = 0

  constructor(private readonly onChange: (layout: number) => void) {}

  /** welcome 時呼叫：伺服器佈置為 0 時不補送，所以先歸零再等補送。 */
  reset(): void {
    this.set(0)
  }

  /** 回傳是否改變；改變時通知。 */
  set(wire: number): boolean {
    const n = normalizeArenaLayout(wire)
    if (n === this.layout) return false
    this.layout = n
    this.onChange(n)
    return true
  }
}
