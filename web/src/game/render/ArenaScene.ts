import * as THREE from 'three'
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { QualityPreset } from '../core/settings'
import { ARENA_LAYOUTS, normalizeArenaLayout } from '../world/arena'
import { buildArenaLayout } from './arenaLayouts'
import { ARENA_BAKED_FINGERPRINT } from './arenaBake.generated'
import { collectBakeSetup, lightmapUrl, patchBakedSun, prepareLightmapUvs, type CourtyardBakeSetup } from './courtyardBake'
import type { PlanarBounds } from './lightmapUv'
import { mergeStatic } from './mergeStatic'
import type { ResourceTracker } from './ResourceTracker'
import { SEASON_LOOKS, seasonTint } from './seasonLook'
import { hipRoof, SURFACE_SPECS, texBox, type Surface, type SurfaceSpec } from './TempleScene'

/**
 * 演武場（山門外的廟埕）：牆內鋪石、牆外草地、北側的寺院外牆與山門、其餘三側的矮石牆、牆外的樹，
 * 再往外是遠景（遠山、牆外的樹林、山門後面主殿的剪影）。地面不畫固定的線。
 * 靜態光照烘焙比照庭院（`courtyardBake.ts`）：牆、樹與地面的影子與 AO 來自 `lightmaps/arena_*.ktx2`；
 * 材質與庭院用同一份貼圖但各自另建（庭院材質帶烘焙的 aoMap 與修補過的日照項）。
 * 遠景不烘焙、不投影、不接收陰影，用自己的材質。
 * 屬於某個場地佈置的東西由 setLayout() 管理，不在這裡（動態物件不進烘焙）。
 */
export interface ArenaScene {
  root: THREE.Group
  walkSurface: THREE.Object3D
  setLayout(n: number): void
  /** 季節（0 春～3 冬）：換草地與樹的顏色。可以每幀呼叫。 */
  setSeason(season: number): void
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

/**
 * 地面貼圖的投影範圍：涵蓋牆與牆外的樹。影子朝 -x、-z 落下（太陽在 +x、+z），
 * 最長的是 x = -25 的樹（約 15 公尺）；範圍外取邊緣值，所以邊緣要留在影子之外。
 */
export const ARENA_GROUND_BOUNDS: PlanarBounds = { minX: -42, maxX: 28, minZ: -24, maxZ: 26 }

/** 烘焙的材質表（牆內的鋪石與牆外的草地都是地面類）。 */
export type ArenaSurfaces = Record<'paving' | 'grass' | 'stone' | 'plaster' | 'roof', Surface>

export interface Arena {
  root: THREE.Group
  /** 牆內的鋪石地面（可點擊行走）。 */
  ground: THREE.Mesh
  bake: CourtyardBakeSetup
  /** 隨季節換色的材質（草地、樹）。 */
  seasonal: { grass: THREE.MeshStandardMaterial; forest: THREE.MeshStandardMaterial }
}

/** 遠景裡山門後面的主殿：與庭院的主殿同一個位置（演武場的 z = 庭院的 z − 35，山門牆是同一道牆）。 */
const HALL_Z = -48

/**
 * 以材質表建構演武場（不載入貼圖、不使用 DOM，烘焙匯出腳本在 Node 也呼叫這個函式）。
 * 靜態物件依材質合併並寫入烘焙貼圖用的 uv1；遠景在烘焙整理之後才加入。
 */
export function buildArena(m: ArenaSurfaces, tracker: ResourceTracker): Arena {
  const root = new THREE.Group()
  root.name = 'arena'
  const geo = <T extends THREE.BufferGeometry>(g: T) => tracker.track(g)

  const place = (mesh: THREE.Mesh, pos: V3) => {
    mesh.position.set(...pos)
    root.add(mesh)
    return mesh
  }
  const box = (s: Surface, pos: V3, size: V3) => place(new THREE.Mesh(geo(texBox(...size, s.tile)), s.material), pos)
  const pyramid = geo(new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1).rotateY(Math.PI / 4).translate(0, 0.5, 0))

  /** 水平的地面矩形（頂點即世界座標），UV 以公尺為單位。 */
  const groundRect = (s: Surface, x0: number, x1: number, z0: number, z1: number) => {
    const g = geo(new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, 0, (z0 + z1) / 2))
    const p = g.attributes.position!
    const uv = g.attributes.uv!
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / s.tile, p.getZ(i) / s.tile)
    const mesh = new THREE.Mesh(g, s.material)
    root.add(mesh)
    return mesh
  }

  // 牆內鋪石（延伸到牆的中心線下）；牆外是草地，一直到遠景（四塊，剛好留出鋪石的洞）
  const px = WALL.x + 0.25
  const pz0 = WALL.back - 0.25
  const pz1 = WALL.front + 0.25
  const ground = groundRect(m.paving, -px, px, pz0, pz1)
  ground.name = 'ground'
  const E = 160
  groundRect(m.grass, -E, -px, -E, E)
  groundRect(m.grass, px, E, -E, E)
  groundRect(m.grass, -px, px, -E, pz0)
  groundRect(m.grass, -px, px, pz1, E)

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
    place(new THREE.Mesh(pyramid, m.roof.material), [side * WALL.gate, 2.4, WALL.back]).scale.set(1.3, 0.5, 1.3)
  }
  // 其餘三側：矮石牆
  const lowWall = (cx: number, cz: number, lenX: number, lenZ: number) => box(m.stone, [cx, 0.45, cz], [lenX, 0.9, lenZ])
  const depth = WALL.front - WALL.back
  lowWall(-WALL.x, (WALL.front + WALL.back) / 2, 0.5, depth)
  lowWall(WALL.x, (WALL.front + WALL.back) / 2, 0.5, depth)
  lowWall(0, WALL.front, WALL.x * 2, 0.5)

  // 牆邊的樹：與外圈樹林同款（同一個幾何與材質），只擋光（影子烘在地面與牆上），本身不接收烘焙
  const tree = forestTree(tracker)
  const nearTrees = treeInstances(tree, TREE_SPOTS.map((t, i) => ({ x: t.x, z: t.z, s: t.scale * 1.25, shade: i % 2 ? 0.95 : 1.08 })), 'arena-near-trees')
  root.add(nearTrees)

  const groundMaterials = new Set<THREE.Material>([m.paving.material, m.grass.material])
  root.traverse((o) => {
    o.matrixAutoUpdate = false
    o.updateMatrix()
  })
  const atlas = prepareLightmapUvs(root, groundMaterials, tracker, ARENA_GROUND_BOUNDS)
  mergeStatic(root, tracker, (o) => o === ground)
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) o.receiveShadow = true
  })
  // 地面只接收；牆與牆邊的樹在烘焙貼圖套上之前投射即時陰影
  const groundMeshes = root.children.filter((o) => o instanceof THREE.Mesh && groundMaterials.has(o.material as THREE.Material))
  const bake = collectBakeSetup(root, groundMaterials, atlas, [nearTrees], groundMeshes, ARENA_GROUND_BOUNDS)

  addBackdrop(root, tracker, tree)
  return { root, ground, bake, seasonal: { grass: m.grass.material, forest: tree.material } }
}

/** 以素色材質建構演武場（不載入貼圖），供烘焙匯出腳本與測試使用。 */
export function buildPlainArena(tracker: ResourceTracker): Arena {
  const plain = (key: keyof ArenaSurfaces): Surface => {
    const spec = SURFACE_SPECS[key] as Extract<SurfaceSpec, { tex: unknown }>
    return { material: tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: spec.tex.fallback, ...spec.params })), tile: spec.tex.tile }
  }
  return buildArena(
    { paving: plain('paving'), grass: plain('grass'), stone: plain('stone'), plaster: plain('plaster'), roof: plain('roof') },
    tracker,
  )
}

interface ForestTree {
  geometry: THREE.BufferGeometry
  material: THREE.MeshStandardMaterial
}

/** 樹幹與樹冠合成一個頂點色的幾何（低面數、平面著色）；牆邊的樹與外圈樹林共用，材質不與烘焙接收者共用。 */
function forestTree(tracker: ResourceTracker): ForestTree {
  const paint = (g: THREE.BufferGeometry, color: string) => {
    const x = g.index ? g.toNonIndexed() : g
    if (x !== g) g.dispose()
    const c = new THREE.Color(color)
    const rgb = new Float32Array(x.attributes.position!.count * 3)
    for (let i = 0; i < rgb.length; i += 3) c.toArray(rgb, i)
    x.setAttribute('color', new THREE.BufferAttribute(rgb, 3))
    return x
  }
  const parts = [
    paint(new THREE.CylinderGeometry(0.2, 0.3, 2.4, 6).translate(0, 1.2, 0), '#5a4434'),
    paint(new THREE.IcosahedronGeometry(1.7, 1).scale(1, 1.1, 1).translate(0, 3.6, 0), '#4f7a3a'),
  ]
  const geometry = tracker.track(mergeGeometries(parts, false)!)
  for (const g of parts) g.dispose()
  return { geometry, material: tracker.trackMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true })) }
}

function treeInstances(tree: ForestTree, spots: ReadonlyArray<{ x: number; z: number; s: number; shade: number }>, name: string): THREE.InstancedMesh {
  const trees = new THREE.InstancedMesh(tree.geometry, tree.material, spots.length)
  const tmp = new THREE.Object3D()
  spots.forEach((t, i) => {
    tmp.position.set(t.x, 0, t.z)
    tmp.scale.setScalar(t.s)
    tmp.rotation.set(0, i, 0)
    tmp.updateMatrix()
    trees.setMatrixAt(i, tmp.matrix)
    trees.setColorAt(i, new THREE.Color(t.shade, t.shade, t.shade))
  })
  trees.computeBoundingSphere()
  trees.matrixAutoUpdate = false
  trees.name = name
  return trees
}

/**
 * 遠景：遠山、山門後面的庭院與主殿剪影合成一個頂點色的 Mesh，牆外的樹林是一個 InstancedMesh。
 * 不烘焙、不投影、不接收陰影，自己的材質（不進指紋）。位置都在可走範圍與牆之外。共 2 個 draw call。
 */
function addBackdrop(root: THREE.Group, tracker: ResourceTracker, tree: ForestTree): void {
  const tmp = new THREE.Object3D()
  /** 頂點色的非索引幾何，已套上位置、縮放與繞 y 的旋轉。 */
  const colored = (parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, color: string, pos: V3, scale: V3 = [1, 1, 1], rotY = 0) => {
    const x = g.index ? g.toNonIndexed() : g.clone()
    x.deleteAttribute('uv')
    tmp.position.set(...pos)
    tmp.scale.set(...scale)
    tmp.rotation.set(0, rotY, 0)
    tmp.updateMatrix()
    x.applyMatrix4(tmp.matrix)
    const c = new THREE.Color(color)
    const n = x.attributes.position!.count
    const rgb = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) rgb.set([c.r, c.g, c.b], i * 3)
    x.setAttribute('color', new THREE.BufferAttribute(rgb, 3))
    parts.push(x)
  }
  const merge = (parts: THREE.BufferGeometry[]) => {
    const g = tracker.track(mergeGeometries(parts, false))
    for (const p of parts) p.dispose()
    return g
  }

  const parts: THREE.BufferGeometry[] = []
  const unit = new THREE.BoxGeometry(1, 1, 1)
  const flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
  const cone = new THREE.ConeGeometry(1, 1, 7, 1)
  const slab = (color: string, x: number, y: number, z: number, w: number, h: number, d: number) => colored(parts, unit, color, [x, y, z], [w, h, d])
  const STONE = '#77736c'
  // 素色沒有貼圖與烘焙的 AO 壓暗，直接用實景算繪後的色調
  const PLASTER = '#7d2f22'
  const LACQUER = '#6e1f15'
  const TILE = '#4a4d55'

  // 遠山（融入霧中）：庭院的五座往南移到演武場的北邊，另外補上東、西、南側
  ;[
    { x: -55, z: -100, r: 30, h: 28 },
    { x: -10, z: -112, r: 40, h: 38 },
    { x: 40, z: -102, r: 32, h: 30 },
    { x: 85, z: -60, r: 26, h: 22 },
    { x: -90, z: -55, r: 28, h: 24 },
    { x: 100, z: 20, r: 30, h: 26 },
    { x: -100, z: 25, r: 30, h: 24 },
    { x: 20, z: 105, r: 36, h: 30 },
  ].forEach((mt, i) => colored(parts, cone, i % 2 ? '#4f5f78' : '#63708a', [mt.x, mt.h / 2, mt.z], [mt.r, mt.h, mt.r], i))

  // 山門後面的庭院：鋪石、山門前的步道、三面圍牆（庭院座標 z − 35）
  colored(parts, flat, '#6f6b62', [0, 0.03, -38.5], [30, 1, 31])
  colored(parts, flat, '#565a5c', [0, 0.04, -18.4], [3.2, 1, 10.2])
  const court = (cx: number, cz: number, lenX: number, lenZ: number) => {
    slab(STONE, cx, 0.15, cz, lenX + 0.12, 0.3, lenZ + 0.12)
    slab(PLASTER, cx, 0.9, cz, lenX, 1.2, lenZ)
    slab(TILE, cx, 1.6, cz, lenX + 0.4, 0.2, lenZ + 0.4)
  }
  for (const side of [-1, 1]) court(side * 22.5, -35.25, 0.5, 43.5)
  court(0, -57, 45, 0.5)

  // 主殿（庭院的台基 15×10、柱高 3.2；只取輪廓：台基、殿身、樑、重簷屋頂、脊）
  const hall = (color: string, y: number, w: number, h: number, d: number) => slab(color, 0, y, HALL_Z, w, h, d)
  hall(STONE, 0.4, 15, 0.8, 10)
  hall(PLASTER, 2.3, 11.4, 3, 9.3)
  // 正面（朝演武場的 +z）：一排柱子與殿門的暗洞，讓殿身不是一塊平板
  for (const x of [-6.2, -3.7, -1.4, 1.4, 3.7, 6.2]) slab(LACQUER, x, 2.4, HALL_Z + 4.6, 0.34, 3.2, 0.34)
  slab('#1c1512', 0, 2.1, HALL_Z + 4.66, 2.6, 2.6, 0.1)
  hall('#3a271c', 4.2, 14, 0.4, 9.6)
  colored(parts, hipRoof(17.5, 12.4, 2, 7.7, 3.8, 0.9, 1), TILE, [0, 4.4, HALL_Z])
  hall(PLASTER, 6.6, 7.5, 0.9, 3.6)
  colored(parts, hipRoof(9.8, 6, 1.7, 5.2, 0, 0.6, 1), TILE, [0, 7.05, HALL_Z])
  hall(TILE, 8.8, 5.4, 0.22, 0.3)

  const far = new THREE.Mesh(
    merge(parts),
    tracker.trackMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true, side: THREE.DoubleSide })),
  )
  for (const g of [unit, flat, cone]) g.dispose()
  far.name = 'arena-backdrop'
  far.matrixAutoUpdate = false
  root.add(far)

  // 牆外的樹林：以實例色彩略作深淺變化。不進牆內與山門後的庭院。
  const spots: Array<{ x: number; z: number; s: number; shade: number }> = []
  let seed = 7
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296
  for (let guard = 0; spots.length < 56 && guard < 2000; guard++) {
    const a = rnd() * Math.PI * 2
    const r = 27 + rnd() * 55
    const x = Math.cos(a) * r
    const z = Math.sin(a) * r
    if (Math.abs(x) < 27 && z > -62 && z < 24) continue // 牆內外圈、山門後的庭院
    spots.push({ x, z, s: 1.1 + rnd() * 1.1, shade: 0.8 + rnd() * 0.35 })
  }
  const trees = treeInstances(tree, spots, 'arena-trees')
  root.add(trees)
}

export function buildArenaScene(
  renderer: THREE.WebGLRenderer,
  tracker: ResourceTracker,
  preset: QualityPreset,
  onChange: () => void = () => {},
): ArenaScene {
  const loader = tracker.track(new KTX2Loader().setTranscoderPath(`${import.meta.env.BASE_URL}basis/`).detectSupport(renderer))
  let pending = 0
  let disposed = false
  const settle = () => {
    if (--pending === 0) loader.dispose()
  }
  const res = preset.textureSize === 1024 ? '1k' : '512'
  const anisotropy = preset.textureSize === 1024 ? 8 : 2
  const loaded = new Map<string, Array<(t: THREE.Texture) => void>>()
  /** 同一張貼圖只載入與上傳一次，多個材質共用。 */
  const loadShared = (url: string, setup: (t: THREE.Texture) => void) => {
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
          setup(tex)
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
    return waiting
  }
  /** 與庭院同一份貼圖檔；材質是這裡另建的。貼圖到之前先用 fallback 底色，載入失敗就維持底色。 */
  const surface = (spec: Extract<SurfaceSpec, { tex: unknown }>): Surface => {
    const def = spec.tex
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: def.fallback, roughness: 0.9, ...spec.params }))
    const load = (kind: string, apply: (t: THREE.Texture) => void) => {
      loadShared(`${import.meta.env.BASE_URL}textures/${def.id}_${kind}_${res}.ktx2`, (tex) => {
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping
        tex.anisotropy = anisotropy
      }).push((t) => {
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
  const tex = (key: keyof ArenaSurfaces, tint?: string) => {
    const spec = SURFACE_SPECS[key] as Extract<SurfaceSpec, { tex: unknown }>
    return surface(tint ? { ...spec, tint } : spec)
  }
  const { root, ground, bake, seasonal } = buildArena(
    { paving: tex('paving'), grass: tex('grass'), stone: tex('stone'), plaster: tex('plaster'), roof: tex('roof') },
    tracker,
  )

  // 烘焙貼圖：兩張（圖集、地面）都套上之後，靜態物件才停止投射即時陰影（做法同 buildTempleScene）。
  for (const o of bake.casters) o.castShadow = true
  for (const mat of [...bake.atlasMaterials, ...bake.groundMaterials]) mat.onBeforeCompile = patchBakedSun
  // 開發模式才比對指紋：不符時退回即時陰影並警告；正式版不計算指紋、直接載入（一致性由 arenaBake.test.ts 保證）。
  if (import.meta.env.DEV && bake.fingerprint() !== ARENA_BAKED_FINGERPRINT) {
    console.warn('演武場烘焙貼圖與目前幾何不符，改用即時陰影。請執行 npm run bake:lightmaps -- arena', ARENA_BAKED_FINGERPRINT)
  } else {
    let applied = 0
    const lightmap = (kind: 'atlas' | 'ground', materials: ReadonlySet<THREE.Material>) => {
      loadShared(lightmapUrl(kind, preset.textureSize, 'arena'), (tex) => {
        tex.channel = 1 // 取 uv1
      }).push((t) => {
        for (const mat of materials) {
          ;(mat as THREE.MeshStandardMaterial).aoMap = t
          mat.needsUpdate = true
        }
        if (++applied === 2) for (const o of bake.casters) o.castShadow = false
      })
    }
    lightmap('atlas', bake.atlasMaterials)
    lightmap('ground', bake.groundMaterials)
  }

  const tintGrass = seasonTint(seasonal.grass)
  const tintForest = seasonTint(seasonal.forest)

  /** 各佈置的群組（empty 為 null），屬於佈置的東西都在群組裡，地面上沒有任何固定的線；動態物件，不進烘焙。 */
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
    setSeason(season) {
      const look = SEASON_LOOKS[season]!
      tintGrass(season, look.grass, look.plainGrass)
      tintForest(season, look.forest)
    },
    dispose() {
      disposed = true
    },
  }
}
