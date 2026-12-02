import type { RideUi } from '../vehicles/Vehicles'

/**
 * 掃帚的純邏輯：挑選交接對象、套用下行 broom 訊息、E 鍵該做哪一件事。
 * 不依賴 Three.js／DOM，GameCore 委派給它（broom.test.ts 直接測這份程式）。
 */

/** 可以接掃帚的遠端玩家（Players 的 RemotePlayer 需要的欄位）。 */
export interface BroomCandidate {
  id: string
  x: number
  z: number
  zone: string
  broom: boolean
  avatar: { root: { visible: boolean } }
  anim: { clip: string | null }
}

/** 兩公尺內（含）最近、空手、在庭院、看得見、沒騎車、沒在被撞飛的遠端玩家；沒有就是 null。 */
export function pickBroomRecipient<T extends BroomCandidate>(
  x: number, z: number, remotes: Iterable<T>, riding: (id: string) => unknown,
): T | null {
  let nearest: T | null = null
  let range = 2
  for (const other of remotes) {
    if (other.broom || other.zone !== 'courtyard' || !other.avatar.root.visible ||
        riding(other.id) || other.anim.clip?.startsWith('knocked')) continue
    const distance = Math.hypot(other.x - x, other.z - z)
    if (distance <= range) {
      nearest = other
      range = distance
    }
  }
  return nearest
}

/** 套用下行 broom 訊息：更新送出者與接收者的遠端旗標，回傳本機新的 hasBroom（送出者、接收者、旁觀三種視角）。 */
export function applyBroomMessage(
  m: { id: string; held: boolean; to?: string }, selfId: string | null, hasBroom: boolean,
  remotes: ReadonlyMap<string, { broom: boolean }>,
): boolean {
  if (m.id === selfId) hasBroom = m.held
  const sender = remotes.get(m.id)
  if (sender) sender.broom = m.held
  if (m.to) {
    if (m.to === selfId) hasBroom = true
    const recipient = remotes.get(m.to)
    if (recipient) recipient.broom = true
  }
  return hasBroom
}

/** E 鍵的結果：上下車、打開工具間、交接或丟下掃帚，或其他（演武場次要動作或上下車，由 GameCore 決定）。 */
export type BroomInteract = 'ride' | 'shed' | 'release' | 'other'

/** 車輛互動共用 E 鍵：空車旁上車，車檔前領車。 */
export function hasRideShortcut(ride: Pick<RideUi, 'nearCar' | 'booth'>): boolean {
  return ride.nearCar || ride.booth !== null
}

/** E 鍵的優先順序。條件以函式傳入，照原本的順序且只在需要時才算。 */
export function broomInteract(hasBroom: boolean, s: {
  ride: () => Pick<RideUi, 'nearCar' | 'booth'>
  nearShed: () => boolean
  canGarden: () => boolean
}): BroomInteract {
  if (hasBroom && hasRideShortcut(s.ride())) return 'ride'
  if (s.nearShed()) return 'shed'
  if (hasBroom && s.canGarden()) return 'release'
  return 'other'
}
