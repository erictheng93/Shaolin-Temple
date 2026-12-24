import { describe, expect, it, vi } from 'vitest'
import { ZoneFade, freezeForZoneFade } from './zoneTransition'

it.each(['flash_step_left', 'flash_step_right'])('轉場開始時取消 %s 的剩餘位移並鎖住移動', (clip) => {
  const local = { anim: { clip: clip as string | null }, lockedUntil: 0 }
  freezeForZoneFade(local, 1234)
  expect(local).toEqual({ anim: { clip: null }, lockedUntil: 1234 })
})

it('其他片段保留，只鎖住移動', () => {
  const local = { anim: { clip: 'jump' as string | null }, lockedUntil: 0 }
  freezeForZoneFade(local, 1234)
  expect(local).toEqual({ anim: { clip: 'jump' }, lockedUntil: 1234 })
})

describe('ZoneFade', () => {
  const setup = () => {
    vi.useFakeTimers()
    const local = { anim: { clip: null as string | null }, lockedUntil: 0 }
    const swap = vi.fn()
    const done = vi.fn()
    const fade = new ZoneFade(350, 200)
    fade.start(local, 1000, swap, done)
    return { local, swap, done, fade }
  }

  it('淡出後切換、停一下再結束', () => {
    const { local, swap, done, fade } = setup()
    expect(fade.active).toBe(true)
    expect(local.lockedUntil).toBe(1000 + 350 * 2 + 200)
    vi.advanceTimersByTime(350)
    expect(swap).toHaveBeenCalledTimes(1)
    expect(fade.active).toBe(true)
    vi.advanceTimersByTime(200)
    expect(done).toHaveBeenCalledTimes(1)
    expect(fade.active).toBe(false)
    vi.useRealTimers()
  })

  it.each([0, 400])('%i ms 時取消：不再切換或結束，也不留下鎖住的移動', (at) => {
    const { local, swap, done, fade } = setup()
    vi.advanceTimersByTime(at)
    const swapped = swap.mock.calls.length
    fade.cancel(local)
    vi.advanceTimersByTime(2000)
    expect(swap).toHaveBeenCalledTimes(swapped)
    expect(done).not.toHaveBeenCalled()
    expect(fade.active).toBe(false)
    expect(local.lockedUntil).toBe(0)
    vi.useRealTimers()
  })

  it('沒有轉場時取消不動鎖定（動作的鎖定要留著）', () => {
    const local = { anim: { clip: null }, lockedUntil: 5000 }
    new ZoneFade(350, 200).cancel(local)
    expect(local.lockedUntil).toBe(5000)
  })
})
