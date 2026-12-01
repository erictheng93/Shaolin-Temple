import type { GameplayModule } from '../types'

export const bearShakeModule: GameplayModule = {
  id: 'bear_shake',
  install(api) {
    const removeClip = api.animations.registerClip('bear_shake', (rig, progress) => {
      const time = progress * 2
      if (time < 0.4) {
        rig.danceClip = 'bear_shake_start'
        rig.danceProgress = time / 0.4
      } else if (time < 1.6) {
        rig.danceClip = 'bear_shake_loop'
        rig.danceProgress = (time - 0.4) / 1.2
      } else {
        rig.danceClip = 'bear_shake_end'
        rig.danceProgress = (time - 1.6) / 0.4
      }
    })
    const removeAction = api.actions.register({
      id: 'bear_shake',
      label: 'action.bearShake',
      glyph: '舞',
      animation: 'bear_shake',
      durationMs: 2000,
      cooldownMs: 2000,
    })
    return () => {
      removeClip()
      removeAction()
    }
  },
}
