import fixtures from '../../../../server/tests/protocol-v6.json'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NetworkClient } from './NetworkClient'
import { ARENA_LAYOUT_COUNT, decode, encode, isArenaLayout } from './protocol'

describe('演武場佈置協定', () => {
  it('ARENA_LAYOUT_COUNT 與共用固定資料（Rust 同樣比對）相同', () => {
    expect(ARENA_LAYOUT_COUNT).toBe(fixtures.arenaLayoutCount)
  })

  it('isArenaLayout（上行）只接受範圍內的整數', () => {
    for (const ok of [0, 2, 5]) expect(isArenaLayout(ok)).toBe(true)
    for (const bad of [-1, ARENA_LAYOUT_COUNT, 1.5, NaN, '1', null, undefined, true]) expect(isArenaLayout(bad)).toBe(false)
  })

  it('下行寬鬆（0～255 的整數），其餘整則忽略；上行原樣編碼', () => {
    expect(decode(JSON.stringify({ t: 'arena', layout: 200 }))).toEqual({ t: 'arena', layout: 200 })
    for (const bad of [-1, 256, 1.5, '1', undefined]) expect(decode(JSON.stringify({ t: 'arena', layout: bad }))).toBeNull()
    expect(JSON.parse(encode({ t: 'arena', layout: 2 }))).toEqual({ t: 'arena', layout: 2 })
  })
})

class FakeSocket {
  static OPEN = 1
  static instances: FakeSocket[] = []
  readyState = 1
  bufferedAmount = 0
  binaryType = 'blob'
  sent: Array<Record<string, unknown>> = []
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: ((ev: { code: number }) => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly url: string) {
    FakeSocket.instances.push(this)
  }
  send(text: string) {
    this.sent.push(JSON.parse(text))
  }
  close() {}
  open() {
    this.onopen?.()
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) })
  }
}

const welcome = { t: 'welcome', selfId: 'a', room: 'r', resumeToken: 't', serverTime: 0, auth: 'guest', players: [] }
const last = () => FakeSocket.instances[FakeSocket.instances.length - 1]!
const arenas = (s: FakeSocket) => s.sent.filter((m) => m.t === 'arena')

let client: NetworkClient
beforeEach(() => {
  vi.useFakeTimers()
  FakeSocket.instances = []
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.spyOn(Math, 'random').mockReturnValue(0.999999)
})
afterEach(() => {
  client?.dispose()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('NetworkClient.sendArena', () => {
  it('已連線才送；範圍外不送；未連線不送', () => {
    client = new NetworkClient({ url: 'ws://x', name: 'n' })
    client.sendArena(1)
    expect(FakeSocket.instances).toHaveLength(0)
    client.connect()
    last().open()
    last().receive(welcome)
    client.sendArena(1)
    expect(arenas(last())).toEqual([{ t: 'arena', layout: 1 }])
    client.sendArena(ARENA_LAYOUT_COUNT)
    client.sendArena(-1)
    expect(arenas(last())).toHaveLength(1)
  })
})
