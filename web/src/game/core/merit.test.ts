import { describe, expect, it, vi } from 'vitest'
import { MERIT_MAX } from '../world/merit'
import { MeritLedger, shouldApplyMeritEcho } from './merit'

function store(initial: string | null) {
  const data = new Map<string, string>()
  if (initial !== null) data.set('temple.merit', initial)
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  }
}

describe('MeritLedger', () => {
  it('垃圾值當 0，過大夾到上限', () => {
    expect(new MeritLedger(store('abc')).value).toBe(0)
    expect(new MeritLedger(store('-5')).value).toBe(0)
    expect(new MeritLedger(store('1e99')).value).toBe(MERIT_MAX)
    expect(new MeritLedger(store(null)).value).toBe(0)
  })
  it('storage 丟例外或為 null 不會壞', () => {
    const bad = {
      getItem: () => {
        throw new Error('x')
      },
      setItem: () => {
        throw new Error('x')
      },
    }
    const l = new MeritLedger(bad)
    expect(l.value).toBe(0)
    expect(l.add('bow')).toBe(1)
    expect(new MeritLedger(null).add('bow')).toBe(1)
  })
  it('add 寫回並通知；沒變不通知', () => {
    const s = store(null)
    const l = new MeritLedger(s)
    const cb = vi.fn()
    l.onChange(cb)
    expect(l.add('bow')).toBe(1)
    expect(s.data.get('temple.merit')).toBe('1')
    expect(cb).toHaveBeenCalledWith(1)
    expect(l.add('hitPedestrian')).toBe(0)
    expect(cb).toHaveBeenCalledTimes(2)
    l.add('hitPedestrian')
    expect(cb).toHaveBeenCalledTimes(2)
  })
  it('onChange 可取消', () => {
    const l = new MeritLedger(store(null))
    const cb = vi.fn()
    const off = l.onChange(cb)
    off()
    l.add('bell')
    expect(cb).not.toHaveBeenCalled()
  })
})

describe('shouldApplyMeritEcho', () => {
  it('自己的回音不套用（本機帳本為準），別人的與尚未取得自己 id 時照套', () => {
    expect(shouldApplyMeritEcho('me', 'me')).toBe(false)
    expect(shouldApplyMeritEcho('me', 'other')).toBe(true)
    expect(shouldApplyMeritEcho(null, 'other')).toBe(true)
  })
})
