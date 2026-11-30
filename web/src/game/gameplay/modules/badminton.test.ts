import { describe, expect, it } from 'vitest'
import { t } from '../../../i18n'
import { badmintonModule, GRAB_MS, HIT_MS, SWING_MS, VOLLEY_HIT_MS } from './badminton'
import { pose, setup } from './testHarness'

describe('badminton 模組', () => {
  it('註冊擊與拿（擊拍聲、動畫）；uninstall 清除全部註冊', () => {
    const { anim, actions, sfx, uninstall } = setup(badmintonModule)
    const hit = actions.get('hit')!
    const grab = actions.get('grab')!
    expect(t(hit.label)).toBe(t('action.hit'))
    expect(hit).toMatchObject({ glyph: '擊', cooldownMs: 500, animation: 'hit', durationMs: HIT_MS })
    expect(HIT_MS).toBe(Math.max(SWING_MS, VOLLEY_HIT_MS))
    expect(grab).toMatchObject({ glyph: '拿', cooldownMs: 500, animation: 'grab', durationMs: GRAB_MS })
    expect(t(grab.label)).toBe(t('action.grab'))
    expect(hit.locksMovement).toBeFalsy()
    expect(grab.locksMovement).toBeFalsy()
    expect(anim.hasClip('hit') && anim.hasClip('grab')).toBe(true)
    expect([...sfx]).toEqual(['racket', 'slap'])
    uninstall()
    expect(actions.list()).toEqual([])
    expect(anim.hasClip('hit') || anim.hasClip('grab')).toBe(false)
    expect(sfx.size).toBe(0)
  })

  it('擊：羽球比賽中而且手上有球拍才出現；拿：羽球比賽中而且靠近球拍架才出現', () => {
    const { actions, sport } = setup(badmintonModule)
    const hit = actions.get('hit')!
    const grab = actions.get('grab')!
    sport.holding = 1
    sport.nearRack = true
    expect(hit.shown!()).toBe(false)
    expect(grab.shown!()).toBe(false)
    sport.current = 'football'
    expect(hit.shown!() || grab.shown!()).toBe(false)
    sport.current = 'badminton'
    expect(hit.shown!() && grab.shown!()).toBe(true)
    sport.holding = 0
    sport.nearRack = false
    expect(hit.shown!() || grab.shown!()).toBe(false)
    sport.aimDir = 2.3456
    expect(hit.data!()).toEqual({ dir: 2.35 })
  })

  it('拿（籃球）：有隊伍、手上沒球、靠近球或對方持球者才出現', () => {
    const g = setup(badmintonModule)
    g.sport.current = 'basketball'
    g.sport.nearBall = true
    g.sport.nearRack = true
    const shown = g.actions.get('grab')!.shown!
    expect(shown()).toBe(false) // 觀戰
    g.sport.team = 2
    expect(shown()).toBe(true)
    g.sport.holding = 2
    expect(shown()).toBe(false)
    g.sport.holding = 0
    g.sport.nearBall = false
    expect(shown()).toBe(false)
  })

  it('本機在確認時播擊拍聲；遠端玩家在同場景依距離衰減', () => {
    const { actions, events, played, positions } = setup(badmintonModule)
    actions.get('hit')!.onConfirmed!()
    expect(played.map((p) => p.name)).toEqual(['racket'])
    expect(actions.get('grab')!.onConfirmed).toBeUndefined()
    positions.set('local', { x: 0, z: 0, zone: 'arena' })
    const ev = { playerId: 'p2', actionId: 'hit', local: false, zone: 'arena', startedAt: 0, x: 14, z: 0 }
    events.emit('actionPerformed', ev)
    expect(played[1]).toMatchObject({ name: 'racket', gain: 0.35 })
    events.emit('actionPerformed', { ...ev, zone: 'courtyard' })
    events.emit('actionPerformed', { ...ev, local: true })
    events.emit('actionPerformed', { ...ev, actionId: 'grab' })
    expect(played).toHaveLength(2)
  })

  it('揮拍：先往後扭、引拍，再往前扭、前傾揮出，最後回正', () => {
    const { anim, sport } = setup(badmintonModule)
    sport.current = 'badminton'
    // 片段長 HIT_MS，揮拍只用前 SWING_MS：以揮拍自己的進度換算
    const at = (q: number) => pose(anim, 'hit', HIT_MS, (q * SWING_MS) / HIT_MS)
    const wind = at(0.35)
    expect(wind.pivot.rotation.y).toBeGreaterThan(0.4)
    expect(wind.propAngle).toBeLessThan(-0.6)
    const strike = at(0.6)
    expect(strike.pivot.rotation.y).toBeLessThan(-0.35)
    expect(strike.pivot.rotation.x).toBeGreaterThan(0.2)
    expect(strike.propAngle).toBeGreaterThan(1)
    expect(at(0.5).lift).toBeGreaterThan(0)
    const end = at(0.999)
    expect(pose(anim, 'hit', HIT_MS, 0.99).propAngle).toBe(0)
    expect(end.pivot.rotation.y).toBeCloseTo(0, 2)
    expect(end.propAngle).toBeCloseTo(0, 2)
  })

  it('拿球拍：微微前傾再收回', () => {
    const { anim } = setup(badmintonModule)
    expect(pose(anim, 'grab', GRAB_MS, 0.5).pivot.rotation.x).toBeCloseTo(0.25, 5)
    expect(pose(anim, 'grab', GRAB_MS, 0.999).pivot.rotation.x).toBeCloseTo(0, 2)
  })
})

describe('hit 由羽球與排球共用', () => {
  it('排球比賽中有隊伍才顯示（不需要球拍）；觀戰不顯示', () => {
    const { actions, sport } = setup(badmintonModule)
    const hit = actions.get('hit')!
    sport.current = 'volleyball'
    expect(hit.shown!()).toBe(false)
    sport.holding = 1
    expect(hit.shown!()).toBe(false)
    sport.team = 2
    sport.holding = 0
    expect(hit.shown!()).toBe(true)
    // 羽球有隊伍沒球拍仍不顯示
    sport.current = 'badminton'
    expect(hit.shown!()).toBe(false)
  })

  it('片段依目前的運動分派：排球雙手上舉後仰、前推小跳、回正，不動球拍', () => {
    const { anim, sport } = setup(badmintonModule)
    sport.current = 'volleyball'
    const raise = pose(anim, 'hit', HIT_MS, 0.3)
    expect(raise.pivot.rotation.x).toBeLessThan(-0.2)
    expect(raise.pivot.rotation.y).toBe(0)
    const push = pose(anim, 'hit', HIT_MS, 0.45)
    expect(push.lift).toBeGreaterThan(0.1)
    expect(pose(anim, 'hit', HIT_MS, 0.6).pivot.rotation.x).toBeGreaterThan(0.25)
    expect(pose(anim, 'hit', HIT_MS, 0.999).pivot.rotation.x).toBeCloseTo(0, 2)
    expect(push.propAngle).toBe(0)
    sport.current = 'badminton'
    expect(pose(anim, 'hit', HIT_MS, 0.3).propAngle).toBeLessThan(-0.5)
  })

  it('擊球聲依運動：排球 slap、羽球 racket（本機確認與遠端都是）', () => {
    const { actions, events, played, positions, sport } = setup(badmintonModule)
    sport.current = 'volleyball'
    actions.get('hit')!.onConfirmed!()
    positions.set('local', { x: 0, z: 0, zone: 'arena' })
    events.emit('actionPerformed', { playerId: 'p2', actionId: 'hit', local: false, zone: 'arena', startedAt: 0, x: 0, z: 0 })
    sport.current = 'badminton'
    actions.get('hit')!.onConfirmed!()
    expect(played.map((p) => p.name)).toEqual(['slap', 'slap', 'racket'])
    expect(played[1]!.gain).toBeCloseTo(0.7)
  })

  it('拿（躲避球）：只看 nearBall（Sports 已經算進攻方、手上沒球）', () => {
    const { actions, sport } = setup(badmintonModule)
    const grab = actions.get('grab')!
    sport.current = 'dodgeball'
    sport.team = 1
    expect(grab.shown!()).toBe(false)
    sport.nearBall = true
    expect(grab.shown!()).toBe(true)
    sport.nearRack = true
    sport.nearBall = false
    expect(grab.shown!()).toBe(false)
  })
})
