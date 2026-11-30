import { describe, expect, it } from 'vitest'
import { t } from '../../i18n'
import { NO_HOLDER } from '../net/binaryFrame'
import { JUMP_MS } from '../gameplay/modules/jump'
import { BADMINTON } from '../world/courts'
import { FOOTBALL_BALL } from '../world/sports/football'
import { JUMP_WINDOW_MS, RESULT_MS, Sports, type SportsHost } from './Sports'

function setup(opts: { online?: boolean; layout?: number } = {}) {
  const clock = { now: 10_000, offset: 0 }
  const toasts: string[] = []
  const played: string[] = []
  const looks: Array<[string | null, number]> = []
  const drawn: Array<{ kind: string | null; balls: Array<{ x: number; y: number; z: number }> }> = []
  const holdLooks: Array<[string | null, number]> = []
  const props: Array<[string | null, number]> = []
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
    setHold: (id, item) => holdLooks.push([id, item]),
    balls: { update: (kind, balls) => drawn.push({ kind, balls: balls.map((b) => ({ ...b })) }) },
    props: { update: (kind, left) => props.push([kind, left]) },
    changed: () => {},
  }
  const s = new Sports(host)
  return { s, clock, toasts, played, looks, drawn, holdLooks, props }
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
    const { s } = setup({ layout: 3 })
    expect(s.ui(true)).toMatchObject({ canStart: false, target: null, sport: t('arena.layout.basketball') })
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

  it('羽球：rally 同進球的寫法；out、fault 各有提示', () => {
    const { s, toasts } = setup()
    s.setZone('arena')
    s.onScore({ t: 'score', score: [1, 0], side: 0, by: 'p2', reason: 'rally' })
    s.onScore({ t: 'score', score: [2, 0], side: 0, reason: 'rally' })
    s.onScore({ t: 'score', score: [2, 1], side: 1, reason: 'out' })
    s.onScore({ t: 'score', score: [3, 1], side: 0, reason: 'fault' })
    const dragon = t('team.dragon')
    expect(toasts).toEqual([
      t('score.goal', { side: dragon, name: '阿虎' }),
      t('score.goalNoName', { side: dragon }),
      t('score.out', { side: t('team.tiger') }),
      t('score.fault', { side: dragon }),
    ])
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

const badminton = { t: 'match' as const, on: true, layout: 2, score: [0, 0] as [number, number], endsAt: 700_000 }

describe('Sports：羽球的 hold', () => {
  it('遠端玩家的對照表：快照重建、join、下行 hold、leave；racketsLeft 扣掉拿著的人', () => {
    const { s, holdLooks } = setup()
    s.snapshotHold('p2', 1)
    s.snapshotHold('me', 1)
    s.snapshotHold('p3', 0)
    expect(s.myHold).toBe(1)
    expect([...s.holds]).toEqual([['p2', 1]])
    expect(holdLooks).toEqual([[null, 1]])
    expect(s.racketsLeft).toBe(BADMINTON.rackets - 2)
    s.onHold({ id: 'p4', item: 1 })
    s.onHold({ id: 'p5', item: 7 }) // 不認得的值當 0
    expect(s.racketsLeft).toBe(BADMINTON.rackets - 3)
    expect(holdLooks.slice(1)).toEqual([['p4', 1], ['p5', 0]])
    s.remove('p4')
    s.onHold({ id: 'p2', item: 0 })
    expect(s.holds.size).toBe(0)
    s.reset()
    expect(s.myHold).toBe(0)
    expect(s.racketsLeft).toBe(BADMINTON.rackets)
  })

  it('自己拿到／放回：人在演武場而且比賽進行中才提示', () => {
    const { s, toasts } = setup()
    s.onHold({ id: 'me', item: 1 }) // 不在演武場
    s.setZone('arena')
    s.onHold({ id: 'me', item: 1 }) // 沒在比賽
    expect(toasts).toEqual([])
    s.onMatch(badminton)
    toasts.length = 0
    s.onHold({ id: 'me', item: 0 })
    s.onHold({ id: 'me', item: 1 })
    s.onHold({ id: 'me', item: 1 }) // 沒變不提示
    expect(toasts).toEqual([t('hold.returned'), t('hold.took')])
  })

  it('離開演武場只清自己（不提示）；比賽結束清所有人，伺服器隨後的確認也不提示', () => {
    const { s, toasts, holdLooks } = setup()
    s.setZone('arena')
    s.onMatch(badminton)
    s.onHold({ id: 'me', item: 1 })
    s.onHold({ id: 'p2', item: 1 })
    toasts.length = 0
    holdLooks.length = 0
    s.setZone('courtyard')
    expect(s.myHold).toBe(0)
    expect(s.holds.get('p2')).toBe(1)
    expect(holdLooks).toEqual([[null, 0]])
    s.onHold({ id: 'me', item: 0 })
    s.setZone('arena')
    s.onHold({ id: 'me', item: 1 })
    toasts.length = 0
    holdLooks.length = 0
    s.onMatch({ t: 'match', on: false, layout: 2, score: [3, 1] })
    expect(s.myHold).toBe(0)
    expect(s.holds.size).toBe(0)
    expect(holdLooks).toEqual([[null, 0], ['p2', 0]])
    s.onHold({ id: 'me', item: 0 })
    expect(toasts).toEqual([t('match.stopped')])
  })

  it('器材：人在演武場、羽球比賽中才畫，帶架上的球拍數', () => {
    const { s, clock, props } = setup()
    s.onMatch(badminton)
    s.update(clock.now, 0.016, 0, 0, false)
    expect(props.at(-1)).toEqual([null, 8])
    s.setZone('arena')
    s.onHold({ id: 'p2', item: 1 })
    s.update(clock.now, 0.016, 0, 0, false)
    expect(props.at(-1)).toEqual(['badminton', 7])
    s.onMatch({ t: 'match', on: false, layout: 2, score: [0, 0] })
    s.update(clock.now, 0.016, 0, 0, false)
    expect(props.at(-1)).toEqual([null, 8])
  })

  it('主要／次要動作、按 F 前的提示、靠近球拍架；uiKey 跟著靠近與拿拍變', () => {
    const { s, clock } = setup()
    s.onMatch(badminton)
    expect(s.secondaryAction()).toBeNull() // 不在演武場
    s.setZone('arena')
    expect(s.primaryAction()).toBe('hit')
    expect(s.secondaryAction()).toBe('grab')
    expect(s.primaryHint()).toBe('team.none')
    s.snapshotTeam('me', 1)
    expect(s.primaryHint()).toBe('hold.noRacket')
    const far = s.uiKey(true)
    s.update(clock.now, 0.016, 3.5, 4.0, false)
    expect(s.nearRack(3.5, 4.0)).toBe(true)
    expect(s.nearRack(3.5, 2.9)).toBe(false)
    const near = s.uiKey(true)
    expect(near).not.toBe(far)
    s.onHold({ id: 'me', item: 1 })
    expect(s.primaryHint()).toBeNull()
    expect(s.uiKey(true)).not.toBe(near)
    // 足球沒有次要動作，也不需要器材
    s.onMatch({ t: 'match', on: false, layout: 2, score: [0, 0] })
    s.onMatch(start)
    expect(s.secondaryAction()).toBeNull()
    expect(s.primaryHint()).toBeNull()
  })

  it('連線時發球懸停的羽毛球畫在幀裡的位置（不落地）', () => {
    const { s, clock, drawn } = setup()
    s.setZone('arena')
    s.onMatch(badminton)
    s.onBalls({ at: clock.now - 200, balls: [ball({ frozen: true, x: 3.5, y: 1, z: 0 })] })
    for (let i = 0; i < 30; i++) {
      clock.now += 1000 / 60
      s.update(clock.now, 1 / 60, 0, 0, false)
    }
    expect(drawn.at(-1)).toEqual({ kind: 'badminton', balls: [{ x: 3.5, y: 1, z: 0 }] })
  })
})

describe('Sports：離線模式的羽球', () => {
  const play = () => {
    const env = setup({ online: false, layout: 2 })
    const { s, clock } = env
    const run = (n: number, x: number, z: number) => {
      for (let i = 0; i < n; i++) {
        clock.now += 1000 / 60
        s.update(clock.now, 1 / 60, x, z, false)
      }
    }
    s.setZone('arena')
    s.offlineToggle()
    s.offlineTeam(1)
    run(2, 3.5, 4.0)
    return { ...env, run }
  }

  it('拿／放球拍走主機的 hold（有提示）；沒拿拍擊球回 no_racket；結束比賽清掉', () => {
    const { s, toasts, run, drawn } = play()
    expect(drawn.at(-1)).toEqual({ kind: 'badminton', balls: [{ x: 3.5, y: 1, z: 0 }] })
    expect(s.offlineAction('hit', -Math.PI / 2)).toBe('no_racket')
    expect(s.offlineAction('grab', 0)).toBeNull()
    run(1, 3.5, 4.0)
    expect(s.myHold).toBe(1)
    expect(s.racketsLeft).toBe(7)
    expect(toasts.at(-1)).toBe(t('hold.took'))
    expect(s.offlineAction('grab', 0)).toBeNull()
    run(1, 3.5, 4.0)
    expect(s.myHold).toBe(0)
    expect(toasts.at(-1)).toBe(t('hold.returned'))
    s.offlineAction('grab', 0)
    run(1, 3.5, 4.0)
    s.offlineStop()
    expect(s.myHold).toBe(0)
  })

  it('發球落在對方場內：龍隊得分（rally，有擊球者的名字）', () => {
    const { s, toasts, run } = play()
    s.offlineAction('grab', 0)
    run(1, 3.5, 4.0)
    run(2, 3.5, 0.6)
    expect(s.offlineAction('hit', -Math.PI / 2)).toBeNull()
    let landed = false
    for (let i = 0; i < 600 && !landed; i++) {
      run(1, 3.5, 0.6)
      landed = s.score[0] + s.score[1] > 0
    }
    expect(s.score).toEqual([1, 0])
    expect(toasts.at(-1)).toBe(t('score.goalNoName', { side: t('team.dragon') }))
  })

  it('離線主機判斷「剛跳過」的時間窗與 jump 動作一樣長', () => {
    expect(JUMP_WINDOW_MS).toBe(JUMP_MS)
  })
})

const volleyball = { t: 'match' as const, on: true, layout: 4, score: [0, 0] as [number, number], endsAt: 700_000 }

describe('Sports：排球', () => {
  it('主要動作是 hit、沒有次要動作；按 F 的提示只有觀戰時的選隊', () => {
    const { s } = setup()
    s.setZone('arena')
    s.onMatch(volleyball)
    expect(s.sportKey).toBe('volleyball')
    expect(s.primaryAction()).toBe('hit')
    expect(s.secondaryAction()).toBeNull()
    expect(s.primaryHint()).toBe('team.none')
    s.snapshotTeam('me', 2)
    expect(s.primaryHint()).toBeNull()
  })

  it('fault 在排球是四次擊球、在羽球是連擊；rally、out 沿用', () => {
    const { s, toasts } = setup()
    s.setZone('arena')
    s.onMatch(volleyball)
    toasts.length = 0
    s.onScore({ t: 'score', score: [0, 1], side: 1, reason: 'fault' })
    s.onScore({ t: 'score', score: [0, 2], side: 1, reason: 'out' })
    s.onScore({ t: 'score', score: [1, 2], side: 0, by: 'p2', reason: 'rally' })
    const shown = toasts.splice(0)
    s.onMatch({ t: 'match', on: false, layout: 4, score: [0, 0] })
    s.onMatch(badminton)
    toasts.length = 0
    s.onScore({ t: 'score', score: [0, 1], side: 1, reason: 'fault' })
    const tiger = t('team.tiger')
    expect([...shown, ...toasts]).toEqual([
      t('score.fourHits', { side: tiger }),
      t('score.out', { side: tiger }),
      t('score.goal', { side: t('team.dragon'), name: '阿虎' }),
      t('score.fault', { side: tiger }),
    ])
  })

  it('離線：發球的球懸在龍隊發球位 (8.5, 2.2, 0)，不落地', () => {
    const { s, clock, drawn } = setup({ online: false, layout: 4 })
    s.setZone('arena')
    s.offlineToggle()
    for (let i = 0; i < 60; i++) {
      clock.now += 1000 / 60
      s.update(clock.now, 1 / 60, 0, 0, false)
    }
    expect(drawn.at(-1)).toEqual({ kind: 'volleyball', balls: [{ x: 8.5, y: 2.2, z: 0 }] })
  })

  it('離線：龍隊發球過網落在 −x 場內，龍隊得 1 分，2 秒後球回到龍隊發球位', () => {
    const { s, clock, drawn, toasts } = setup({ online: false, layout: 4 })
    const run = (n: number) => {
      for (let i = 0; i < n; i++) {
        clock.now += 1000 / 60
        s.update(clock.now, 1 / 60, 8.5, 0.6, false)
      }
    }
    s.setZone('arena')
    s.offlineToggle()
    expect(s.offlineAction('hit', -Math.PI / 2)).toBe('no_team')
    s.offlineTeam(1)
    run(2)
    expect(s.offlineAction('hit', -Math.PI / 2)).toBeNull()
    let minX = Infinity
    for (let i = 0; i < 600 && s.score[0] === 0; i++) {
      run(1)
      minX = Math.min(minX, drawn.at(-1)!.balls[0]?.x ?? Infinity)
    }
    expect(s.score).toEqual([1, 0])
    expect(minX).toBeLessThan(0)
    expect(minX).toBeGreaterThan(-9)
    expect(toasts.at(-1)).toBe(t('score.goalNoName', { side: t('team.dragon') }))
    run(150)
    expect(drawn.at(-1)!.balls).toEqual([{ x: 8.5, y: 2.2, z: 0 }])
  })
})
