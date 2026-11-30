import type { MessageKey } from '../../i18n'
import { ARENA_LAYOUT_COUNT } from '../net/protocol'

export interface ArenaLayoutDef {
  id: number
  key: 'empty' | 'football' | 'badminton' | 'basketball' | 'volleyball' | 'dodgeball'
  label: MessageKey
}

/** 演武場的場地佈置：索引即編號，只能加在尾端（與 ARENA_LAYOUT_COUNT、伺服器一起改）。 */
export const ARENA_LAYOUTS: readonly ArenaLayoutDef[] = [
  { id: 0, key: 'empty', label: 'arena.layout.empty' },
  { id: 1, key: 'football', label: 'arena.layout.football' },
  { id: 2, key: 'badminton', label: 'arena.layout.badminton' },
  { id: 3, key: 'basketball', label: 'arena.layout.basketball' },
  { id: 4, key: 'volleyball', label: 'arena.layout.volleyball' },
  { id: 5, key: 'dodgeball', label: 'arena.layout.dodgeball' },
]

/** 不認得的編號（之後新增佈置時的舊分頁）當作空場。 */
export function normalizeArenaLayout(n: number): number {
  return Number.isInteger(n) && n >= 0 && n < ARENA_LAYOUT_COUNT ? n : 0
}
