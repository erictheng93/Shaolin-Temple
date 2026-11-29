import { describe, expect, it } from 'vitest'
import { t } from '../../../i18n'
import { footballModule, KICK_MS } from './football'
import { pose, setup } from './testHarness'

describe('football 模組', () => {
  it('註冊踢（踢球聲、大鼓、動畫）；uninstall 清除全部註冊', () => {
    const { anim, actions, sfx, uninstall } = setup(footballModule)
    const kick = actions.get('kick')!
    expect(t(kick.label)).toBe('踢')
    expect(kick).toMatchObject({ glyph: '踢', cooldownMs: 600, animation: 'kick', durationMs: KICK_MS })
    expect(kick.locksMovement).toBeFalsy()
    expect(anim.hasClip('kick')).toBe(true)
    expect([...sfx].sort()).toEqual(['drum', 'kick'])
    uninstall()
    expect(actions.list()).toEqual([])
    expect(anim.hasClip('kick')).toBe(false)
    expect(sfx.size).toBe(0)
  })

  it('只在足球比賽進行中出現；data 帶四捨五入到兩位的出手方向', () => {
    const { actions, sport } = setup(footballModule)
    const kick = actions.get('kick')!
    expect(kick.shown!()).toBe(false)
    sport.current = 'basketball'
    expect(kick.shown!()).toBe(false)
    sport.current = 'football'
    expect(kick.shown!()).toBe(true)
    sport.aimDir = -1.23456
    expect(kick.data!()).toEqual({ dir: -1.23 })
  })

  it('本機在確認時播踢球聲；遠端玩家在同場景依距離衰減', () => {
    const { actions, events, played, positions } = setup(footballModule)
    actions.get('kick')!.onConfirmed!()
    expect(played.map((p) => p.name)).toEqual(['kick'])
    positions.set('local', { x: 0, z: 0, zone: 'arena' })
    const ev = { playerId: 'p2', actionId: 'kick', local: false, zone: 'arena', startedAt: 0, x: 14, z: 0 }
    events.emit('actionPerformed', ev)
    expect(played[1]).toMatchObject({ name: 'kick', gain: 0.35 })
    events.emit('actionPerformed', { ...ev, zone: 'courtyard' })
    events.emit('actionPerformed', { ...ev, local: true })
    events.emit('actionPerformed', { ...ev, actionId: 'jump' })
    expect(played).toHaveLength(2)
  })

  it('踢球動畫：先後仰、再前傾、最後輕跳回正', () => {
    const { anim } = setup(footballModule)
    expect(pose(anim, 'kick', KICK_MS, 0.25).pivot.rotation.x).toBeLessThan(-0.15)
    expect(pose(anim, 'kick', KICK_MS, 0.55).pivot.rotation.x).toBeGreaterThan(0.25)
    expect(pose(anim, 'kick', KICK_MS, 0.78).lift).toBeGreaterThan(0.05)
    expect(pose(anim, 'kick', KICK_MS, 0.999).pivot.rotation.x).toBeCloseTo(0, 2)
  })
})
