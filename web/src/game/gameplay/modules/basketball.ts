import { smooth, type ClipFn } from '../../anim/AnimationSystem'
import { synthesizeBoard, synthesizeDribble, synthesizeRim, synthesizeSwish } from '../../audio/impacts'
import { FACE_SMILE } from '../../render/AvatarFactory'
import { ITEM_BASKETBALL } from '../../world/sports/basketball'
import type { GameplayModule } from '../types'

/** 投籃：前傾舉球（前 RAISE）→ 往上推出、後仰小跳（到 PUSH）→ 回正。角色沒有骨架，「手」由整尊的仰俯表現。 */
export const SHOOT_MS = 500
const RAISE = 0.35
const PUSH = 0.65
const LEAN_FORWARD = 0.12
const LEAN_BACK = 0.18
const HOP = 0.14

export const shootClip: ClipFn = (rig, p) => {
  if (p < RAISE) {
    rig.pivot.rotation.x = LEAN_FORWARD * smooth(p / RAISE)
  } else if (p < PUSH) {
    const e = smooth((p - RAISE) / (PUSH - RAISE))
    rig.pivot.rotation.x = LEAN_FORWARD - (LEAN_FORWARD + LEAN_BACK) * e
    rig.lift = HOP * Math.sin(Math.PI * e)
    rig.face = FACE_SMILE
  } else {
    rig.pivot.rotation.x = -LEAN_BACK * (1 - smooth((p - PUSH) / (1 - PUSH)))
  }
}

/**
 * 籃球：「投」（shoot）只在籃球比賽中（人在演武場）手上有球時出現，送出時帶出手方向 data.dir；是投籃還是傳球由伺服器依方向判斷。
 * 「拿」（撿球、抄球）與羽球共用 badminton 模組的 grab。運球、打框、打板、進球的聲音由 Sports 播，這裡只定義。
 */
export const basketballModule: GameplayModule = {
  id: 'basketball',
  install(api) {
    const off = [
      api.animations.registerClip('shoot', shootClip, true),
      api.audio.defineSfx('swish', (ctx) => synthesizeSwish(ctx)),
      api.audio.defineSfx('rim', (ctx) => synthesizeRim(ctx)),
      api.audio.defineSfx('board', (ctx) => synthesizeBoard(ctx)),
      api.audio.defineSfx('dribble', (ctx) => synthesizeDribble(ctx)),
      api.actions.register({
        id: 'shoot',
        label: 'action.shoot',
        glyph: '投',
        cooldownMs: 800,
        animation: 'shoot',
        durationMs: SHOOT_MS,
        shown: () => api.sport.current() === 'basketball' && api.sport.holding() === ITEM_BASKETBALL,
        data: () => ({ dir: Math.round(api.sport.aimDir() * 100) / 100 }),
      }),
    ]
    return () => off.forEach((fn) => fn())
  },
}
