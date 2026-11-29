import { smooth, type ClipFn } from '../../anim/AnimationSystem'
import { synthesizeDrum, synthesizeKick } from '../../audio/impacts'
import { FACE_SMILE } from '../../render/AvatarFactory'
import type { GameplayModule } from '../types'

/** 踢球：後仰抬腳（前 WIND）→ 前傾出腳（到 STRIKE）→ 輕跳一下回正。 */
export const KICK_MS = 400
const WIND = 0.3
const STRIKE = 0.55
const LEAN_BACK = 0.25
const LEAN_FORWARD = 0.3
const HOP = 0.1
/** 遠端玩家踢球聲聽得到的距離（公尺），同 GameCore 的 SFX_HEARING_RANGE。 */
const HEARING_RANGE = 28

export const kickClip: ClipFn = (rig, p) => {
  if (p < WIND) {
    rig.pivot.rotation.x = -LEAN_BACK * smooth(p / WIND)
  } else if (p < STRIKE) {
    rig.pivot.rotation.x = -LEAN_BACK + (LEAN_BACK + LEAN_FORWARD) * smooth((p - WIND) / (STRIKE - WIND))
    rig.face = FACE_SMILE
  } else {
    const q = (p - STRIKE) / (1 - STRIKE)
    rig.pivot.rotation.x = LEAN_FORWARD * (1 - smooth(q))
    rig.lift = 4 * HOP * q * (1 - q)
  }
}

/**
 * 足球：動作「踢」只在人在演武場、足球比賽進行中時出現（shown）；送出時帶出腳方向 data.dir（按下那一刻）。
 * 帶球是走路碰到球（伺服器判斷，本機預測在 sports/Sports.ts），不是動作。
 * 踢球聲只在伺服器確認踢到時播：本機在 ack ok（onConfirmed），遠端玩家在收到動作時依距離衰減。
 * 進球的大鼓（drum）由 Sports 在收到 score 時播。
 */
export const footballModule: GameplayModule = {
  id: 'football',
  install(api) {
    const off = [
      api.animations.registerClip('kick', kickClip, true),
      api.audio.defineSfx('kick', (ctx) => synthesizeKick(ctx)),
      api.audio.defineSfx('drum', (ctx) => synthesizeDrum(ctx)),
      api.actions.register({
        id: 'kick',
        label: 'action.kick',
        glyph: '踢',
        cooldownMs: 600,
        animation: 'kick',
        durationMs: KICK_MS,
        shown: () => api.sport.current() === 'football',
        data: () => ({ dir: Math.round(api.sport.aimDir() * 100) / 100 }),
        onConfirmed: () => api.audio.play('kick'),
      }),
      api.events.on('actionPerformed', (e) => {
        if (e.local || e.actionId !== 'kick') return
        const me = api.playerPosition('local')
        if (!me || me.zone !== e.zone) return
        const d = Math.hypot(e.x - me.x, e.z - me.z)
        api.audio.play('kick', { gain: Math.max(0, 1 - d / HEARING_RANGE) * 0.7 })
      }),
    ]
    return () => off.forEach((fn) => fn())
  },
}
