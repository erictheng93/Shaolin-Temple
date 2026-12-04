import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { ResourceTracker } from './ResourceTracker'

/**
 * 演武場與庭院共用的外圍資料：演武場的牆、牆邊的樹與牆外的樹林。
 * 演武場自己建構完整的版本（ArenaScene.ts）；庭院從山門看出去的遠景（`buildArenaSilhouette`）取同一份資料，
 * 兩邊看過去才一致。不 import TempleScene／ArenaScene（避免循環相依）。
 */

/** 演武場的 z = 庭院的 z − 35（山門牆是同一道牆）。 */
export const ARENA_TO_COURTYARD_Z = 35

/** 牆離可走範圍約 3 公尺（比照庭院），鏡頭在牆外時不擋角色。 */
export const ARENA_WALL = { x: 21, back: -13.5, front: 15, gate: 2.6 }
export const ARENA_TREE_SPOTS: ReadonlyArray<{ x: number; z: number; scale: number }> = [
  { x: -25, z: -6, scale: 1.1 },
  { x: -25, z: 7, scale: 1 },
  { x: 25, z: -4, scale: 1 },
  { x: 25, z: 8, scale: 1.15 },
  { x: -9, z: 19, scale: 1 },
  { x: 8, z: 20, scale: 1.1 },
]

export type TreeSpot = { x: number; z: number; s: number; shade: number }

/** 牆邊的樹（演武場座標）。 */
export const nearTreeSpots = (): TreeSpot[] =>
  ARENA_TREE_SPOTS.map((t, i) => ({ x: t.x, z: t.z, s: t.scale * 1.25, shade: i % 2 ? 0.95 : 1.08 }))

/** 牆外的樹林（演武場座標，固定亂數）：不進牆內外圈與山門後的庭院。 */
export function forestSpots(): TreeSpot[] {
  const spots: TreeSpot[] = []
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
  return spots
}

export interface ForestTree {
  geometry: THREE.BufferGeometry
  material: THREE.MeshStandardMaterial
}

/** 樹幹與樹冠合成一個頂點色的幾何（低面數、平面著色）；牆邊的樹與外圈樹林共用，材質不與烘焙接收者共用。 */
export function forestTree(tracker: ResourceTracker): ForestTree {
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

export function treeInstances(tree: ForestTree, spots: ReadonlyArray<TreeSpot>, name: string, dz = 0): THREE.InstancedMesh {
  const trees = new THREE.InstancedMesh(tree.geometry, tree.material, spots.length)
  const tmp = new THREE.Object3D()
  spots.forEach((t, i) => {
    tmp.position.set(t.x, 0, t.z + dz)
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

/** 庭院的草地到 z = 70；比這更遠的樹會浮在地面之外，所以遠景的樹林只取到這裡（庭院座標）。 */
const SILHOUETTE_MAX_Z = 66

/**
 * 從庭院看出山門的演武場（庭院座標）：牆內鋪石與三面矮石牆合成一個頂點色的 Mesh，
 * 牆邊的樹與山門以南的樹林是一個 InstancedMesh（與演武場同一個造型與位置）。
 * 不烘焙、不投影、不接收陰影，自己的材質（不進庭院的指紋）。共 2 個 draw call。
 * 回傳的 `forest` 材質要跟著季節換色（`seasonTint`，倍率同演武場的 `look.forest`）。
 */
export function buildArenaSilhouette(tracker: ResourceTracker): { root: THREE.Group; forest: THREE.MeshStandardMaterial } {
  const dz = ARENA_TO_COURTYARD_Z
  const W = ARENA_WALL
  const parts: THREE.BufferGeometry[] = []
  const tmp = new THREE.Object3D()
  const add = (g: THREE.BufferGeometry, color: string, pos: [number, number, number], scale: [number, number, number]) => {
    const x = g.index ? g.toNonIndexed() : g.clone()
    x.deleteAttribute('uv')
    tmp.position.set(...pos)
    tmp.scale.set(...scale)
    tmp.updateMatrix()
    x.applyMatrix4(tmp.matrix)
    const c = new THREE.Color(color)
    const rgb = new Float32Array(x.attributes.position!.count * 3)
    for (let i = 0; i < rgb.length; i += 3) c.toArray(rgb, i)
    x.setAttribute('color', new THREE.BufferAttribute(rgb, 3))
    parts.push(x)
  }
  const unit = new THREE.BoxGeometry(1, 1, 1)
  const flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
  // 素色沒有貼圖與烘焙的 AO 壓暗，色調同演武場遠景裡的庭院（ArenaScene 的 addBackdrop）
  const PAVING = '#8a8579'
  const STONE = '#77736c'
  // 鋪石從山門牆的外側開始（牆內側是庭院的步道）
  const z0 = W.back + dz + 0.25
  const z1 = W.front + dz + 0.25
  add(flat, PAVING, [0, 0.03, (z0 + z1) / 2], [(W.x + 0.25) * 2, 1, z1 - z0])
  const midZ = (W.front + W.back) / 2 + dz
  const depth = W.front - W.back
  for (const side of [-1, 1]) add(unit, STONE, [side * W.x, 0.45, midZ], [0.5, 0.9, depth])
  add(unit, STONE, [0, 0.45, W.front + dz], [W.x * 2, 0.9, 0.5])
  unit.dispose()
  flat.dispose()

  const geometry = tracker.track(mergeGeometries(parts, false))
  for (const p of parts) p.dispose()
  const ground = new THREE.Mesh(
    geometry,
    tracker.trackMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true })),
  )
  ground.name = 'arena-silhouette'
  ground.matrixAutoUpdate = false

  const tree = forestTree(tracker)
  const south = forestSpots().filter((t) => t.z > W.back && t.z + dz < SILHOUETTE_MAX_Z)
  const trees = treeInstances(tree, [...nearTreeSpots(), ...south], 'arena-silhouette-trees', dz)

  const root = new THREE.Group()
  root.name = 'arena-silhouette'
  root.add(ground, trees)
  return { root, forest: tree.material }
}
