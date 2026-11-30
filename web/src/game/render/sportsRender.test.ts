import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { ResourceTracker } from './ResourceTracker'

// 影子貼圖要 canvas；node 環境給一個什麼都不畫的替身（describe 的本體在收集時就執行，所以放在最上層）
const ctx = {
  createRadialGradient: () => ({ addColorStop() {} }),
  createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {},
  fillRect() {},
  fillStyle: '',
}
;(globalThis as { document?: unknown }).document ??= { createElement: () => ({ getContext: () => ctx, width: 0, height: 0 }) }

const { BallMesh } = await import('./BallMesh')
const { SportsProps } = await import('./sportsProps')

describe('BallMesh 羽毛球', () => {
  const scene = new THREE.Scene()
  const bm = new BallMesh(scene, new ResourceTracker())
  const head = () => {
    const mesh = scene.getObjectByName('ball-badminton') as THREE.InstancedMesh
    const m = new THREE.Matrix4()
    mesh.getMatrixAt(0, m)
    return new THREE.Vector3(0, 0, 1).transformDirection(m)
  }
  const run = (f: (t: number) => { x: number; y: number; z: number }, frames = 20) => {
    for (let i = 0; i < frames; i++) bm.update('badminton', [f(i * 0.016)], 0.016)
    return head()
  }

  it('球頭朝向速度方向，靜止或第一幀朝下', () => {
    expect(run(() => ({ x: 0, y: 1, z: 0 })).y).toBeCloseTo(-1)
    const up = run((t) => ({ x: 2 * t, y: 1 + 3 * t, z: 0 }))
    expect(up.x).toBeCloseTo(2 / Math.hypot(2, 3), 1)
    expect(up.y).toBeCloseTo(3 / Math.hypot(2, 3), 1)
    expect(run((t) => ({ x: 0, y: 3 - 4 * t, z: 0 })).y).toBeLessThan(-0.99)
    expect(run(() => ({ x: 0, y: 1, z: 0 }), 30).y).toBeCloseTo(-1)
  })

  it('排球：圓球、依半徑縮放，換回羽球時只顯示羽毛球', () => {
    bm.update('volleyball', [{ x: 1, y: 2.2, z: 0 }], 0.016)
    const mesh = scene.getObjectByName('ball-volleyball') as THREE.InstancedMesh
    expect(mesh.visible).toBe(true)
    const m = new THREE.Matrix4()
    mesh.getMatrixAt(0, m)
    expect(new THREE.Vector3().setFromMatrixScale(m).x).toBeCloseTo(0.105)
    expect(new THREE.Vector3().setFromMatrixPosition(m).y).toBeCloseTo(2.2)
    bm.update('badminton', [{ x: 0, y: 1, z: 0 }], 0.016)
    expect(mesh.visible).toBe(false)
  })

  it('換成足球時只顯示足球；null 全部隱藏', () => {
    bm.update('football', [{ x: 0, y: 0.11, z: 0 }], 0.016)
    expect(scene.getObjectByName('ball-football')!.visible).toBe(true)
    expect(scene.getObjectByName('ball-badminton')!.visible).toBe(false)
    bm.update(null, [], 0.016)
    expect(scene.children.every((o) => !o.visible)).toBe(true)
  })
})

describe('SportsProps', () => {
  it('不是羽球時不建立也不顯示；racketsLeft 依 +x 架 floor、−x 架 ceil 分配', () => {
    const scene = new THREE.Scene()
    const props = new SportsProps(scene, new ResourceTracker())
    props.update('football', 8)
    expect(scene.children).toHaveLength(0)
    props.update('badminton', 5)
    const group = scene.getObjectByName('sports-props')!
    expect(group.visible).toBe(true)
    const slotOn = (props as unknown as { slotOn: number[] }).slotOn
    expect(slotOn).toEqual([1, 1, 0, 0, 1, 1, 1, 0])
    props.update('badminton', 0)
    expect(slotOn.every((v) => v === 0)).toBe(true)
    props.update(null, 8)
    expect(group.visible).toBe(false)
    props.dispose()
    expect(scene.children).toHaveLength(0)
  })
})
