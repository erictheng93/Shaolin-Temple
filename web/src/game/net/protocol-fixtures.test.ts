import fixtures from '../../../../server/tests/protocol-v6.json'
import { describe, expect, it } from 'vitest'
import {
  ACTION_CODES,
  decodeAction,
  decodeBalls,
  decodeCars,
  encodeAction,
  encodeBalls,
  encodeBatch,
  encodeCars,
  unwrapStartedAt,
  type BatchMessage,
  type BallWireState,
  type CarWireState,
} from './binaryFrame'
import { TOOL_SHED_ENTRANCE } from '../world/layout'
import { FrameContext, KIND_COUNT, PROTOCOL_VERSION, TEAM_COUNT, decode, encode, type ClientMessage, type DecodeContext } from './protocol'

const fromHex = (hex: string): ArrayBuffer => {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out.buffer
}
const toHex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')

it('Rust 共用 v6 固定資料可由前端收發', () => {
  expect(PROTOCOL_VERSION).toBe(6) // 固定資料檔名是 v6；升版時要連同固定資料一起換
  for (const m of fixtures.client) if (m.t === 'hello') expect(m.v).toBe(PROTOCOL_VERSION)
  for (const message of fixtures.server) expect(decode(JSON.stringify(message))).toEqual(message)
  for (const message of fixtures.client) expect(JSON.parse(encode(message as ClientMessage))).toEqual(message)
})

it('車種數量與固定資料 kindCount 相同', () => {
  expect(KIND_COUNT).toBe(fixtures.kindCount)
})

it('固定資料涵蓋 v4/v5 新增的訊息：welcome.auth 三種身份、name、rename、帶／不帶 session 的 hello、car、carGone、knock', () => {
  const auths = fixtures.server.flatMap((m) => (m.t === 'welcome' && 'auth' in m ? [m.auth] : []))
  expect(new Set(auths)).toEqual(new Set(['guest', 'google', 'line']))
  expect(fixtures.server.some((m) => m.t === 'name')).toBe(true)
  expect(fixtures.server.some((m) => m.t === 'car')).toBe(true)
  expect(fixtures.server.some((m) => m.t === 'carGone')).toBe(true)
  expect(fixtures.server.some((m) => m.t === 'knock')).toBe(true)
  expect(fixtures.client.some((m) => m.t === 'rename')).toBe(true)
  expect(fixtures.client.some((m) => m.t === 'claim')).toBe(true)
  expect(fixtures.client.some((m) => m.t === 'ride')).toBe(true)
  expect(fixtures.client.some((m) => m.t === 'drive')).toBe(true)
  const hellos = fixtures.client.filter((m) => m.t === 'hello')
  expect(hellos.some((m) => 'session' in m)).toBe(true)
  expect(hellos.some((m) => !('session' in m))).toBe(true)
})

it('invalid.server：前端 decode() 全部拒絕', () => {
  expect(fixtures.invalid.server.length).toBeGreaterThanOrEqual(8)
  for (const v of fixtures.invalid.server) expect(decode(JSON.stringify(v.message)), v.name).toBeNull()
})

describe('moves／sync 二進位幀（與 Rust 共用的測試向量）', () => {
  it('解碼結果與 decoded 完全相同', () => {
    expect(fixtures.binary.valid.length).toBeGreaterThanOrEqual(6)
    for (const v of fixtures.binary.valid) expect(decode(fromHex(v.hex)), v.name).toEqual(v.decoded)
  })

  it('mock 伺服器使用的編碼器產生相同的位元組', () => {
    for (const v of fixtures.binary.valid) expect(toHex(encodeBatch(v.input as BatchMessage)!), v.name).toBe(v.hex)
  })

  it('長度不合、未知幀型、筆數或座標超出範圍都整則拒絕', () => {
    expect(fixtures.binary.invalid.length).toBeGreaterThanOrEqual(8)
    for (const v of fixtures.binary.invalid) expect(decode(fromHex(v.hex)), v.name).toBeNull()
  })
})

describe('action 二進位幀（與 Rust 共用的測試向量）', () => {
  const { action } = fixtures.binary

  it('動作編號對照表與固定資料（= server/src/world.rs 的 ACTIONS）相同', () => {
    expect([...ACTION_CODES]).toEqual(action.codes)
  })

  it('編碼結果等於 hex，解碼結果等於 decoded', () => {
    expect(action.valid.length).toBe(action.codes.length)
    for (const v of action.valid) {
      expect(toHex(encodeAction(v.input)!), v.name).toBe(v.hex)
      expect(decodeAction(fromHex(v.hex)), v.name).toEqual(v.decoded)
    }
  })

  it('長度不符、n 超過 127、未知動作編號都整則拒絕', () => {
    expect(action.invalid.length).toBeGreaterThanOrEqual(6)
    const ctx: DecodeContext = { playerIdOf: () => 'p', serverNow: () => 0 }
    for (const v of action.invalid) {
      expect(decodeAction(fromHex(v.hex)), v.name).toBeNull()
      expect(decode(fromHex(v.hex), ctx), v.name).toBeNull()
    }
  })

  it('startedAt 由低 32 位元與參考時間還原（含回繞與範圍邊界）', () => {
    expect(action.unwrap.length).toBeGreaterThanOrEqual(8)
    for (const v of action.unwrap) expect(unwrapStartedAt(v.low, v.reference), v.name).toBe(v.startedAt)
  })

  it('decode() 以 DecodeContext 還原成與 v2 JSON 相同的形狀；沒有 ctx 或對照不到 n 時回傳 null', () => {
    for (const v of action.valid) {
      const ctx: DecodeContext = {
        playerIdOf: (n) => (n === v.input.n ? `p-${n}` : undefined),
        serverNow: () => v.input.startedAt + 80.5,
      }
      expect(decode(fromHex(v.hex), ctx), v.name).toEqual({
        t: 'action',
        playerId: `p-${v.input.n}`,
        id: v.input.id,
        startedAt: v.input.startedAt,
      })
      expect(decode(fromHex(v.hex)), v.name).toBeNull()
      expect(decode(fromHex(v.hex), { ...ctx, playerIdOf: () => undefined }), v.name).toBeNull()
    }
  })

  it('FrameContext 以 welcome／pong 的 serverTime 校正時鐘', () => {
    let now = 1000
    const ctx = new FrameContext(() => now)
    ctx.observe({ t: 'welcome', selfId: 'a', room: 'r', resumeToken: 't', serverTime: 5_000_000, players: [], cars: [], auth: 'guest' })
    now = 1500
    expect(ctx.serverNow()).toBe(5_000_500)
    ctx.observe({ t: 'pong', ts: 0, serverTime: 6_000_000 })
    now = 1600
    expect(ctx.serverNow()).toBe(6_000_100)
  })
})

describe('cars 二進位幀（與 Rust 共用的測試向量）', () => {
  const { cars } = fixtures.binary

  it('編碼結果等於 hex，解碼結果等於 decoded', () => {
    for (const v of cars.valid) {
      expect(toHex(encodeCars(v.input.ack, v.input.cars as CarWireState[])!), v.name).toBe(v.hex)
      const decoded = decodeCars(fromHex(v.hex))
      expect(decoded, v.name).not.toBeNull()
      expect(decoded!.ack, v.name).toBe(v.decoded.ack)
      expect(decoded!.cars.length, v.name).toBe(v.decoded.cars.length)
      for (let i = 0; i < decoded!.cars.length; i++) {
        const actual = decoded!.cars[i]!
        const expected = v.decoded.cars[i]!
        expect(actual.c, v.name).toBe(expected.c)
        expect(actual.occupied, v.name).toBe(expected.occupied)
        expect(actual.bump, v.name).toBe(expected.bump)
        expect(actual.x, v.name).toBeCloseTo(expected.x, 2)
        expect(actual.z, v.name).toBeCloseTo(expected.z, 2)
        let d = ((actual.heading - expected.heading) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)
        if (d > Math.PI) d = 2 * Math.PI - d
        expect(d, v.name).toBeLessThan(1e-4)
        expect(actual.vx, v.name).toBeCloseTo(expected.vx, 2)
        expect(actual.vz, v.name).toBeCloseTo(expected.vz, 2)
        expect(actual.w, v.name).toBeCloseTo(expected.w, 2)
      }
      expect(decode(fromHex(v.hex)), v.name).toEqual({
        t: 'cars',
        ack: v.decoded.ack,
        cars: decoded!.cars,
      })
    }
  })

  it('格式不符或超出限制回傳 null', () => {
    for (const v of cars.invalid) {
      expect(decodeCars(fromHex(v.hex)), v.name).toBeNull()
      expect(decode(fromHex(v.hex)), v.name).toBeNull()
    }
  })
})

it('隊伍數與固定資料 teamCount 相同', () => {
  expect(TEAM_COUNT).toBe(fixtures.teamCount)
})

it('固定資料涵蓋運動訊息：match、team 上下行都有，score 只有下行', () => {
  for (const t of ['match', 'score', 'team']) expect(fixtures.server.some((m) => m.t === t), `server ${t}`).toBe(true)
  for (const t of ['match', 'team']) expect(fixtures.client.some((m) => m.t === t), `client ${t}`).toBe(true)
  expect(fixtures.client.some((m) => m.t === 'score')).toBe(false)
  const matches = fixtures.server.filter((m) => m.t === 'match')
  expect(matches.some((m) => 'endsAt' in m)).toBe(true)
  expect(matches.some((m) => 'winner' in m)).toBe(true)
  const scores = fixtures.server.filter((m) => m.t === 'score')
  expect(scores.some((m) => 'by' in m)).toBe(true)
  expect(scores.some((m) => !('by' in m))).toBe(true)
})

it('固定資料涵蓋 hold（server）與帶 hold 的快照；hold 的 action 上行（grab、hit）與無效的 hold', () => {
  const holds = fixtures.server.filter((m) => m.t === 'hold')
  expect(holds.some((m) => 'item' in m && m.item === 1)).toBe(true)
  expect(holds.some((m) => 'item' in m && m.item === 0)).toBe(true)
  const snaps = (fixtures.server as Array<{ t: string; player?: { hold?: number }; players?: Array<{ hold?: number }> }>).flatMap((m) => (m.t === 'join' ? [m.player!] : (m.players ?? [])))
  expect(snaps.some((p) => p.hold === 1)).toBe(true)
  expect(fixtures.client.some((m) => m.t === 'action' && 'id' in m && m.id === 'grab')).toBe(true)
  expect(fixtures.client.some((m) => m.t === 'action' && 'id' in m && m.id === 'hit')).toBe(true)
  expect(fixtures.invalid.server.filter((v) => v.message.t === 'hold' || ('player' in v.message && 'hold' in (v.message.player as object))).length).toBeGreaterThanOrEqual(3)
})

it('固定資料涵蓋 round：三種階段、countdownEndsAt 有與無、times／goals 含 null 與數字；無效的 round 全部被拒絕', () => {
  const rounds = fixtures.server.filter((m) => m.t === 'round') as Array<Record<string, unknown>>
  expect(new Set(rounds.map((m) => m.phase))).toEqual(new Set(['countdown', 'live', 'waiting']))
  expect(new Set(rounds.map((m) => m.no))).toEqual(new Set([1, 2]))
  expect(rounds.some((m) => m.countdownEndsAt === null)).toBe(true)
  expect(rounds.some((m) => typeof m.countdownEndsAt === 'number')).toBe(true)
  expect(rounds.some((m) => (m.times as unknown[]).includes(null))).toBe(true)
  expect(rounds.some((m) => (m.times as unknown[]).every((t) => typeof t === 'number'))).toBe(true)
  const bad = fixtures.invalid.server.filter((v) => v.message.t === 'round')
  expect(bad.length).toBeGreaterThanOrEqual(12)
  for (const v of bad) expect(decode(JSON.stringify(v.message)), v.name).toBeNull()
  expect(fixtures.arenaLayoutCount).toBe(6)
  expect(fixtures.client.some((m) => m.t === 'arena' && 'layout' in m && m.layout === 5)).toBe(true)
  expect(fixtures.invalid.client.some((v) => v.message.t === 'arena' && 'layout' in v.message && v.message.layout === 6)).toBe(true)
})

describe('round 訊息的 decode', () => {
  const base = {
    t: 'round',
    no: 1,
    attack: 0,
    phase: 'live',
    at: 1_764_400_000_000,
    countdownEndsAt: null,
    hits: 3,
    goal: 20,
    elapsedMs: 12_345,
    times: [null, null],
    goals: [null, null],
  }
  const dec = (patch: Record<string, unknown>) => decode(JSON.stringify({ ...base, ...patch }))
  it('合法的訊息原樣收下（含倒數時的 countdownEndsAt、第 2 輪帶第 1 輪的結果）', () => {
    expect(dec({})).toEqual(base)
    expect(dec({ phase: 'countdown', countdownEndsAt: base.at + 3000, hits: 0, goal: 0, elapsedMs: 0 })).toMatchObject({ phase: 'countdown', countdownEndsAt: base.at + 3000 })
    expect(dec({ no: 2, attack: 1, phase: 'waiting', times: [102_300, null], goals: [20, null] })).toMatchObject({ no: 2, attack: 1, phase: 'waiting' })
  })
  it('欄位的邊界：no 只有 1、2；attack 只有 0、1；hits／goal 0～255；毫秒與 times／goals 的元素是非負整數或 null', () => {
    for (const ok of [{ no: 2 }, { attack: 1 }, { hits: 0 }, { hits: 255 }, { goal: 255 }, { at: 0 }, { elapsedMs: 0 }, { times: [0, 600_000] }, { goals: [30, 30] }]) expect(dec(ok), JSON.stringify(ok)).not.toBeNull()
    for (const bad of [{ no: 0 }, { no: 3 }, { no: '1' }, { attack: 2 }, { attack: -1 }, { hits: 256 }, { hits: -1 }, { hits: 1.5 }, { goal: 256 }, { at: -1 }, { at: 1.5 }, { at: '1' }, { elapsedMs: -1 }, { elapsedMs: 0.5 }]) {
      expect(dec(bad), JSON.stringify(bad)).toBeNull()
    }
  })
  it('phase 只有 countdown、live、waiting；countdownEndsAt 是非負整數或 null', () => {
    for (const phase of ['done', 'LIVE', '', null, 1]) expect(dec({ phase }), String(phase)).toBeNull()
    for (const countdownEndsAt of [-1, 1.5, '3000', undefined]) expect(dec({ countdownEndsAt }), String(countdownEndsAt)).toBeNull()
  })
  it('times／goals 必須剛好兩個元素，元素是非負整數或 null', () => {
    for (const times of [[], [1], [1, 2, 3], [-1, null], [1.5, null], ['1', null], 'x', null, undefined]) expect(dec({ times }), JSON.stringify(times)).toBeNull()
    for (const goals of [[], [10], [null, null, null], [null, -1], [null, 0.5], {}]) expect(dec({ goals }), JSON.stringify(goals)).toBeNull()
  })
  it('缺少任何必要欄位都整則拒絕', () => {
    for (const key of ['no', 'attack', 'phase', 'at', 'countdownEndsAt', 'hits', 'goal', 'elapsedMs', 'times', 'goals']) {
      const m: Record<string, unknown> = { ...base }
      delete m[key]
      expect(decode(JSON.stringify(m)), key).toBeNull()
    }
  })
})

describe('balls 二進位幀（與 Rust 共用的測試向量）', () => {
  const { balls } = fixtures.binary

  it('編碼結果等於 hex，decodeBalls 的結果等於 decoded', () => {
    expect(balls.valid.length).toBeGreaterThanOrEqual(4)
    for (const v of balls.valid) {
      expect(toHex(encodeBalls(v.input.at, v.input.balls as BallWireState[])!), v.name).toBe(v.hex)
      expect(decodeBalls(fromHex(v.hex)), v.name).toEqual(v.decoded)
    }
  })

  it('decode() 以 DecodeContext 還原成 { t: balls, at, balls }（at 由低 32 位元與伺服器時間還原）；沒有 ctx 回 null', () => {
    for (const v of balls.valid) {
      const ctx: DecodeContext = { playerIdOf: () => undefined, serverNow: () => v.input.at + 80.5 }
      expect(decode(fromHex(v.hex), ctx), v.name).toEqual({
        t: 'balls',
        at: unwrapStartedAt(v.decoded.timeLow, v.input.at + 80.5),
        balls: v.decoded.balls,
      })
      expect(unwrapStartedAt(v.decoded.timeLow, v.input.at + 80.5), v.name).toBe(v.input.at)
      expect(decode(fromHex(v.hex)), v.name).toBeNull()
    }
  })

  it('長度、球數或數值超出範圍都整則拒絕', () => {
    expect(balls.invalid.length).toBeGreaterThanOrEqual(6)
    const ctx: DecodeContext = { playerIdOf: () => undefined, serverNow: () => 0 }
    for (const v of balls.invalid) {
      expect(decodeBalls(fromHex(v.hex)), v.name).toBeNull()
      expect(decode(fromHex(v.hex), ctx), v.name).toBeNull()
    }
  })
})

it('工具間入口與伺服器共用固定資料', () => {
  expect(TOOL_SHED_ENTRANCE).toEqual(fixtures.toolShedEntrance)
})

it('舊分頁接受未識別稱號並只保留已知的解鎖線', () => {
  const title = { t: 'title', id: 'a', track: 'future', tier: 2 }
  expect(decode(JSON.stringify(title))).toEqual(title)
  expect(decode(JSON.stringify({ t: 'titles', unlocked: { future: 3, bear: 1 } })))
    .toEqual({ t: 'titles', unlocked: { bear: 1 } })
})
