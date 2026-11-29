import { describe, expect, it } from 'vitest'
import { t } from '../../i18n'
import { NO_HOLDER } from '../net/binaryFrame'
import { FOOTBALL_BALL } from '../world/sports/football'
import { RESULT_MS, Sports, type SportsHost } from './Sports'

function setup(opts: { online?: boolean; layout?: number } = {}) {
  const clock = { now: 10_000, offset: 0 }
  const toasts: string[] = []
  const played: string[] = []
  const looks: Array<[string | null, number]> = []
  const drawn: Array<{ kind: string | null; balls: Array<{ x: number; y: number; z: number }> }> = []
  const names = new Map<string, string>([['me', '小明'], ['p2', '阿虎']])
  const host: SportsHost = {
    online: opts.online ?? true,
    now: () => clock.now,
    selfId: () => (opts.online ?? true ? 'me' : 'local'),
    serverOffset: () => clock.offset,
    arenaLayout: () => opts.layout ?? 1,
    toast: (s) => toasts.push(s),
    play: (n) => played.push(n),
    setTeamLook: (id, team) => looks.push([id, team]),
    nameOf: (id) => names.get(id) ?? null,
    balls: { update: (kind, balls) => drawn.push({ kind, balls: balls.map((b) => ({ ...b })) }) },
    changed: () => {},
  }
  const s = new Sports(host)
  return { s, clock, toasts, played, looks, drawn }
}

const start = { t: 'match' as const, on: true, layout: 1, score: [0, 0] as [number, number], endsAt: 70_000 }
const ball = (o: Record<string, number | boolean> = {}) => ({ id: 0, frozen: false, holder: NO_HOLDER, x: 0, y: FOOTBALL_BALL.radius, z: 0, vx: 0, vy: 0, vz: 0, ...o })

describe('Sports：比賽狀態', () => {
  it('開始比賽只提示人在演武場的人；welcome 後的補送不提示', () => {
    const a = setup()
    a.s.onMatch(start)
    expect(a.toasts).toEqual([])
    expect(a.s.on).toBe(true)

    const b = setup()
    b.s.setZone('arena')
    b.s.onMatch(start)
    expect(b.toasts).toEqual([t('match.started', { name: t('arena.layout.football') })])

    const c = setup()
    c.s.setZone('arena')
    c.s.reset()
    c.s.onMatch(start)
    expect(c.toasts).toEqual([])
    expect(c.s.sportKey).toBe('football')
  })

  it('不認得的佈置當作沒在比賽', () => {
    const { s } = setup()
    s.onMatch({ ...start, layout: 3 })
    expect(s.on).toBe(false)
    s.onMatch({ ...start, layout: 200 })
    expect(s.sportKey).toBeNull()
  })

  it('有 winner 的結束不提示、顯示結果 8 秒；沒有 winner 的結束提示比賽結束', () => {
    const { s, clock, toasts } = setup()
    s.setZone('arena')
    clock.now += 2000
    s.onMatch(start)
    toasts.length = 0
    s.onMatch({ t: 'match', on: false, layout: 1, score: [5, 3], winner: 0 })
    expect(toasts).toEqual([])
    expect(s.ui(true)!.result).toEqual({ winner: 0, score: [5, 3] })
    clock.now += RESULT_MS - 1
    s.update(clock.now, 0.016, 0, 0, false)
    expect(s.ui(true)!.result).not.toBeNull()
    clock.now += 2
    s.update(clock.now, 0.016, 0, 0, false)
    expect(s.ui(true)!.result).toBeNull()

    s.onMatch(start)
    s.onMatch({ t: 'match', on: false, layout: 1, score: [1, 1] })
    expect(toasts.at(-1)).toBe(t('match.stopped'))
    expect(s.ui(true)!.result).toBeNull()
  })

  it('secsLeft 以伺服器時間算、向上取整；沒比賽為 null；不在演武場 ui 為 null', () => {
    const { s, clock } = setup()
    s.setZone('arena')
    expect(s.ui(true)).toMatchObject({ on: false, canStart: true, sport: t('arena.layout.football'), target: 5, secsLeft: null, myTeam: 0 })
    s.onMatch(start)
    clock.offset = 59_000.5 - clock.now // 伺服器時間 59000.5 → 剩 10999.5 ms
    expect(s.ui(true)!.secsLeft).toBe(11)
    expect(s.ui(false)).toBeNull()
    const key = s.uiKey(true)
    clock.offset += 1000
    expect(s.uiKey(true)).not.toBe(key)
  })

  it('沒有規則的佈置不能開始', () => {
    const { s } = setup({ layout: 2 })
    expect(s.ui(true)).toMatchObject({ canStart: false, target: null, sport: t('arena.layout.badminton') })
  })
})

describe('Sports：比分', () => {
  it('依 reason 選提示、播大鼓；以訊息裡的比分為準', () => {
    const { s, toasts, played } = setup()
    s.setZone('arena')
    s.onScore({ t: 'score', score: [1, 0], side: 0, by: 'p2', reason: 'goal' })
    s.onScore({ t: 'score', score: [1, 1], side: 1, reason: 'goal' })
    s.onScore({ t: 'score', score: [1, 2], side: 1, by: 'gone', reason: 'goal' })
    s.onScore({ t: 'score', score: [2, 2], side: 0, reason: 'own_goal' })
    s.onScore({ t: 'score', score: [3, 2], side: 0, reason: 'weird' })
    const dragon = t('team.dragon')
    const tiger = t('team.tiger')
    expect(toasts).toEqual([
      t('score.goal', { side: dragon, name: '阿虎' }),
      t('score.goalNoName', { side: tiger }),
      t('score.goalNoName', { side: tiger }),
      t('score.ownGoal', { side: dragon }),
    ])
    expect(played).toEqual(['drum', 'drum', 'drum', 'drum', 'drum'])
    expect(s.score).toEqual([3, 2])
  })

  it('人不在演武場只更新比分', () => {
    const { s, toasts, played } = setup()
    s.onScore({ t: 'score', score: [0, 1], side: 1, reason: 'goal' })
    expect(toasts).toEqual([])
    expect(played).toEqual([])
    expect(s.score).toEqual([0, 1])
  })
})

describe('Sports：隊伍', () => {
  it('自己選隊有提示；離開演武場自己先清成觀戰、伺服器的確認也不提示', () => {
    const { s, toasts, looks } = setup()
    s.setZone('arena')
    s.onTeam({ id: 'me', team: 2 })
    expect(toasts).toEqual([t('team.joined', { side: t('team.tiger') })])
    s.onTeam({ id: 'me', team: 0 })
    expect(toasts.at(-1)).toBe(t('team.left'))
    s.onTeam({ id: 'me', team: 1 })
    toasts.length = 0
    s.setZone('courtyard')
    expect(s.myTeam).toBe(0)
    expect(looks.at(-1)).toEqual([null, 0])
    s.onTeam({ id: 'me', team: 0 })
    expect(toasts).toEqual([])
  })

  it('遠端玩家：對照表與隊服；快照重建；不認得的值當觀戰；leave 移除', () => {
    const { s, looks } = setup()
    s.onTeam({ id: 'p2', team: 1 })
    expect(s.teams.get('p2')).toBe(1)
    expect(looks).toEqual([['p2', 1]])
    s.onTeam({ id: 'p2', team: 9 })
    expect(s.teams.has('p2')).toBe(false)
    s.reset()
    s.snapshotTeam('p3', 2)
    s.snapshotTeam('me', 1)
    expect(s.teams.get('p3')).toBe(2)
    expect(s.myTeam).toBe(1)
    expect(looks.at(-1)).toEqual([null, 1])
    s.remove('p3')
    expect(s.teams.size).toBe(0)
  })
})

describe('Sports：球', () => {
  it('人不在演武場、沒比賽時不畫；有幀才畫', () => {
    const { s, drawn, clock } = setup()
    s.onMatch(start)
    s.onBalls({ at: clock.now, balls: [ball()] })
    s.update(clock.now, 0.016, 5, 5, false)
    expect(drawn.at(-1)!.kind).toBeNull()
    s.setZone('arena')
    s.update(clock.now, 0.016, 5, 5, false)
    expect(drawn.at(-1)!.kind).toBeNull()
    s.onBalls({ at: clock.now, balls: [ball()] })
    s.update(clock.now, 0.016, 5, 5, false)
    expect(drawn.at(-1)).toEqual({ kind: 'football', balls: [{ x: 0, y: FOOTBALL_BALL.radius, z: 0 }] })
    s.onMatch({ t: 'match', on: false, layout: 1, score: [0, 0] })
    s.update(clock.now, 0.016, 5, 5, false)
    expect(drawn.at(-1)!.kind).toBeNull()
  })

  it('本機帶球預測：有隊伍時走進球會推動畫面上的球；觀戰、凍結時不推', () => {
    const run = (team: number, frozen: boolean) => {
      const { s, clock, drawn } = setup()
      s.setZone('arena')
      s.onMatch(start)
      s.snapshotTeam('me', team)
      // 從 -1 往 +x 走向球（3 m/s）
      let x = -1
      s.update(clock.now, 0.016, x, 0, false)
      s.onBalls({ at: clock.now, balls: [ball({ frozen })] })
      for (let i = 0; i < 40; i++) {
        clock.now += 1000 / 60
        x += 3 / 60
        s.update(clock.now, 1 / 60, x, 0, false)
      }
      return drawn.at(-1)!.balls[0]!.x
    }
    expect(run(1, false)).toBeGreaterThan(0.3)
    expect(run(0, false)).toBe(0)
    expect(run(1, true)).toBe(0)
  })
})

describe('Sports：離線模式', () => {
  it('自己當伺服器：開始比賽、選隊、球出現在中圈；觀戰踢球回 no_team，踢到回 null', () => {
    const { s, clock, toasts, drawn } = setup({ online: false })
    s.setZone('arena')
    s.offlineToggle()
    expect(s.on).toBe(true)
    expect(toasts).toEqual([t('match.started', { name: t('arena.layout.football') })])
    expect(s.offlineAction('kick', 0)).toBe('no_team')
    s.offlineTeam(1)
    expect(s.myTeam).toBe(1)
    // 開球凍結 1 秒，期間 2 Hz 送幀
    for (let i = 0; i < 90; i++) {
      clock.now += 1000 / 60
      s.update(clock.now, 1 / 60, 0.5, 0, false)
    }
    expect(drawn.at(-1)).toMatchObject({ kind: 'football', balls: [{ x: 0, z: 0 }] })
    // 球在自己的 -x 方向 0.5 公尺：面向 +x（π/2）踢不到，面向 -x 踢得到
    expect(s.offlineAction('kick', Math.PI / 2)).toBe('out_of_reach')
    expect(s.offlineAction('kick', -Math.PI / 2)).toBeNull()
  })

  it('結束比賽與切換佈置前的 offlineStop；不在演武場不能開始', () => {
    const { s } = setup({ online: false })
    s.offlineToggle()
    expect(s.on).toBe(false)
    s.setZone('arena')
    s.offlineToggle()
    s.offlineStop()
    expect(s.on).toBe(false)
  })
})
