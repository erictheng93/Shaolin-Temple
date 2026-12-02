import { VEHICLES } from '../world/vehicles'
import type { AvatarRig } from '../render/AvatarFactory'
import { FACE_CALM, FACE_SMILE, FACE_DIZZY, PIVOT_HEIGHT, PROP_NONE } from '../render/AvatarFactory'

/**
 * 動畫片段：p 為 0..1 的進度，直接設定 rig 的姿勢。now 是目前時間（performance.now 毫秒），
 * 需要對齊共同節拍的片段（例如誦經的木魚）用它換算拍點；一般片段只看 p。
 */
export type ClipFn = (rig: AvatarRig, p: number, now: number) => void

export interface AnimState {
  clip: string | null
  clipStart: number
  clipDuration: number
  moving: boolean
  walkPhase: number
}

export const createAnimState = (): AnimState => ({
  clip: null,
  clipStart: 0,
  clipDuration: 0,
  moving: false,
  walkPhase: 0,
})

export const smooth = (x: number) => x * x * (3 - 2 * x)
/** 0→1→0 的平滑包絡，前段 rise、後段 fall 的比例。 */
export const envelope = (p: number, rise = 0.3, fall = 0.35): number =>
  p < rise ? smooth(p / rise) : p > 1 - fall ? smooth((1 - p) / fall) : 1

const { flightMs, recoverMs } = VEHICLES.knock

function knockPose(rig: AvatarRig, progress: number, spin: boolean): void {
  const elapsed = progress * (flightMs + recoverMs)
  const t = Math.min(elapsed, flightMs) / 1000
  // 相同高度起落的等加速度拋體，水平方向由伺服器落點決定。
  rig.lift = 0.5 * 9.81 * t * (flightMs / 1000 - t)
  rig.face = FACE_DIZZY
  const air = t / (flightMs / 1000)
  rig.pivot.rotation.x = spin ? 2 * Math.PI * smooth(air) : -0.85 * Math.sin(Math.PI * air)
  if (elapsed > flightMs) {
    const settle = (elapsed - flightMs) / recoverMs
    rig.pivot.position.y -= 0.26 * envelope(settle, 0.12, 0.7)
  }
}

/**
 * 依動作時間套用公仔姿勢，或提供 GLB 片段及播放進度給角色繪製器。
 */
export class AnimationSystem {
  private clips = new Map<string, ClipFn>([
    ['bow', (rig, p) => {
      rig.pivot.rotation.x = envelope(p) * 0.75
      rig.face = FACE_SMILE
    }],
    // 整尊小幅前傾點頭（rig.head 的旋轉不會繪製）：1.2 秒內點兩下，峰值約 0.22 弧度。
    ['nod', (rig, p) => {
      rig.pivot.rotation.x = Math.abs(Math.sin(p * Math.PI * 2)) * 0.22 * envelope(p, 0.15, 0.15)
    }],
    ['kneel', (rig, p) => {
      const e = envelope(p, 0.2, 0.2)
      rig.pivot.position.y = PIVOT_HEIGHT - e * 0.3
      rig.pivot.rotation.x = e * 0.25
    }],
    ['ride', (rig) => {
      rig.pivot.position.y = PIVOT_HEIGHT - 0.18
      rig.pivot.rotation.x = 0.2
    }],
    ['knocked', (rig, p) => knockPose(rig, p, true)],
    ['knockedLong', (rig, p) => knockPose(rig, p, false)],
  ])

  /** 走路時不會被取消的片段（例如跳躍：邊走邊跳）。 */
  private keepWhileMoving = new Set<string>()

  /** keepWhileMoving：走路時照常播放（疊在走路的彈跳上），否則一開始走就取消。 */
  registerClip(name: string, fn: ClipFn, keepWhileMoving = false): () => void {
    this.clips.set(name, fn)
    if (keepWhileMoving) this.keepWhileMoving.add(name)
    return () => {
      this.clips.delete(name)
      this.keepWhileMoving.delete(name)
    }
  }

  hasClip(name: string): boolean {
    return this.clips.has(name)
  }

  play(state: AnimState, clip: string, now: number, durationMs: number, startedAt = now): void {
    state.clip = clip
    state.clipStart = startedAt
    state.clipDuration = durationMs
  }

  isActive(state: AnimState, now: number): boolean {
    return state.moving || (state.clip !== null && now < state.clipStart + state.clipDuration)
  }

  /** 每幀套用姿勢。now 為毫秒，t 為秒（呼吸用）。 */
  apply(rig: AvatarRig, state: AnimState, now: number, dt: number, t: number): void {
    rig.danceClip = undefined
    rig.motion = undefined
    rig.lift = 0
    rig.pivot.rotation.set(0, 0, 0)
    rig.pivot.position.y = PIVOT_HEIGHT
    rig.head.rotation.set(0, 0, 0)
    rig.face = FACE_CALM
    rig.prop = PROP_NONE
    rig.propAngle = 0

    if (state.moving) {
      state.walkPhase += dt * 9
      rig.pivot.position.y += Math.abs(Math.sin(state.walkPhase)) * 0.05
      rig.pivot.rotation.z = Math.sin(state.walkPhase) * 0.04
    } else {
      // 靜止時的呼吸起伏，只在有環境重繪時才看得到。
      rig.pivot.position.y += Math.sin(t * 1.3) * 0.008
    }

    if (state.clip) {
      const p = (now - state.clipStart) / state.clipDuration
      if (p >= 1 || (state.moving && !this.keepWhileMoving.has(state.clip))) {
        state.clip = null
      } else if (p >= 0) {
        this.clips.get(state.clip)?.(rig, p, now)
      }
    }
  }
}
