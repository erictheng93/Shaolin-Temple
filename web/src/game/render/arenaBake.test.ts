import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { ARENA_BAKED_FINGERPRINT } from './arenaBake.generated'
import { ARENA_GROUND_BOUNDS, buildPlainArena } from './ArenaScene'
import { BAKE_SETTINGS, lightmapUrl } from './courtyardBake'
import { BAKED_FINGERPRINT } from './courtyardBake.generated'
import { ResourceTracker } from './ResourceTracker'

describe('演武場烘焙', () => {
  const tracker = new ResourceTracker()
  const arena = buildPlainArena(tracker)
  const { bake } = arena

  it('目前的幾何與 uv1 和已烘焙的貼圖一致（不一致請執行 npm run bake:lightmaps -- arena）', () => {
    expect(bake.fingerprint()).toBe(ARENA_BAKED_FINGERPRINT)
  })

  it('重建得到相同的指紋，且與庭院的指紋不同', () => {
    const t = new ResourceTracker()
    expect(buildPlainArena(t).bake.fingerprint()).toBe(bake.fingerprint())
    t.dispose()
    expect(ARENA_BAKED_FINGERPRINT).not.toBe(BAKED_FINGERPRINT)
  })

  it('接收者都有 uv1；圖集的 uv1 在 (0, 1) 內', () => {
    expect(bake.receivers.length).toBe(5) // 鋪石、草地、石、紅牆、瓦
    for (const { mesh, kind } of bake.receivers) {
      const uv1 = mesh.geometry.attributes.uv1!
      expect(uv1.count).toBe(mesh.geometry.attributes.position!.count)
      if (kind === 'atlas') {
        for (let i = 0; i < uv1.count; i++) {
          for (const v of [uv1.getX(i), uv1.getY(i)]) {
            expect(v).toBeGreaterThan(0)
            expect(v).toBeLessThan(1)
          }
        }
      }
    }
    expect(bake.groundBounds).toBe(ARENA_GROUND_BOUNDS)
    expect(bake.groundMaterials.size).toBe(2) // 鋪石與草地
  })

  it('牆內鋪石與牆外的樹都落在地面貼圖的範圍內（影子不會被邊緣拉長）', () => {
    const b = ARENA_GROUND_BOUNDS
    for (const [x, z] of [[-21, 15], [21, -13.5], [-25, -6], [-9, 19]]) {
      expect(x).toBeGreaterThan(b.minX)
      expect(x).toBeLessThan(b.maxX)
      expect(z).toBeGreaterThan(b.minZ)
      expect(z).toBeLessThan(b.maxZ)
    }
  })

  it('遠景與場地佈置不接收烘焙、不與接收烘焙的材質共用', () => {
    const receivers = new Set(bake.receivers.map((r) => r.mesh))
    const baked = new Set<THREE.Material>([...bake.atlasMaterials, ...bake.groundMaterials])
    const named = arena.root.children.filter((o) => o.name.startsWith('arena-')) as THREE.Mesh[]
    // 牆邊的樹只擋光（影子烘在地面與牆上），與外圈樹林同一個幾何與材質
    const near = named.find((o) => o.name === 'arena-near-trees')!
    expect(bake.occluders).toEqual([near])
    expect(baked.has(near.material as THREE.Material)).toBe(false)
    const far = named.filter((o) => o !== near)
    expect(far.length).toBe(2)
    expect((far.find((o) => o.name === 'arena-trees')!.material)).toBe(near.material)
    for (const o of far as THREE.Mesh[]) {
      expect(receivers.has(o)).toBe(false)
      expect(baked.has(o.material as THREE.Material)).toBe(false)
      expect(o.castShadow || o.receiveShadow).toBe(false)
    }
  })

  it('烘焙貼圖網址依場景分檔、帶各自的指紋版本參數', () => {
    expect(lightmapUrl('atlas', 512, 'arena').endsWith(`lightmaps/arena_atlas_512.ktx2?v=${ARENA_BAKED_FINGERPRINT}`)).toBe(true)
    expect(lightmapUrl('ground', 1024, 'arena').endsWith(`lightmaps/arena_ground_1k.ktx2?v=${ARENA_BAKED_FINGERPRINT}`)).toBe(true)
    expect(lightmapUrl('atlas', 512).endsWith(`lightmaps/courtyard_atlas_512.ktx2?v=${BAKED_FINGERPRINT}`)).toBe(true)
  })

  it('庭院的地面範圍沒有被動到（庭院指紋依賴它）', () => {
    expect(BAKE_SETTINGS.groundBounds).toEqual({ minX: -30, maxX: 30, minZ: -30, maxZ: 30 })
  })

  it('靜態的演武場（不含佈置）draw call 在 10 個以內', () => {
    let meshes = 0
    arena.root.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes++
    })
    expect(meshes).toBeLessThanOrEqual(10)
  })
})
