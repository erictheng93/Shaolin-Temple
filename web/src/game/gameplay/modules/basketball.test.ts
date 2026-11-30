import { describe, expect, it } from 'vitest'
import { t } from '../../../i18n'
import { basketballModule, SHOOT_MS } from './basketball'
import { THROW_MS } from './dodgeball'
import { pose, setup } from './testHarness'
import { ITEM_BASKETBALL } from '../../world/sports/basketball'
import { ITEM_DODGEBALL } from '../../world/sports/dodgeball'

describe('basketball 模組', () => {
  it('註冊投（動畫、四個音效）；uninstall 清除全部註冊', () => {
    const { anim, actions, sfx, uninstall } = setup(basketballModule)
    const shoot = actions.get('shoot')!
    expect(t(shoot.label)).toBe(t('action.shoot'))
    expect(shoot).toMatchObject({ glyph: '投', cooldownMs: 800, animation: 'shoot', durationMs: SHOOT_MS })
    expect(anim.hasClip('shoot')).toBe(true)
    expect([...sfx]).toEqual(['swish', 'rim', 'board', 'dribble'])
    uninstall()
    expect(actions.list()).toEqual([])
    expect(anim.hasClip('shoot')).toBe(false)
    expect(sfx.size).toBe(0)
  })

  it('投：籃球比賽中而且手上有球才出現，帶出手方向', () => {
    const { actions, sport } = setup(basketballModule)
    const shoot = actions.get('shoot')!
    sport.holding = 2
    expect(shoot.shown!()).toBe(false)
    sport.current = 'basketball'
    expect(shoot.shown!()).toBe(true)
    sport.holding = 1
    expect(shoot.shown!()).toBe(false)
    sport.aimDir = -1.5708
    expect(shoot.data!()).toEqual({ dir: -1.57 })
  })

  it('投與躲避球共用：躲避球比賽中手上有球（hold 3）才出現，換成「丟」、冷卻 700 ms、片段用丟球', () => {
    const { actions, sport, anim } = setup(basketballModule)
    const shoot = actions.get('shoot')!
    sport.current = 'dodgeball'
    sport.holding = ITEM_BASKETBALL
    expect(shoot.shown!()).toBe(false)
    sport.holding = ITEM_DODGEBALL
    expect(shoot.shown!()).toBe(true)
    expect(t(shoot.label)).toBe(t('action.throw'))
    expect(shoot).toMatchObject({ glyph: '丟', cooldownMs: 700 })
    // 丟球的片段只用前 THROW_MS，之後回正
    expect(pose(anim, 'shoot', shoot.durationMs, (THROW_MS / shoot.durationMs) * 0.5).pivot.rotation.y).not.toBe(0)
    expect(pose(anim, 'shoot', shoot.durationMs, 0.99).pivot.rotation.y).toBeCloseTo(0, 6)
    sport.current = 'basketball'
    expect(t(shoot.label)).toBe(t('action.shoot'))
    expect(shoot).toMatchObject({ glyph: '投', cooldownMs: 800 })
    expect(pose(anim, 'shoot', shoot.durationMs, 0.2).pivot.rotation.y).toBe(0)
  })
})
