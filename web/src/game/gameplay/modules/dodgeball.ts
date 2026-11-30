import { smooth, type ClipFn } from '../../anim/AnimationSystem'
import { synthesizeThud, synthesizeWhoosh } from '../../audio/impacts'
import { t } from '../../../i18n'
import { FACE_DIZZY, FACE_SMILE } from '../../render/AvatarFactory'
import { inInner } from '../../world/sports/dodgeball'
import type { GameplayModule } from '../types'

/** 丟球：往丟球手那側扭、後仰引球（前 WIND）→ 往前扭轉、前傾甩出（到 RELEASE）→ 回正。角色沒有骨架，單手過肩由整尊的扭轉與仰俯表現。 */
export const THROW_MS = 450
const WIND = 0.4
const RELEASE = 0.65
const TWIST_BACK = 0.55
const TWIST_FORWARD = 0.35
const LEAN_BACK = 0.15
const LEAN_FORWARD = 0.3
/** 被打中（或判出界）的暈眩：純外觀、不鎖定移動，各客戶端收到 score 時自己播（Sports → GameCore）。 */
export const DIZZY_MS = 1200
const WOBBLE = 0.22
/** 遠端玩家出手聲聽得到的距離（公尺），同 GameCore 的 SFX_HEARING_RANGE。 */
const HEARING_RANGE = 28

export const throwClip: ClipFn = (rig, p) => {
  if (p < WIND) {
    const e = smooth(p / WIND)
    rig.pivot.rotation.y = TWIST_BACK * e
    rig.pivot.rotation.x = -LEAN_BACK * e
  } else if (p < RELEASE) {
    const e = smooth((p - WIND) / (RELEASE - WIND))
    rig.pivot.rotation.y = TWIST_BACK - (TWIST_BACK + TWIST_FORWARD) * e
    rig.pivot.rotation.x = -LEAN_BACK + (LEAN_BACK + LEAN_FORWARD) * e
    rig.face = FACE_SMILE
  } else {
    const k = 1 - smooth((p - RELEASE) / (1 - RELEASE))
    rig.pivot.rotation.y = -TWIST_FORWARD * k
    rig.pivot.rotation.x = LEAN_FORWARD * k
  }
}

/** 暈眩：旋渦眼，左右搖晃、越來越小。 */
export const dizzyClip: ClipFn = (rig, p) => {
  rig.face = FACE_DIZZY
  rig.pivot.rotation.z = WOBBLE * (1 - p) * Math.sin(p * Math.PI * 6)
  rig.pivot.rotation.x = 0.08 * (1 - p) * Math.sin(p * Math.PI * 4)
}

/**
 * 躲避球：「拿」（撿球）與羽球、籃球共用 badminton 模組的 grab，「丟」與籃球共用 basketball 模組的 shoot（躲避球比賽中換成丟的字、冷卻與片段）。
 * 這裡定義暈眩片段（Sports 收到 score 的 hit／out_of_court 時由 GameCore 播）、出手與打中的聲音；
 * 出手時（本機按下、遠端收到動作）播「咻」，本機在內場裡丟時提示要回到外場丟才算（判定在伺服器，這裡只看本機位置）。
 */
export const dodgeballModule: GameplayModule = {
  id: 'dodgeball',
  install(api) {
    const off = [
      api.animations.registerClip('dizzy', dizzyClip, true),
      api.audio.defineSfx('whoosh', (ctx) => synthesizeWhoosh(ctx)),
      api.audio.defineSfx('thud', (ctx) => synthesizeThud(ctx)),
      api.events.on('actionPerformed', (e) => {
        if (e.actionId !== 'shoot' || api.sport.current() !== 'dodgeball') return
        if (e.local) {
          api.audio.play('whoosh')
          if (inInner(e.x, e.z)) api.toast(t('dodge.throwFromOutside'))
          return
        }
        const me = api.playerPosition('local')
        if (!me || me.zone !== e.zone) return
        api.audio.play('whoosh', { gain: Math.max(0, 1 - Math.hypot(e.x - me.x, e.z - me.z) / HEARING_RANGE) * 0.7 })
      }),
    ]
    return () => off.forEach((fn) => fn())
  },
}
