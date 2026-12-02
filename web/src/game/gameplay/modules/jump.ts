import { FLASH_STEPS } from '../../render/monkMotion'
import type { ClipFn } from '../../anim/AnimationSystem'
import { FACE_SMILE } from '../../render/AvatarFactory'
import type { GameplayModule } from '../types'

/** 跳躍：蹲一下（前 CROUCH）→ 騰空（拋物線，最高 JUMP_HEIGHT 公尺）→ 落地再蹲一下（最後 CROUCH）。 */
export const JUMP_MS = 650
const CROUCH = 0.15
const JUMP_HEIGHT = 0.45
const CROUCH_DROP = 0.08

export const jumpClip: ClipFn = (rig, p) => {
  rig.motion = 'jump'
  rig.motionProgress = p
  const air = (p - CROUCH) / (1 - 2 * CROUCH)
  if (air > 0 && air < 1) {
    rig.lift = 4 * JUMP_HEIGHT * air * (1 - air)
    // 蹬離地面後收身前傾，下降時逐漸伸展，為著地做準備。
    const tuck = Math.sin(Math.PI * air) ** 2
    rig.pivot.position.y += 0.055 * Math.sin(2 * Math.PI * air) - 0.075 * tuck
    rig.pivot.rotation.x = 0.16 * tuck
    rig.face = FACE_SMILE
  } else {
    const q = air <= 0 ? p / CROUCH : (p - (1 - CROUCH)) / CROUCH
    rig.pivot.position.y -= Math.sin(Math.PI * q) * CROUCH_DROP
  }
}

/**
 * 跳躍：純外觀（角色離地、影子留在地面），不改碰撞與位置，可以邊走邊跳、不鎖定移動。
 * 桌機按空白鍵（GameCore 的 onKey），觸控裝置按動作列的按鈕。冷卻 800 ms 讓伺服器 action 限速（每秒 2 則）有餘裕。
 */
export const jumpModule: GameplayModule = {
  id: 'jump',
  install(api) {
    const off = [
      api.animations.registerClip('jump', jumpClip, true),
      api.actions.register({
        id: 'jump',
        label: 'action.jump',
        glyph: '躍',
        cooldownMs: 800,
        animation: 'jump',
        durationMs: JUMP_MS,
      }),
    ]
    for (const id of FLASH_STEPS) {
      off.push(api.animations.registerClip(id, (rig, progress) => {
        rig.motion = id
        rig.motionProgress = progress
      }, true))
    }
    off.push(api.actions.register({
      id: 'flash_step', label: 'action.flashStep', glyph: '閃',
      animation: FLASH_STEPS[0], variants: FLASH_STEPS,
      durationMs: 600, cooldownMs: 800, locksMovement: true,
    }))
    return () => off.forEach((fn) => fn())
  },
}
