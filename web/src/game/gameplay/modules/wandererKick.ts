import type { GameplayModule } from '../types'

export const wandererKickModule: GameplayModule = {
  id: 'wanderer_kick',
  install(api) {
    const off = (['left', 'right'] as const).flatMap(side => {
      const id = `wanderer_kick_${side}`
      return [
        api.animations.registerClip(id, (rig, progress) => {
          rig.danceClip = id
          rig.danceProgress = progress
        }),
        api.actions.register({
          id, label: side === 'left' ? 'action.kickLeft' : 'action.kickRight',
          glyph: side === 'left' ? '左' : '右', animation: id,
          cooldownMs: 850, durationMs: 850, locksMovement: true,
        }),
      ]
    })
    return () => off.forEach(remove => remove())
  },
}
