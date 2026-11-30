import { describe, expect, it } from 'vitest'
import { t } from '../../../i18n'
import { basketballModule, SHOOT_MS } from './basketball'
import { setup } from './testHarness'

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
})
