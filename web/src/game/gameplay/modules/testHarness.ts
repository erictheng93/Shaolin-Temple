import { AnimationSystem, createAnimState } from '../../anim/AnimationSystem'
import { Emitter } from '../../core/Emitter'
import type { AvatarRig } from '../../render/AvatarFactory'
import { ActionRegistry } from '../ActionRegistry'
import type { GameEvents, GameplayApi, GameplayModule } from '../types'
import type { MeritReason } from '../../world/merit'
import { worshipModule } from './worship'

/** 測試用：參拜模組安裝在假的 GameplayApi 上，記錄播放的聲音、鐘的擺動、撞木與動作時間軸的重設。 */
export const makeRig = () => {
  const rotation = { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { Object.assign(this, { x, y, z }) } }
  return { pivot: { rotation, position: { y: 0 } }, head: { rotation: { ...rotation } }, face: 0, prop: 0, propAngle: 0 } as unknown as AvatarRig
}

export function setup(mod: GameplayModule = worshipModule) {
  const anim = new AnimationSystem()
  const actions = new ActionRegistry()
  const events = new Emitter<GameEvents>()
  const sfx = new Set<string>()
  const stats = new Map<string, unknown>()
  const offered: string[] = []
  const positions = new Map<string, { x: number; z: number; zone: string }>()
  const played: Array<{ name: string; gain?: number; rate?: number; at?: number; lowpass?: number; t: number }> = []
  const swings: number[] = []
  const swingStrengths: number[] = []
  const strikes: number[] = []
  const clock = { offset: 0 }
  /** api.sport 的回傳值：current 是目前的運動 key，aimDir 是出手方向，holding 是手上的東西，nearRack 是靠近球拍架，nearBall 是靠近籃球或對方持球者，team 是自己的隊伍。 */
  const sport: { current: string | null; aimDir: number; holding: number; nearRack: boolean; nearBall: boolean; team: number } = { current: null, aimDir: 0, holding: 0, nearRack: false, nearBall: false, team: 0 }
  /** retimeAction 的呼叫紀錄。 */
  const retimed: Array<{ playerId: string; actionId: string; startedAt: number }> = []
  const toasts: string[] = []
  /** merit.add 的呼叫紀錄（依序）。 */
  const merits: MeritReason[] = []
  /** merit.value() 的回傳值：value 為 null 時是 merit.add 的次數。 */
  const meritValue: { value: number | null } = { value: null }
  /** api.weather() 的回傳值。 */
  const weather = { level: 0, outdoor: true, riding: false, visible: true }
  /** api.trigger 的呼叫紀錄（依序）。 */
  const triggered: string[] = []
  /** scene.lightning 的呼叫紀錄。 */
  const lightnings: Array<{ playerId: string; startedAt: number }> = []
  const api: GameplayApi = {
    actions,
    animations: anim,
    audio: {
      loadSfx: async () => {},
      play: (name, opts = {}) => {
        played.push({ name, ...opts, t: performance.now() })
      },
      defineSfx: (name) => {
        sfx.add(name)
        return () => sfx.delete(name)
      },
    },
    events,
    toast: (text) => toasts.push(text),
    setStat: (key, _label, value) => (value === null ? stats.delete(key) : stats.set(key, value)),
    merit: { value: () => meritValue.value ?? merits.length, add: (reason) => void merits.push(reason), onChange: () => () => {} },
    scene: {
      swingBell: (strength = 1) => {
        swings.push(performance.now())
        swingStrengths.push(strength)
      },
      strikeBell: (startedAt) => strikes.push(startedAt),
      offerIncense: (id) => offered.push(id),
      lightning: (playerId, startedAt) => void lightnings.push({ playerId, startedAt }),
    },
    trigger: (id) => void triggered.push(id),
    weather: () => ({ ...weather }),
    clockOffset: () => clock.offset,
    localPosition: () => {
      const p = positions.get('local')
      return p ? { x: p.x, z: p.z } : { x: 0, z: 0 }
    },
    playerPosition: (id) => positions.get(id) ?? null,
    retimeAction: (playerId, actionId, startedAt) => {
      retimed.push({ playerId, actionId, startedAt })
    },
    sport: { current: () => sport.current, aimDir: () => sport.aimDir, holding: () => sport.holding, nearRack: () => sport.nearRack, nearBall: () => sport.nearBall, team: () => sport.team },
  }
  const uninstall = mod.install(api)
  return { anim, actions, events, sfx, stats, offered, positions, played, swings, swingStrengths, strikes, clock, retimed, sport, toasts, merits, meritValue, weather, triggered, lightnings, uninstall }
}

export const pose = (anim: AnimationSystem, clip: string, duration: number, p: number) => {
  const rig = makeRig()
  const state = createAnimState()
  anim.play(state, clip, 0, duration)
  anim.apply(rig, state, p * duration, 0, 0)
  return rig
}
