import type { GameplayModule } from '../types'

export const wandererKickModule: GameplayModule = {
  id: 'wanderer_kick',
  install(api) {
    const variants = ['wanderer_kick_left', 'wanderer_kick_right'] as const
    const off = variants.map(id => api.animations.registerClip(id, (rig, progress) => {
      rig.danceClip = id
      rig.danceProgress = progress
    }))
    off.push(api.actions.register({
      id: 'wanderer_kick', label: 'action.wandererKick', glyph: '踢',
      animation: variants[0], variants,
      cooldownMs: 850, durationMs: 850, locksMovement: true,
    }))
    return () => off.forEach(remove => remove())
  },
}
