import { describe, expect, it } from 'vitest'
import { t } from '../../../i18n'
import { FACE_DIZZY } from '../../render/AvatarFactory'
import { DIZZY_MS, dodgeballModule } from './dodgeball'
import { pose, setup } from './testHarness'

describe('dodgeball 模組', () => {
  it('註冊暈眩片段（走路不取消）與兩個音效；uninstall 清除全部註冊', () => {
    const { anim, sfx, uninstall } = setup(dodgeballModule)
    expect(anim.hasClip('dizzy')).toBe(true)
    const rig = pose(anim, 'dizzy', DIZZY_MS, 0.1)
    expect(rig.face).toBe(FACE_DIZZY)
    expect(rig.pivot.rotation.z).not.toBe(0)
    expect([...sfx]).toEqual(['whoosh', 'thud'])
    uninstall()
    expect(anim.hasClip('dizzy')).toBe(false)
    expect(sfx.size).toBe(0)
  })

  it('躲避球比賽中出手播「咻」；本機在內場裡丟提示要回到外場；遠端依距離衰減；其他運動不響', () => {
    const { events, played, toasts, sport, positions } = setup(dodgeballModule)
    const shoot = (o: { local: boolean; x: number; z: number }) =>
      events.emit('actionPerformed', { playerId: o.local ? 'local' : 'p2', actionId: 'shoot', zone: 'arena', startedAt: 0, ...o })
    shoot({ local: true, x: 0, z: 0 })
    expect(played).toEqual([])
    sport.current = 'dodgeball'
    shoot({ local: true, x: 8, z: 0 })
    expect(played.map((p) => p.name)).toEqual(['whoosh'])
    expect(toasts).toEqual([])
    shoot({ local: true, x: 5.9, z: -3.9 })
    expect(toasts).toEqual([t('dodge.throwFromOutside')])
    played.length = 0
    positions.set('local', { x: 0, z: 0, zone: 'arena' })
    shoot({ local: false, x: 14, z: 0 })
    expect(played[0]).toMatchObject({ name: 'whoosh', gain: 0.35 })
    expect(toasts).toHaveLength(1)
  })
})
