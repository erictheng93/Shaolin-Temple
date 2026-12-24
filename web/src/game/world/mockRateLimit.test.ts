// mock 伺服器的限速要和 server/src/rate_limit.rs 一樣：outfit、title、match、fair、arena 共用一個額度（突發 3、每 2 秒 1 則），
// team 另計；通過型別解析的訊息不論有沒有作用都扣額度，超過就靜默丟棄。
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../../../scripts/mock-server.mjs', import.meta.url))

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address() as { port: number }
      s.close(() => resolve(port))
    })
  })

let mock: ChildProcess
let url = ''
beforeAll(async () => {
  const port = await freePort()
  url = `ws://127.0.0.1:${port}/ws`
  mock = spawn(process.execPath, [SCRIPT, '0', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise<void>((resolve, reject) => {
    mock.stdout!.on('data', (d) => String(d).includes('mock server') && resolve())
    mock.on('exit', (code) => reject(new Error(`mock exited: ${code}`)))
  })
}, 20_000)
afterAll(() => void mock.kill())

/** 以新玩家連上、依序送出訊息，回傳到 pong 為止收到的訊息型別（不含二進位幀）。 */
async function replies(send: object[]): Promise<string[]> {
  const ws = new WebSocket(url)
  const got: string[] = []
  let ready = false
  await new Promise<void>((resolve, reject) => {
    ws.onerror = () => reject(new Error('ws error'))
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: 6, name: 'a' }))
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return
      const m = JSON.parse(e.data) as { t: string }
      // 第一個 pong 之前是 welcome 補送的訊息（稱號、前一個案例留下的廟會狀態），不算回應
      if (m.t === 'welcome') ws.send(JSON.stringify({ t: 'ping', ts: 0 }))
      else if (m.t !== 'pong') got.push(m.t)
      else if (!ready) {
        ready = true
        got.length = 0
        for (const msg of [...send, { t: 'ping', ts: 1 }]) ws.send(JSON.stringify(msg))
      } else resolve()
    }
  })
  ws.close()
  return got
}

describe('mock 伺服器的限速', () => {
  const fair = { t: 'fair', open: true }
  const outfit = { t: 'outfit', outfit: 7 }

  it('fair 與 outfit 共用額度', async () => {
    expect(await replies([fair, fair, fair, outfit])).toEqual(['fair', 'fair', 'fair'])
  })

  it('沒有作用的 arena、match 也扣共用額度', async () => {
    const arena = { t: 'arena', layout: 1 }
    const match = { t: 'match', on: true }
    expect(await replies([arena, match, arena, fair])).toEqual([])
  })

  it('team 有自己的額度，沒有作用的也扣', async () => {
    const team = { t: 'team', team: 1 }
    const toArena = { t: 'zone', zone: 'arena', x: 0, z: -10, heading: 0 }
    const got = await replies([team, team, team, toArena, team, fair])
    expect(got.filter((t) => t === 'team' || t === 'fair')).toEqual(['fair'])
  })
})
