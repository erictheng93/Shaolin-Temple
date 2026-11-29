import { smooth, type ClipFn } from '../../anim/AnimationSystem'
import { synthesizeRacket } from '../../audio/impacts'
import { FACE_SMILE } from '../../render/AvatarFactory'
import { ITEM_RACKET } from '../../world/sports/badminton'
import type { GameplayModule } from '../types'

/** 揮拍：整尊往拿拍那側扭、後仰引拍（前 WIND）→ 往前扭轉、前傾揮出（到 STRIKE）→ 回正。角色沒有骨架，球拍跟著 propAngle 揮。 */
export const SWING_MS = 400
const WIND = 0.35
const STRIKE = 0.6
const TWIST_BACK = 0.45
const TWIST_FORWARD = 0.4
const LEAN_BACK = 0.12
const LEAN_FORWARD = 0.22
const RACKET_BACK = -0.7
const RACKET_FORWARD = 1.1
const HOP = 0.06
/** 拿／放球拍：微微前傾伸手再收回。 */
export const GRAB_MS = 300
const GRAB_LEAN = 0.25
/** 遠端玩家擊拍聲聽得到的距離（公尺），同 GameCore 的 SFX_HEARING_RANGE。 */
const HEARING_RANGE = 28

export const swingClip: ClipFn = (rig, p) => {
  if (p < WIND) {
    const e = smooth(p / WIND)
    rig.pivot.rotation.y = TWIST_BACK * e
    rig.pivot.rotation.x = -LEAN_BACK * e
    rig.propAngle = RACKET_BACK * e
  } else if (p < STRIKE) {
    const e = smooth((p - WIND) / (STRIKE - WIND))
    rig.pivot.rotation.y = TWIST_BACK - (TWIST_BACK + TWIST_FORWARD) * e
    rig.pivot.rotation.x = -LEAN_BACK + (LEAN_BACK + LEAN_FORWARD) * e
    rig.propAngle = RACKET_BACK + (RACKET_FORWARD - RACKET_BACK) * e
    rig.lift = HOP * Math.sin(Math.PI * e)
    rig.face = FACE_SMILE
  } else {
    const k = 1 - smooth((p - STRIKE) / (1 - STRIKE))
    rig.pivot.rotation.y = -TWIST_FORWARD * k
    rig.pivot.rotation.x = LEAN_FORWARD * k
    rig.propAngle = RACKET_FORWARD * k
  }
}

export const grabClip: ClipFn = (rig, p) => {
  rig.pivot.rotation.x = GRAB_LEAN * Math.sin(Math.PI * p)
}

/**
 * 羽球：「擊」只在羽球比賽中（人在演武場）而且手上有球拍時出現，送出時帶出手方向 data.dir；
 * 「拿」只在羽球比賽中、本機靠近球拍架時出現（桌機是 E 鍵，GameCore 的 onKey）。拿拍是持續狀態（hold，Sports 記），不是動作片段。
 * 擊拍聲只在伺服器確認擊中時播：本機在 ack ok（onConfirmed），遠端玩家在收到動作時依距離衰減。
 * 得分的大鼓（drum）由足球模組定義、Sports 在收到 score 時播。沒拿拍按 F 的提示在 GameCore（Sports.primaryHint）。
 */
export const badmintonModule: GameplayModule = {
  id: 'badminton',
  install(api) {
    const off = [
      api.animations.registerClip('swing', swingClip, true),
      api.animations.registerClip('grab', grabClip, true),
      api.audio.defineSfx('racket', (ctx) => synthesizeRacket(ctx)),
      api.actions.register({
        id: 'hit',
        label: 'action.hit',
        glyph: '擊',
        cooldownMs: 500,
        animation: 'swing',
        durationMs: SWING_MS,
        shown: () => api.sport.current() === 'badminton' && api.sport.holding() === ITEM_RACKET,
        data: () => ({ dir: Math.round(api.sport.aimDir() * 100) / 100 }),
        onConfirmed: () => api.audio.play('racket'),
      }),
      api.actions.register({
        id: 'grab',
        label: 'action.grab',
        glyph: '拿',
        cooldownMs: 500,
        animation: 'grab',
        durationMs: GRAB_MS,
        shown: () => api.sport.current() === 'badminton' && api.sport.nearRack(),
      }),
      api.events.on('actionPerformed', (e) => {
        if (e.local || e.actionId !== 'hit') return
        const me = api.playerPosition('local')
        if (!me || me.zone !== e.zone) return
        const d = Math.hypot(e.x - me.x, e.z - me.z)
        api.audio.play('racket', { gain: Math.max(0, 1 - d / HEARING_RANGE) * 0.7 })
      }),
    ]
    return () => off.forEach((fn) => fn())
  },
}
