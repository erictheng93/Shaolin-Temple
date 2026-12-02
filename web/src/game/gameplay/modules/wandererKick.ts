import { WANDERER_KICKS } from '../../render/monkMotion'
import type { GameplayModule } from '../types'

export const wandererKickModule: GameplayModule = {
  id: 'wanderer_kick',
  install(api) {
    const off = WANDERER_KICKS.map(id => api.animations.registerClip(id, (rig, progress) => {
      rig.motion = id
      rig.motionProgress = progress
    }))
    off.push(api.actions.register({
      id: 'wanderer_kick', label: 'action.wandererKick', glyph: '踢',
      animation: WANDERER_KICKS[0], variants: WANDERER_KICKS,
      cooldownMs: 850, durationMs: 850, locksMovement: true,
    }))
    return () => off.forEach(remove => remove())
  },
}
