import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { Lightning, SOOT_FADE_MS, SOOT_MS, buildBoltGeometry, sootLevel } from './Lightning'
import { ResourceTracker } from './ResourceTracker'

describe('閃電的幾何', () => {
  it('48～64 段的鋸齒主幹加 1～2 條分叉；同一個種子畫出同一道閃電；最低點落在頭頂', () => {
    for (let seed = 1; seed < 60; seed++) {
      const { geometry, segments, branches } = buildBoltGeometry(3, -2, seed)
      expect(segments).toBeGreaterThanOrEqual(48)
      expect(segments).toBeLessThanOrEqual(64)
      expect(branches).toBeGreaterThanOrEqual(1)
      expect(branches).toBeLessThanOrEqual(2)
      const pos = geometry.getAttribute('position')
      // 每段一條面向鏡頭的帶子：6 個頂點；分叉另外加
      expect(pos.count).toBeGreaterThan(segments * 6)
      for (const name of ['aDir', 'aSide', 'aLine']) expect(geometry.getAttribute(name).count).toBe(pos.count)
      let top = -Infinity
      let bottom = Infinity
      let spread = 0
      for (let i = 0; i < pos.count; i++) {
        top = Math.max(top, pos.getY(i))
        bottom = Math.min(bottom, pos.getY(i))
        spread = Math.max(spread, Math.hypot(pos.getX(i) - 3, pos.getZ(i) + 2))
      }
      expect(top).toBeGreaterThan(35)
      expect(bottom).toBeCloseTo(1.15) // 頭頂，不是名牌
      expect(spread).toBeGreaterThan(2) // 水平明顯偏移，不是一條直線
      const again = buildBoltGeometry(3, -2, seed).geometry.getAttribute('position')
      expect(Array.from(again.array)).toEqual(Array.from(pos.array))
    }
  })
})

describe('焦黑', () => {
  it('10 秒內是 1，最後 2 秒線性恢復到 0', () => {
    const until = 1000 + SOOT_MS
    expect(sootLevel(until, 1000)).toBe(1)
    expect(sootLevel(until, until - SOOT_FADE_MS)).toBe(1)
    expect(sootLevel(until, until - SOOT_FADE_MS / 2)).toBeCloseTo(0.5)
    expect(sootLevel(until, until)).toBe(0)
    expect(sootLevel(until, until + 500)).toBe(0)
  })
})

describe('Lightning', () => {
  const setup = () => {
    const parent = new THREE.Group()
    const tracker = new ResourceTracker()
    return { parent, lightning: new Lightning(parent, tracker) }
  }
  const names = (g: THREE.Object3D) => g.children.map((c) => c.name).sort()

  it('沒有雷時場景裡什麼都沒有；劈下後閃電約 250 ms 消失、1.2 秒起頭頂冒煙、煙散完全部移除', () => {
    const { parent, lightning } = setup()
    const where = () => ({ x: 1, z: 2 })
    expect(parent.children).toEqual([])
    lightning.strike('p1', 1, 2, 1000, 'courtyard')
    expect(names(parent)).toEqual(['lightning-bolt'])
    expect(lightning.update(1050, 'courtyard', where)).toBe(true)
    expect(parent.children[0]!.visible).toBe(true)
    lightning.update(1100, 'courtyard', where)
    expect(parent.children[0]!.visible).toBe(false) // 兩下之間暗一下
    const bolt = parent.children[0] as THREE.Mesh
    let disposed = false
    bolt.geometry.addEventListener('dispose', () => (disposed = true))
    lightning.update(1300, 'courtyard', where)
    expect(parent.children).toEqual([])
    expect(disposed).toBe(true)
    lightning.update(2500, 'courtyard', where)
    expect(names(parent)).toEqual(['lightning-smoke'])
    expect((parent.children[0] as THREE.InstancedMesh).count).toBe(9)
    expect(lightning.update(5100, 'courtyard', where)).toBe(false)
    expect(parent.children).toEqual([])
    expect(lightning.activeCount).toBe(0)
  })

  it('被劈的人看不見了（離開、換場景）：煙就停', () => {
    const { parent, lightning } = setup()
    lightning.strike('p1', 0, 0, 0, 'courtyard')
    lightning.update(400, 'courtyard', () => ({ x: 0, z: 0 }))
    expect(lightning.update(2000, 'courtyard', () => null)).toBe(false)
    expect(parent.children).toEqual([])
  })

  it('本機換了場景：閃電與黑煙直接結束（自己被劈後走進殿裡，煙不跟進去）', () => {
    const { parent, lightning } = setup()
    const where = () => ({ x: 0, z: 0 })
    lightning.strike('local', 0, 0, 0, 'courtyard')
    lightning.update(1500, 'courtyard', where)
    expect(names(parent)).toEqual(['lightning-smoke'])
    expect(lightning.update(1600, 'hall', where)).toBe(false)
    expect(parent.children).toEqual([])
    lightning.strike('local', 0, 0, 2000, 'courtyard')
    const bolt = parent.children[0] as THREE.Mesh
    let disposed = false
    bolt.geometry.addEventListener('dispose', () => (disposed = true))
    expect(lightning.update(2050, 'hall', where)).toBe(false)
    expect(disposed).toBe(true)
    expect(parent.children).toEqual([])
  })

  it('dispose 移除還在的閃電並釋放幾何', () => {
    const { parent, lightning } = setup()
    lightning.strike('p1', 0, 0, 0, 'courtyard')
    const bolt = parent.children[0] as THREE.Mesh
    let disposed = false
    bolt.geometry.addEventListener('dispose', () => (disposed = true))
    lightning.dispose()
    expect(parent.children).toEqual([])
    expect(disposed).toBe(true)
  })
})
