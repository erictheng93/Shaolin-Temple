import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InputController } from './InputController'

type Handler = (e: unknown) => void
let handlers: Record<string, Handler>
let keys: string[]
let input: InputController

beforeEach(() => {
  handlers = {}
  keys = []
  vi.stubGlobal('window', {
    addEventListener: (type: string, h: Handler) => (handlers[type] = h),
    removeEventListener() {},
  })
  input = new InputController({ addEventListener() {}, removeEventListener() {} } as unknown as HTMLElement, {
    onTap() {},
    onRotate() {},
    onZoom() {},
    onActivity() {},
    onKey: (code) => keys.push(code),
  })
})
afterEach(() => vi.unstubAllGlobals())

const inDialog = { tagName: 'BUTTON', closest: (s: string) => (s === '[role="dialog"]' ? {} : null) }
const hudButton = { tagName: 'BUTTON', closest: () => null }
const press = (type: 'keydown' | 'keyup', code: string, target: unknown) => {
  const e = { code, target, preventDefault: vi.fn() }
  handlers[type]!(e)
  return e.preventDefault.mock.calls.length > 0
}

describe('InputController：焦點在對話框內', () => {
  it('不觸發遊戲按鍵、不移動，也不擋瀏覽器預設行為', () => {
    for (const code of ['KeyE', 'Space', 'KeyW', 'ArrowDown']) {
      expect(press('keydown', code, inDialog), code).toBe(false)
      expect(press('keyup', code, inDialog), code).toBe(false)
    }
    expect(keys).toEqual([])
    expect(input.keyDirection).toEqual({ x: 0, y: 0 })
  })

  it('對話框開啟前按住的鍵，放開時仍會解除', () => {
    press('keydown', 'KeyW', hudButton)
    expect(input.keyDirection).toEqual({ x: 0, y: -1 })
    press('keyup', 'KeyW', inDialog)
    expect(input.keyDirection).toEqual({ x: 0, y: 0 })
  })

  it('焦點在 HUD 按鈕上的空白鍵照舊擋掉', () => {
    expect(press('keydown', 'Space', hudButton)).toBe(true)
    expect(press('keyup', 'Space', hudButton)).toBe(true)
    expect(keys).toEqual(['Space'])
  })
})
