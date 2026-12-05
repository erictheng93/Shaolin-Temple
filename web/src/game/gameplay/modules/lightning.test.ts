import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { t } from '../../../i18n'
import { FACE_DIZZY } from '../../render/AvatarFactory'
import { STRIKE_FIRST_MS, STRIKE_GAP_MS, STRUCK_MS, lightningModule } from './lightning'
import { pose, setup } from './testHarness'

/** 可被劈的狀態：暴雨、戶外、沒開車、前景、功德 0。 */
function stormy() {
  const h = setup(lightningModule)
  Object.assign(h.weather, { level: 1, outdoor: true, riding: false, visible: true })
  h.meritValue.value = 0
  return h
}

/** 每次 trigger 的時間（假計時器的 Date.now）。 */
function strikeTimes(h: ReturnType<typeof setup>, ms: number): number[] {
  const times: number[] = []
  const start = h.triggered.length
  for (let i = 0; i < ms / 100; i++) {
    vi.advanceTimersByTime(100)
    while (times.length < h.triggered.length - start) times.push(Date.now())
  }
  return times
}

describe('lightning 模組', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('常數與隱藏動作 struck；片段觸電抖動、暈眩臉，之後坐倒', () => {
    expect(STRUCK_MS).toBe(2500)
    expect(STRIKE_FIRST_MS).toEqual([8_000, 30_000])
    expect(STRIKE_GAP_MS).toEqual([45_000, 90_000])
    const { actions, anim, uninstall } = setup(lightningModule)
    expect(actions.get('struck')).toMatchObject({
      id: 'struck', hidden: true, locksMovement: true, durationMs: STRUCK_MS, cooldownMs: 30_000, animation: 'struck', sound: 'thunderNear',
    })
    expect(anim.hasClip('struck')).toBe(true)
    const shaking = pose(anim, 'struck', STRUCK_MS, 0.2)
    expect(shaking.face).toBe(FACE_DIZZY)
    const shaking2 = pose(anim, 'struck', STRUCK_MS, 0.21)
    expect(shaking.pivot.rotation.z).not.toBe(shaking2.pivot.rotation.z)
    const sitting = pose(anim, 'struck', STRUCK_MS, 0.65)
    expect(sitting.pivot.position.y).toBeLessThan(shaking.pivot.position.y - 0.1)
    uninstall()
    expect(actions.get('struck')).toBeUndefined()
    expect(anim.hasClip('struck')).toBe(false)
  })

  it('暴雨、戶外、功德 0：30 秒內恰好劈一次，下一次在 45～90 秒後', () => {
    const h = stormy()
    const first = strikeTimes(h, 30_000)
    expect(h.triggered).toEqual(['struck'])
    expect(first).toHaveLength(1)
    const more = strikeTimes(h, 95_000)
    expect(more.length).toBeGreaterThanOrEqual(1)
    const gap = more[0]! - first[0]!
    expect(gap).toBeGreaterThanOrEqual(STRIKE_GAP_MS[0])
    expect(gap).toBeLessThanOrEqual(STRIKE_GAP_MS[1] + 1_000)
    h.uninstall()
  })

  it('功德不是 0、暴雨不夠大：不劈', () => {
    const h = stormy()
    h.meritValue.value = 1
    vi.advanceTimersByTime(200_000)
    expect(h.triggered).toEqual([])
    h.meritValue.value = 0
    h.weather.level = 0.5
    vi.advanceTimersByTime(200_000)
    expect(h.triggered).toEqual([])
    h.uninstall()
  })

  for (const [name, patch] of [
    ['在室內', { outdoor: false }],
    ['開車中', { riding: true }],
    ['背景分頁（或場景切換中）', { visible: false }],
  ] as const) {
    it(`${name}：不劈；恢復後從 8～30 秒重新計時`, () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.999)
      const h = stormy()
      vi.advanceTimersByTime(29_000)
      expect(h.triggered).toEqual([])
      Object.assign(h.weather, patch)
      vi.advanceTimersByTime(200_000)
      expect(h.triggered).toEqual([])
      Object.assign(h.weather, { outdoor: true, riding: false, visible: true })
      // 舊的計時不延續：恢復後要再等滿 30 秒（隨機值最大）
      vi.advanceTimersByTime(28_000)
      expect(h.triggered).toEqual([])
      vi.advanceTimersByTime(3_000)
      expect(h.triggered).toEqual(['struck'])
      h.uninstall()
    })
  }

  it('落下前功德變成非 0（做了參拜）：不劈', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    const h = stormy()
    vi.advanceTimersByTime(29_500)
    h.meritValue.value = 1
    vi.advanceTimersByTime(100_000)
    expect(h.triggered).toEqual([])
    h.uninstall()
  })

  it('actionPerformed 的 struck：在那人身上畫雷擊；自己被劈另有提示', () => {
    const h = setup(lightningModule)
    h.events.emit('actionPerformed', { playerId: 'p2', actionId: 'struck', local: false, zone: 'courtyard', startedAt: 123, x: 0, z: 0 })
    expect(h.lightnings).toEqual([{ playerId: 'p2', startedAt: 123 }])
    expect(h.toasts).toEqual([])
    h.events.emit('actionPerformed', { playerId: 'me', actionId: 'struck', local: true, zone: 'courtyard', startedAt: 456, x: 0, z: 0 })
    expect(h.lightnings).toEqual([{ playerId: 'p2', startedAt: 123 }, { playerId: 'me', startedAt: 456 }])
    expect(h.toasts).toEqual([t('toast.struck')])
    h.events.emit('actionPerformed', { playerId: 'me', actionId: 'bow', local: true, zone: 'courtyard', startedAt: 789, x: 0, z: 0 })
    expect(h.lightnings).toHaveLength(2)
    h.uninstall()
  })

  it('uninstall 清掉所有計時器', () => {
    const h = stormy()
    vi.advanceTimersByTime(2_000)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    h.uninstall()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(200_000)
    expect(h.triggered).toEqual([])
  })
})
