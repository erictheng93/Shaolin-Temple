import { expect, it, vi } from 'vitest'
import { GameCore } from '../GameCore'
import { ZONES } from '../world/zones'

it.each(['flash_step_left', 'flash_step_right'])('轉場開始時取消 %s 的剩餘位移', (clip) => {
  const local = { anim: { clip }, mover: {}, lockedUntil: 0 }
  const core = Object.assign(Object.create(GameCore.prototype), {
    players: { local },
    approach: { cancel: vi.fn() },
    input: { clearKeys: vi.fn() },
    pushUi: vi.fn(),
  })
  vi.useFakeTimers()
  try {
    core.beginZoneTransition(ZONES.hall.portals[0])
    expect(local.anim.clip).toBeNull()
    expect(local.lockedUntil).toBeGreaterThan(performance.now())
  } finally {
    vi.useRealTimers()
  }
})
