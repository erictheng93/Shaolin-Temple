import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { ArenaLayoutDef } from '../world/arena'
import type { ResourceTracker } from './ResourceTracker'

/** 場地線的粗細與離地高度（貼地薄片）。 */
const LINE_W = 0.12
const LINE_H = 0.02

/** 以中心與尺寸放一個方塊（已套位置，可直接合併）。 */
const bar = (cx: number, cy: number, cz: number, sx: number, sy: number, sz: number) =>
  new THREE.BoxGeometry(sx, sy, sz).translate(cx, cy, cz)
/** 貼地線段：中心 (cx, cz)，沿 x 長 lenX、沿 z 長 lenZ（其中一個通常是 LINE_W）。 */
const line = (cx: number, cz: number, lenX: number, lenZ: number) => bar(cx, LINE_H / 2 + 0.002, cz, lenX, LINE_H, lenZ)
/** 以 (cx, cz) 為中心、w（x）× d（z）的矩形外框。 */
function rectLines(cx: number, cz: number, w: number, d: number, parts: THREE.BufferGeometry[]) {
  parts.push(line(cx, cz - d / 2, w + LINE_W, LINE_W), line(cx, cz + d / 2, w + LINE_W, LINE_W))
  parts.push(line(cx - w / 2, cz, LINE_W, d - LINE_W), line(cx + w / 2, cz, LINE_W, d - LINE_W))
}

/** 球門框：開口朝向 -side 方向（面向場內），寬 3（z）、高 2、深 1；只是外觀，沒有碰撞。 */
function goal(side: number, parts: THREE.BufferGeometry[]) {
  const t = 0.1
  const front = side * 12.5
  const back = side * 13.5
  for (const x of [front, back]) {
    for (const z of [-1.5, 1.5]) parts.push(bar(x, 1, z, t, 2, t))
    parts.push(bar(x, 2, 0, t, t, 3 + t))
  }
  for (const z of [-1.5, 1.5]) parts.push(bar((front + back) / 2, 2, z, 1, t, t))
}

function footballGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  rectLines(0, 0, 25, 15, parts)
  parts.push(line(0, 0, LINE_W, 15))
  const ring = new THREE.RingGeometry(3 - LINE_W / 2, 3 + LINE_W / 2, 48).rotateX(-Math.PI / 2).translate(0, LINE_H + 0.004, 0)
  parts.push(ring)
  goal(-1, parts)
  goal(1, parts)
  return merge(parts)
}

function badmintonGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  rectLines(0, 0, 13.4, 6.1, parts)
  // 單打邊線（內側）、雙打長發球線、前發球線；中線從前發球線到底線（網到前發球線之間不畫）
  for (const z of [-2.59, 2.59]) parts.push(line(0, z, 13.4, LINE_W))
  for (const x of [-5.94, 5.94, -1.98, 1.98]) parts.push(line(x, 0, LINE_W, 6.1))
  for (const x of [-4.34, 4.34]) parts.push(line(x, 0, 4.72, LINE_W))
  // 網柱與網頂白帶
  for (const z of [-3.05, 3.05]) parts.push(bar(0, 0.775, z, 0.08, 1.55, 0.08))
  parts.push(bar(0, 1.52, 0, 0.05, 0.06, 6.1))
  return merge(parts)
}

/** 合併前統一屬性（RingGeometry 與 BoxGeometry 都有 position／normal／uv，且皆有索引）。 */
function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts, false)!
  for (const p of parts) p.dispose()
  return g
}

/**
 * 各佈置的外觀（只有看得見，沒有碰撞）。'empty' 回傳 null。
 * 幾何依材質合併：場地線與器材一個 draw call，羽球網面再一個（半透明）。材質是這裡另建的，不與庭院共用。
 */
export function buildArenaLayout(key: ArenaLayoutDef['key'], tracker: ResourceTracker): THREE.Group | null {
  if (key === 'empty') return null
  const group = new THREE.Group()
  group.name = `arena-layout-${key}`
  const white = tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: '#f4f1e8', roughness: 0.8 }))
  const body = new THREE.Mesh(tracker.track(key === 'football' ? footballGeometry() : badmintonGeometry()), white)
  group.add(body)
  if (key === 'badminton') {
    const netMat = tracker.trackMaterial(
      new THREE.MeshBasicMaterial({ color: '#e8e8e8', transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }),
    )
    group.add(new THREE.Mesh(tracker.track(bar(0, 1.15, 0, 0.02, 0.77, 6.1)), netMat))
  }
  group.traverse((o) => {
    o.matrixAutoUpdate = false
    o.updateMatrix()
  })
  return group
}
