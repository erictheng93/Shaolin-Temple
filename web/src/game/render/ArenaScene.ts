import * as THREE from 'three'
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js'
import type { QualityPreset } from '../core/settings'
import { ARENA_LAYOUTS, normalizeArenaLayout } from '../world/arena'
import { buildArenaLayout } from './arenaLayouts'
import { mergeStatic } from './mergeStatic'
import type { ResourceTracker } from './ResourceTracker'
import { canopyGeometry, SURFACE_SPECS, texBox, type SurfaceSpec } from './TempleScene'

/**
 * 演武場（山門外的廟埕）：一片鋪石地面、北側的寺院外牆與山門、其餘三側的矮石牆、牆外的樹。
 * 不烘焙、地面不畫固定的線；材質與庭院用同一份貼圖但各自另建（庭院材質帶烘焙的 aoMap 與修補過的日照項）。
 * 屬於某個場地佈置的東西由 setLayout() 管理，不在這裡。
 */
export interface ArenaScene {
  root: THREE.Group
  walkSurface: THREE.Object3D
  setLayout(n: number): void
  dispose(): void
}

type V3 = [number, number, number]

/** 牆離可走範圍約 3 公尺（比照庭院），鏡頭在牆外時不擋角色。 */
const WALL = { x: 21, back: -13.5, front: 15, gate: 2.6 }
const TREE_SPOTS: ReadonlyArray<{ x: number; z: number; scale: number }> = [
  { x: -25, z: -6, scale: 1.1 },
  { x: -25, z: 7, scale: 1 },
  { x: 25, z: -4, scale: 1 },
  { x: 25, z: 8, scale: 1.15 },
  { x: -9, z: 19, scale: 1 },
  { x: 8, z: 20, scale: 1.1 },
]
const LEAF = '#5f8a45'

export function buildArenaScene(
  renderer: THREE.WebGLRenderer,
  tracker: ResourceTracker,
  preset: QualityPreset,
  onChange: () => void = () => {},
): ArenaScene {
  const root = new THREE.Group()
  root.name = 'arena'
  const geo = <T extends THREE.BufferGeometry>(g: T) => tracker.track(g)

  const loader = tracker.track(new KTX2Loader().setTranscoderPath(`${import.meta.env.BASE_URL}basis/`).detectSupport(renderer))
  let pending = 0
  let disposed = false
  const settle = () => {
    if (--pending === 0) loader.dispose()
  }
  const res = preset.textureSize === 1024 ? '1k' : '512'
  const anisotropy = preset.textureSize === 1024 ? 8 : 2
  const loaded = new Map<string, Array<(t: THREE.Texture) => void>>()
  /** 與庭院同一份貼圖檔；材質是這裡另建的。貼圖到之前先用 fallback 底色，載入失敗就維持底色。 */
  const surface = (spec: Extract<SurfaceSpec, { tex: unknown }>) => {
    const def = spec.tex
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: def.fallback, roughness: 0.9, ...spec.params }))
    const load = (kind: string, apply: (t: THREE.Texture) => void) => {
      const url = `${import.meta.env.BASE_URL}textures/${def.id}_${kind}_${res}.ktx2`
      let waiting = loaded.get(url)
      if (!waiting) {
        const list: Array<(t: THREE.Texture) => void> = []
        loaded.set(url, (waiting = list))
        pending++
        loader.load(
          url,
          (tex) => {
            settle()
            tracker.track(tex)
            tex.wrapS = tex.wrapT = THREE.RepeatWrapping
            tex.anisotropy = anisotropy
            if (!disposed) list.forEach((f) => f(tex))
            onChange()
          },
          undefined,
          (err) => {
            settle()
            console.warn('貼圖載入失敗', url, err)
          },
        )
      }
      waiting.push((t) => {
        apply(t)
        material.needsUpdate = true
      })
    }
    load('diff', (t) => {
      material.map = t
      if (spec.tint) material.color.set(spec.tint)
      else material.color.set('#ffffff')
    })
    load('nor', (t) => (material.normalMap = t))
    if (preset.detailMaps >= 2) {
      load('rough', (t) => {
        material.roughnessMap = t
        material.roughness = 1
      })
    }
    return { material, tile: def.tile }
  }
  const tex = (key: 'paving' | 'stone' | 'plaster' | 'roof' | 'bark' | 'canopy', tint?: string) => {
    const spec = SURFACE_SPECS[key] as Extract<SurfaceSpec, { tex: unknown }>
    return surface(tint ? { ...spec, tint } : spec)
  }
  const m = {
    paving: tex('paving'),
    stone: tex('stone'),
    plaster: tex('plaster'),
    roof: tex('roof'),
    bark: tex('bark'),
    canopy: tex('canopy', LEAF),
  }
  type Surf = (typeof m)[keyof typeof m]

  const place = (mesh: THREE.Mesh, pos: V3) => {
    mesh.position.set(...pos)
    root.add(mesh)
    return mesh
  }
  const box = (s: Surf, pos: V3, size: V3) => place(new THREE.Mesh(geo(texBox(...size, s.tile)), s.material), pos)
  const pyramid = geo(new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1).rotateY(Math.PI / 4).translate(0, 0.5, 0))
  const cylinder = geo(new THREE.CylinderGeometry(0.5, 0.5, 1, 12))
  const canopy = geo(canopyGeometry())
  const shape = (g: THREE.BufferGeometry, s: Surf, pos: V3, scale: V3) => {
    const mesh = place(new THREE.Mesh(g, s.material), pos)
    mesh.scale.set(...scale)
  }

  // 地面：可走範圍外擴到牆腳之外，UV 以公尺為單位
  const groundGeo = geo(new THREE.PlaneGeometry(140, 140))
  groundGeo.rotateX(-Math.PI / 2)
  const uv = groundGeo.attributes.uv!
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * 140) / m.paving.tile, (uv.getY(i) * 140) / m.paving.tile)
  const ground = new THREE.Mesh(groundGeo, m.paving.material)
  ground.name = 'ground'
  root.add(ground)

  // 北側：寺院外牆與山門（造型照庭院的圍牆：石基、紅牆、瓦頂），門洞寬 2 * gate
  const wall = (cx: number, cz: number, lenX: number, lenZ: number) => {
    box(m.stone, [cx, 0.15, cz], [lenX + 0.12, 0.3, lenZ + 0.12])
    box(m.plaster, [cx, 0.9, cz], [lenX, 1.2, lenZ])
    box(m.roof, [cx, 1.6, cz], [lenX + 0.4, 0.2, lenZ + 0.4])
  }
  const gateLen = WALL.x - WALL.gate
  for (const side of [-1, 1]) {
    wall(side * (WALL.gate + gateLen / 2), WALL.back, gateLen, 0.5)
    box(m.stone, [side * WALL.gate, 1.2, WALL.back], [0.8, 2.4, 0.8])
    shape(pyramid, m.roof, [side * WALL.gate, 2.4, WALL.back], [1.3, 0.5, 1.3])
  }
  // 其餘三側：矮石牆
  const lowWall = (cx: number, cz: number, lenX: number, lenZ: number) => box(m.stone, [cx, 0.45, cz], [lenX, 0.9, lenZ])
  const depth = WALL.front - WALL.back
  lowWall(-WALL.x, (WALL.front + WALL.back) / 2, 0.5, depth)
  lowWall(WALL.x, (WALL.front + WALL.back) / 2, 0.5, depth)
  lowWall(0, WALL.front, WALL.x * 2, 0.5)

  // 牆外的樹
  for (const t of TREE_SPOTS) {
    shape(cylinder, m.bark, [t.x, 1.1 * t.scale, t.z], [0.35 * t.scale, 2.2 * t.scale, 0.35 * t.scale])
    shape(canopy, m.canopy, [t.x, 3 * t.scale, t.z], [1.9 * t.scale, 1.6 * t.scale, 1.9 * t.scale])
  }

  root.traverse((o) => {
    o.matrixAutoUpdate = false
    o.updateMatrix()
  })
  mergeStatic(root, tracker, (o) => o === ground)

  /** 各佈置的群組（empty 為 null），屬於佈置的東西都在群組裡，地面上沒有任何固定的線。 */
  const layouts = new Map<number, THREE.Group | null>()

  return {
    root,
    walkSurface: ground,
    setLayout(n) {
      const id = normalizeArenaLayout(n)
      // 第一次用到才建構；之後只切換可見性
      if (!layouts.has(id)) {
        const g = buildArenaLayout(ARENA_LAYOUTS[id]!.key, tracker)
        if (g) root.add(g)
        layouts.set(id, g)
      }
      for (const [k, g] of layouts) if (g) g.visible = k === id
      onChange()
    },
    dispose() {
      disposed = true
    },
  }
}

