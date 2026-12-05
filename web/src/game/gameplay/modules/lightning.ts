import { t } from '../../../i18n'
import { envelope, type ClipFn } from '../../anim/AnimationSystem'
import { FACE_DIZZY } from '../../render/AvatarFactory'
import type { GameplayModule } from '../types'

/** 被劈的動作長度：前段觸電抖動、後段坐倒再慢慢起身。 */
export const STRUCK_MS = 2500
/** 進入可被劈的狀態後，第一道雷落下的時間範圍（毫秒，本機隨機）。 */
export const STRIKE_FIRST_MS = [8_000, 30_000] as const
/** 之後每道雷的間隔範圍（毫秒，本機隨機）。 */
export const STRIKE_GAP_MS = [45_000, 90_000] as const
/** 暴雨強度到這裡才會劈人。 */
const STRIKE_LEVEL = 0.8
/** 輪詢天氣與條件的間隔：判定不需要每幀做。 */
const POLL_MS = 1_000
/** 觸電抖動的階段（進度 0～SHOCK_END），之後坐倒。 */
const SHOCK_END = 0.48
/** 觸電抖動的頻率（Hz）。 */
const SHOCK_HZ = 30

/**
 * 被雷劈：0～0.48 全身僵直、繞前後軸高頻抖動（約 30 Hz）、暈眩臉；之後壓扁、向後坐倒，再慢慢起身。
 */
export const struckClip: ClipFn = (rig, p) => {
  rig.face = FACE_DIZZY
  if (p < SHOCK_END) {
    const sec = (p * STRUCK_MS) / 1000
    const fade = envelope(p / SHOCK_END, 0.05, 0.1)
    rig.pivot.rotation.z = 0.09 * Math.sin(2 * Math.PI * SHOCK_HZ * sec) * fade
    rig.pivot.rotation.x = 0.05 * Math.sin(2 * Math.PI * SHOCK_HZ * 0.73 * sec + 1) * fade
    // 僵直：身體繃高一點
    rig.pivot.position.y += 0.03 * fade
    return
  }
  const u = (p - SHOCK_END) / (1 - SHOCK_END)
  const sit = envelope(u, 0.15, 0.55)
  rig.pivot.position.y -= 0.32 * sit
  rig.pivot.rotation.x = -0.32 * sit
}

const between = ([lo, hi]: readonly [number, number]) => lo + Math.random() * (hi - lo)

/**
 * 天打雷劈：暴雨（level ≥ 0.8）中、在戶外、沒開車、在前景（不在場景切換中）、本機功德為 0 時，
 * 第一道雷在 8～30 秒內落下，之後每 45～90 秒一道；條件一不成立就停止計時，恢復後重新從 8～30 秒算起。
 * 判定只在被劈的人自己的客戶端；落下時以 api.trigger('struck') 送出隱藏動作，經伺服器轉送給同場景的人，
 * 各客戶端（含自己）收到 actionPerformed 時在那人身上畫雷擊（api.scene.lightning）。
 */
export const lightningModule: GameplayModule = {
  id: 'lightning',
  install(api) {
    let timer: ReturnType<typeof setTimeout> | null = null
    const eligible = () => {
      const w = api.weather()
      return w.level >= STRIKE_LEVEL && w.outdoor && !w.riding && w.visible && api.merit.value() === 0
    }
    const disarm = () => {
      if (timer !== null) clearTimeout(timer)
      timer = null
    }
    const arm = (range: readonly [number, number]) => {
      timer = setTimeout(fire, between(range))
    }
    function fire(): void {
      timer = null
      if (!eligible()) return
      api.trigger('struck')
      arm(STRIKE_GAP_MS)
    }
    const poll = () => {
      if (!eligible()) disarm()
      else if (timer === null) arm(STRIKE_FIRST_MS)
    }
    const interval = setInterval(poll, POLL_MS)
    const off = [
      api.animations.registerClip('struck', struckClip),
      api.actions.register({
        id: 'struck',
        label: 'action.struck',
        hidden: true,
        locksMovement: true,
        durationMs: STRUCK_MS,
        cooldownMs: 30_000,
        animation: 'struck',
        sound: 'thunderNear',
      }),
      api.events.on('actionPerformed', (e) => {
        if (e.actionId !== 'struck') return
        api.scene.lightning(e.playerId, e.startedAt)
        if (e.local) api.toast(t('toast.struck'))
      }),
    ]
    poll()
    return () => {
      clearInterval(interval)
      disarm()
      off.forEach((fn) => fn())
    }
  },
}
