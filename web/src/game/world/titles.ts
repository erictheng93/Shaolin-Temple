import type { MessageKey } from '../../i18n/index.ts'
import data from '../../../../shared/titles.json' with { type: 'json' }

export const tracks = data.tracks
export function isTitleTrack(id: unknown): id is string {
  return tracks.some(track => track.id === id)
}
export function tierOf(id: string, count: number, fast = false): number {
  const track = tracks.find(track => track.id === id)
  return track ? track.tiers.filter((limit, i) => count >= (fast ? i + 1 : limit)).length : 0
}

export function titleKey(track: string, tier: number): MessageKey {
  return `title.${track}.${tier}` as MessageKey
}
