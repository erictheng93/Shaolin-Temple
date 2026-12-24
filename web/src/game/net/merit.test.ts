import fixtures from '../../../../server/tests/protocol-v6.json'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NetworkClient } from './NetworkClient'
import { MERIT_MAX } from '../world/merit'
import { PROTOCOL_VERSION, decode, encode, type ClientMessage, type ServerMessage } from './protocol'

const player = { id: 'p', n: 1, name: 'n', x: 0, z: 0, heading: 0 }
const welcomeOf = (players: unknown[]) =>
  decode(JSON.stringify({ t: 'welcome', selfId: 'p', room: 'r', resumeToken: 't', serverTime: 0, auth: 'guest', players }))

describe('功德協定', () => {
  it('上行 merit 與帶功德的 hello 原樣編碼', () => {
    expect(JSON.parse(encode({ t: 'merit', merit: 3 }))).toEqual({ t: 'merit', merit: 3 })
    const hello: ClientMessage = { t: 'hello', v: PROTOCOL_VERSION, name: 'n', merit: 7 }
    expect(JSON.parse(encode(hello))).toEqual(hello)
  })

  it('下行 merit：超大值夾到上限；負數、小數、字串、缺欄位整則忽略', () => {
    const down = { t: 'merit', id: 'p-1', merit: 12 }
    expect(decode(JSON.stringify(down))).toEqual(down)
    expect(decode(JSON.stringify({ ...down, merit: 1e9 }))).toEqual({ ...down, merit: MERIT_MAX })
    for (const merit of [-1, 1.5, '3', null]) expect(decode(JSON.stringify({ ...down, merit })), String(merit)).toBeNull()
    expect(decode(JSON.stringify({ t: 'merit', merit: 1 }))).toBeNull()
    expect(decode(JSON.stringify({ t: 'merit', id: 'p-1' }))).toBeNull()
  })

  it('welcome／join 的玩家：沒有 merit 仍解得出；超大值被夾而不是整則丟棄；負數與小數整則忽略', () => {
    expect(welcomeOf([player])?.t).toBe('welcome')
    const big = welcomeOf([{ ...player, merit: 1e9 }, { ...player, id: 'q', n: 2, merit: 5 }]) as Extract<ServerMessage, { t: 'welcome' }> | null
    expect(big?.t).toBe('welcome')
    expect(big!.players.map((p) => p.merit)).toEqual([MERIT_MAX, 5])
    const join = decode(JSON.stringify({ t: 'join', player: { ...player, merit: 1e9 } })) as Extract<ServerMessage, { t: 'join' }> | null
    expect(join?.player.merit).toBe(MERIT_MAX)
    for (const merit of [-1, 0.5, '1', null]) {
      expect(welcomeOf([{ ...player, merit }]), String(merit)).toBeNull()
      expect(decode(JSON.stringify({ t: 'join', player: { ...player, merit } })), String(merit)).toBeNull()
    }
  })

  it('固定資料有 merit 的有效與無效範例', () => {
    expect(fixtures.client.some((m) => m.t === 'merit')).toBe(true)
    expect(fixtures.server.some((m) => m.t === 'merit')).toBe(true)
    const bad = fixtures.invalid.client.filter((v) => v.message.t === 'merit')
    expect(bad.length).toBeGreaterThanOrEqual(3)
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
    const msg = JSON.parse(text)
    this.sent.push(msg)
    // 正常的伺服器會回 pong；長時間快轉的測試才不會被當成半開連線
    if (msg.t === 'ping') this.receive({ t: 'pong', ts: msg.ts, serverTime: 0 })
  }
  close() {}
  open() {
    this.onopen?.()
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) })
  }
  drop(code = 1006) {
    this.readyState = 3
    this.onclose?.({ code })
  }
}

const welcome = { t: 'welcome', selfId: 'a', room: 'r', resumeToken: 't', serverTime: 0, auth: 'guest', players: [] }
const last = () => FakeSocket.instances[FakeSocket.instances.length - 1]!
const merits = (s: FakeSocket) => s.sent.filter((m) => m.t === 'merit').map((m) => m.merit)
const helloOf = (s: FakeSocket) => s.sent.find((m) => m.t === 'hello')!

let client: NetworkClient
function connectOnline(): void {
  client.connect()
  last().open()
  last().receive(welcome)
}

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

describe('NetworkClient.setMerit', () => {
  it('初始功德放進每次 hello（含重連）；沒給就不帶', () => {
    client = new NetworkClient({ url: 'ws://x', name: 'n', merit: 9 })
    connectOnline()
    expect(helloOf(last()).merit).toBe(9)
    last().drop()
    vi.advanceTimersByTime(60_000)
    last().open()
    expect(helloOf(last()).merit).toBe(9)
    client.dispose()
    client = new NetworkClient({ url: 'ws://x', name: 'n' })
    connectOnline()
    expect('merit' in helloOf(last())).toBe(false)
  })

  it('已連線：送出 merit；與目前相同不重送；無效值忽略', () => {
    client = new NetworkClient({ url: 'ws://x', name: 'n', merit: 1 })
    connectOnline()
    client.setMerit(1)
    client.setMerit(-1)
    client.setMerit(1.5)
    client.setMerit(MERIT_MAX + 1)
    expect(merits(last())).toEqual([])
    client.setMerit(3)
    expect(merits(last())).toEqual([3])
    client.setMerit(3)
    expect(merits(last())).toEqual([3])
  })

  it('同一瞬間連續 4 次：前 3 次送出，被限速後只補送最後一個值，且不重送確認', () => {
    client = new NetworkClient({ url: 'ws://x', name: 'n' })
    connectOnline()
    client.setMerit(1)
    client.setMerit(2)
    client.setMerit(3)
    client.setMerit(4)
    expect(merits(last())).toEqual([1, 2, 3])
    vi.advanceTimersByTime(1500)
    expect(merits(last())).toEqual([1, 2, 3])
    vi.advanceTimersByTime(1500)
    expect(merits(last())).toEqual([1, 2, 3, 4])
    vi.advanceTimersByTime(60_000)
    expect(merits(last())).toEqual([1, 2, 3, 4]) // 不做確認重送
  })

  it('被限速期間又改值：補送的是最新值', () => {
    client = new NetworkClient({ url: 'ws://x', name: 'n' })
    connectOnline()
    for (const v of [1, 2, 3, 4, 5, 6]) client.setMerit(v)
    vi.advanceTimersByTime(3000)
    expect(merits(last())).toEqual([1, 2, 3, 6])
  })

  it('斷線時不送；重連的 hello 帶最新值，且不再補送舊的待送值', () => {
    client = new NetworkClient({ url: 'ws://x', name: 'n', merit: 1 })
    connectOnline()
    last().drop()
    client.setMerit(4)
    client.setMerit(5)
    expect(merits(last())).toEqual([])
    vi.advanceTimersByTime(60_000)
    const second = last()
    expect(second).not.toBe(FakeSocket.instances[0])
    second.open()
    expect(helloOf(second).merit).toBe(5)
    second.receive(welcome)
    vi.advanceTimersByTime(10_000)
    expect(merits(second)).toEqual([])
  })
})
