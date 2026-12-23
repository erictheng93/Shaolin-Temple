import { smooth, type ClipFn } from '../../anim/AnimationSystem'
import { synthesizeRacket, synthesizeSlap } from '../../audio/impacts'
import { FACE_SMILE } from '../../render/AvatarFactory'
import { ITEM_RACKET } from '../../world/sports/badminton'
import { ITEM_BASKETBALL } from '../../world/sports/basketball'
import type { GameplayModule } from '../types'

/** 揮拍：整尊往拿拍那側扭、後仰引拍（前 WIND）→ 往前扭轉、前傾揮出（到 STRIKE）→ 回正。角色沒有骨架，球拍跟著 propAngle 揮。 */
export const SWING_MS = 400
// 球在按下後約一個來回延遲就飛出去，所以引拍要短：40 ms 引拍、120 ms 揮到擊球點
const WIND = 0.1
const STRIKE = 0.3
const TWIST_BACK = 0.45
const TWIST_FORWARD = 0.4
const LEAN_BACK = 0.12
const LEAN_FORWARD = 0.22
const RACKET_BACK = -0.7
const RACKET_FORWARD = 1.1
const HOP = 0.06
/** 排球擊球：雙手上舉、後仰（前 V_RAISE）→ 往前推、前傾小跳（到 V_PUSH）→ 回正。角色沒有骨架，「手」由整尊的仰俯表現。 */
export const VOLLEY_HIT_MS = 450
const V_RAISE = 0.3
const V_PUSH = 0.6
const V_LEAN_BACK = 0.22
const V_LEAN_FORWARD = 0.28
const V_HOP = 0.12
/** 「擊」由羽球與排球共用：動作長度取兩者較長的；羽球的揮拍只用前 SWING_MS，之後維持回正的姿勢。 */
export const HIT_MS = Math.max(SWING_MS, VOLLEY_HIT_MS)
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

export const volleyHitClip: ClipFn = (rig, p) => {
  if (p < V_RAISE) {
    rig.pivot.rotation.x = -V_LEAN_BACK * smooth(p / V_RAISE)
  } else if (p < V_PUSH) {
    const e = smooth((p - V_RAISE) / (V_PUSH - V_RAISE))
    rig.pivot.rotation.x = -V_LEAN_BACK + (V_LEAN_BACK + V_LEAN_FORWARD) * e
    rig.lift = V_HOP * Math.sin(Math.PI * e)
    rig.face = FACE_SMILE
  } else {
    rig.pivot.rotation.x = V_LEAN_FORWARD * (1 - smooth((p - V_PUSH) / (1 - V_PUSH)))
  }
}

export const grabClip: ClipFn = (rig, p) => {
  rig.pivot.rotation.x = GRAB_LEAN * Math.sin(Math.PI * p)
}

/**
 * 羽球與排球：「擊」（hit）兩種運動共用一份定義（ActionRegistry 的 id 不能重複）。羽球比賽中（人在演武場）手上有球拍、
 * 或排球比賽中有隊伍時出現，送出時帶出手方向 data.dir；動畫片段 'hit' 與擊球聲依目前比賽的運動分派（遠端玩家與本機在同一場比賽）。
 * 「拿」（grab）同樣由羽球、籃球與躲避球共用：羽球比賽中本機靠近球拍架時出現；籃球比賽中有隊伍、手上沒球、靠近球或對方持球者時出現；
 * 躲避球比賽中在進攻方、手上沒球、靠近撿得到的球時出現
 * （桌機是 E 鍵，GameCore 的 onKey）。拿拍、持球是持續狀態（hold，Sports 記），不是動作片段。
 * 擊球聲（羽球 racket、排球 slap）只在伺服器確認擊中時播：本機在 ack ok（onConfirmed），遠端玩家在收到動作時依距離衰減。
 * 得分的大鼓（drum）由足球模組定義、Sports 在收到 score 時播。沒拿拍或觀戰按 F 的提示在 GameCore（Sports.primaryHint）。
 */
export const badmintonModule: GameplayModule = {
  id: 'badminton',
  install(api) {
    const volley = () => api.sport.current() === 'volleyball'
    const hitSfx = () => (volley() ? 'slap' : 'racket')
    const off = [
      // 片段的長度是 HIT_MS；羽球的揮拍換算回自己的 SWING_MS
      api.animations.registerClip('hit', (rig, p, now) => (volley() ? volleyHitClip(rig, p, now) : swingClip(rig, Math.min(1, (p * HIT_MS) / SWING_MS), now)), true),
      api.animations.registerClip('grab', grabClip, true),
      api.audio.defineSfx('racket', (ctx) => synthesizeRacket(ctx)),
      api.audio.defineSfx('slap', (ctx) => synthesizeSlap(ctx)),
      api.actions.register({
        id: 'hit',
        label: 'action.hit',
        glyph: '擊',
        cooldownMs: 500,
        animation: 'hit',
        durationMs: HIT_MS,
        shown: () => {
          const key = api.sport.current()
          return key === 'badminton' ? api.sport.holding() === ITEM_RACKET : key === 'volleyball' && api.sport.team() !== 0
        },
        data: () => ({ dir: Math.round(api.sport.aimDir() * 100) / 100 }),
        onConfirmed: () => api.audio.play(hitSfx()),
      }),
      api.actions.register({
        id: 'grab',
        label: 'action.grab',
        glyph: '拿',
        cooldownMs: 500,
        animation: 'grab',
        durationMs: GRAB_MS,
        shown: () => {
          const key = api.sport.current()
          if (key === 'badminton') return api.sport.nearRack()
          // 躲避球：nearBall 已經包含在進攻方、手上沒球
          if (key === 'dodgeball') return api.sport.nearBall()
          return key === 'basketball' && api.sport.team() !== 0 && api.sport.holding() !== ITEM_BASKETBALL && api.sport.nearBall()
        },
      }),
      api.events.on('actionPerformed', (e) => {
        if (e.local || e.actionId !== 'hit') return
        const me = api.playerPosition('local')
        if (!me || me.zone !== e.zone) return
        const d = Math.hypot(e.x - me.x, e.z - me.z)
        api.audio.play(hitSfx(), { gain: Math.max(0, 1 - d / HEARING_RANGE) * 0.7 })
      }),
    ]
    return () => off.forEach((fn) => fn())
  },
}
