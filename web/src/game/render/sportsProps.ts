import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { BADMINTON } from '../world/courts'
import { createShuttleGeometry } from './BallMesh'
import { createRacketGeometry } from './racket'
import type { ResourceTracker } from './ResourceTracker'

/** 每個球拍架的球拍位置數。 */
const SLOTS_PER_RACK = 4
/** 羽毛球籃的位置（演武場座標，網柱旁）。 */
const BASKET = { x: 0, z: 4.4 }
/** 籃裡的羽毛球放大倍數（比場上的 2.2 小一點，才裝得下十幾顆）。 */
const BASKET_SHUTTLE_SCALE = 1.8

const WOOD = '#6e4b30'
const WOOD_DARK = '#4f3421'
const WOOD_LIGHT = '#87613f'
const BAMBOO = '#b39a68'
const BAMBOO_DARK = '#8e7547'

/**
 * 把幾何改成非索引、去掉 uv，填上頂點色與 slot（-1 是一直顯示的部分）。color 可以是函式（依三角形重心決定，給竹編用）；
 * null 保留幾何原有的頂點色（球拍、羽毛球）。
 */
function paint(g: THREE.BufferGeometry, color: string | ((c: THREE.Vector3) => string) | null, slot = -1): THREE.BufferGeometry {
  const ng = g.index ? g.toNonIndexed() : g
  if (ng !== g) g.dispose()
  ng.deleteAttribute('uv')
  const pos = ng.attributes.position!
  const n = pos.count
  ng.setAttribute('slot', new THREE.BufferAttribute(new Float32Array(n).fill(slot), 1))
  if (color === null) return ng
  const colors = new Float32Array(n * 3)
  const c = new THREE.Color()
  const centroid = new THREE.Vector3()
  for (let t = 0; t < n; t += 3) {
    if (typeof color === 'string') c.set(color)
    else {
      centroid.set(0, 0, 0)
      for (let k = 0; k < 3; k++) centroid.add(new THREE.Vector3().fromBufferAttribute(pos, t + k))
      c.set(color(centroid.divideScalar(3)))
    }
    for (let k = 0; k < 3; k++) colors.set([c.r, c.g, c.b], (t + k) * 3)
  }
  ng.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return ng
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z)

/**
 * 一個球拍架（中心在 (cx, 0, cz)，正面朝 -z、對著場地）：兩根立柱、底下的橫腳、中段開孔的橫木與兩端微翹的頂樑；
 * 4 支球拍的握把插在中段橫木、拍頭往後靠在頂樑上，拍面對著場地。firstSlot 是這一架第一支球拍的 slot。
 */
function rackParts(cx: number, cz: number, firstSlot: number): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = []
  for (const sx of [-1, 1]) {
    parts.push(paint(box(0.06, 0.86, 0.06, cx + sx * 0.5, 0.43, cz), WOOD))
    parts.push(paint(box(0.07, 0.06, 0.42, cx + sx * 0.5, 0.03, cz), WOOD_DARK))
    // 頂樑兩端的翹頭
    parts.push(paint(box(0.1, 0.05, 0.08, cx + sx * 0.6, 0.9, cz), WOOD_DARK))
  }
  parts.push(paint(box(1.14, 0.06, 0.08, cx, 0.86, cz), WOOD_LIGHT))
  parts.push(paint(box(1.0, 0.05, 0.08, cx, 0.4, cz - 0.07), WOOD_LIGHT))
  parts.push(paint(box(1.0, 0.04, 0.05, cx, 0.12, cz), WOOD))
  const racket = createRacketGeometry()
  // 握把末端在 y 0.3、橫木前；拍頭往後傾 12° 靠著頂樑
  const lean = new THREE.Matrix4().makeRotationX(-0.21)
  for (let i = 0; i < SLOTS_PER_RACK; i++) {
    const x = cx + (i - (SLOTS_PER_RACK - 1) / 2) * 0.235
    const g = racket.clone().applyMatrix4(lean).translate(x, 0.3, cz - 0.08)
    parts.push(paint(g, null, firstSlot + i))
  }
  racket.dispose()
  return parts
}

/** 竹籃：外壁以三角形重心的角度與高度交錯兩種竹色，像編織；加籃口的圈與籃底。裡面堆十幾顆羽毛球。 */
function basketParts(cx: number, cz: number): THREE.BufferGeometry[] {
  const H = 0.3
  const wall = new THREE.CylinderGeometry(0.225, 0.18, H, 36, 6, true).translate(cx, H / 2, cz)
  const weave = (c: THREE.Vector3) => {
    const a = Math.floor(((Math.atan2(c.z - cz, c.x - cx) + Math.PI) / (2 * Math.PI)) * 18)
    const h = Math.floor((c.y / H) * 6)
    return (a + h) % 2 ? BAMBOO : BAMBOO_DARK
  }
  const parts = [
    paint(wall, weave),
    paint(new THREE.TorusGeometry(0.225, 0.014, 6, 36).rotateX(Math.PI / 2).translate(cx, H, cz), BAMBOO_DARK),
    paint(new THREE.CylinderGeometry(0.18, 0.18, 0.02, 24).translate(cx, 0.01, cz), BAMBOO_DARK),
  ]
  const shuttle = createShuttleGeometry().scale(BASKET_SHUTTLE_SCALE, BASKET_SHUTTLE_SCALE, BASKET_SHUTTLE_SCALE)
  // 葵花序（黃金角）鋪滿籃口，兩層；大多橫躺、各自往不同方向歪，擺法固定
  const q = new THREE.Quaternion()
  const m = new THREE.Matrix4()
  const up = new THREE.Vector3(0, 0, 1)
  const dir = new THREE.Vector3()
  const COUNT = 14
  for (let i = 0; i < COUNT; i++) {
    const top = i >= 8
    const k = top ? i - 8 : i
    const a = k * 2.39996 + (top ? 1.1 : 0)
    const r = (top ? 0.1 : 0.13) * Math.sqrt((k + 0.5) / (top ? COUNT - 8 : 8))
    const yaw = a + 1.3 + Math.sin(i * 7.1) * 0.8
    dir.set(Math.cos(yaw), Math.sin(i * 3.7) * 0.5 - 0.15, Math.sin(yaw)).normalize()
    q.setFromUnitVectors(up, dir)
    const y = top ? 0.27 + 0.02 * Math.sin(i * 5.3) : 0.2 + 0.02 * Math.sin(i * 4.1)
    m.compose(new THREE.Vector3(cx + Math.cos(a) * r, y, cz + Math.sin(a) * r), q, new THREE.Vector3(1, 1, 1))
    parts.push(paint(shuttle.clone().applyMatrix4(m), null))
  }
  shuttle.dispose()
  return parts
}

/** 貼地的柔和影子：中心深、邊緣透明的放射漸層，拉成每個器材的範圍。 */
function shadowTexture(): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const ctx = c.getContext('2d')!
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
  g.addColorStop(0, 'rgba(0,0,0,0.45)')
  g.addColorStop(0.6, 'rgba(0,0,0,0.25)')
  g.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 64, 64)
  return c
}

/**
 * 比賽的場邊器材（動態物件，GameCore 擁有）：羽球的兩個球拍架、架上的球拍與一籃羽毛球。
 * 架子、籃子、羽毛球與 8 支球拍合併成一個網格（頂點屬性 slot 標出每支球拍，uniform slotOn 決定畫不畫，不畫的縮到一點），
 * 加一個貼地影子網格，共 2 個 draw call；沒有比賽時 0 個，第一次用到才建立幾何。直接掛在場景上，不與接收烘焙的材質共用、不投也不接收即時陰影。
 */
export class SportsProps {
  private group: THREE.Group | null = null
  private slotOn = new Array<number>(BADMINTON.rackets).fill(1)
  private shown = -1

  constructor(
    private readonly scene: THREE.Scene,
    private readonly tracker: ResourceTracker,
  ) {}

  /** kind 是進行中比賽的運動 key（只有 'badminton' 有器材），null 就全部隱藏。racketsLeft 是還在架上的球拍數（0～8，兩架各分一半，奇數時 +x 那一架少一支）。 */
  update(kind: string | null, racketsLeft: number): void {
    if (kind !== 'badminton') {
      if (this.group) this.group.visible = false
      return
    }
    const group = this.group ?? (this.group = this.build())
    group.visible = true
    const n = Math.max(0, Math.min(BADMINTON.rackets, Math.round(racketsLeft)))
    if (n === this.shown) return
    this.shown = n
    // racks[0] 是 +x 那一架（slot 0～3）：floor(n/2) 支；racks[1]（slot 4～7）：ceil(n/2) 支
    const counts = [Math.floor(n / 2), Math.ceil(n / 2)]
    for (let s = 0; s < BADMINTON.rackets; s++) this.slotOn[s] = s % SLOTS_PER_RACK < counts[Math.floor(s / SLOTS_PER_RACK)]! ? 1 : 0
  }

  dispose(): void {
    this.group?.removeFromParent()
    this.group = null
  }

  private build(): THREE.Group {
    const t = this.tracker
    const parts = [...BADMINTON.racks.flatMap((r, i) => rackParts(r.x, r.z, i * SLOTS_PER_RACK)), ...basketParts(BASKET.x, BASKET.z)]
    const geo = t.track(mergeGeometries(parts, false)!)
    parts.forEach((p) => p.dispose())
    const mat = t.trackMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide }))
    const slotOn = { value: this.slotOn }
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.slotOn = slotOn
      shader.vertexShader =
        `attribute float slot;\nuniform float slotOn[${BADMINTON.rackets}];\n` +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\n if (slot > -0.5 && slotOn[int(slot + 0.5)] < 0.5) transformed = vec3(0.0);',
        )
    }
    mat.customProgramCacheKey = () => 'sports-props-v1'
    const mesh = new THREE.Mesh(geo, mat)
    mesh.name = 'sports-props'

    const shadowGeos = [
      ...BADMINTON.racks.map((r) => new THREE.PlaneGeometry(1.5, 0.75).rotateX(-Math.PI / 2).translate(r.x, 0.02, r.z - 0.04)),
      new THREE.PlaneGeometry(0.75, 0.75).rotateX(-Math.PI / 2).translate(BASKET.x, 0.02, BASKET.z),
    ]
    const shadowGeo = t.track(mergeGeometries(shadowGeos, false)!)
    shadowGeos.forEach((g) => g.dispose())
    const shadowMat = t.trackMaterial(
      new THREE.MeshBasicMaterial({
        map: t.track(new THREE.CanvasTexture(shadowTexture())),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    )
    const shadow = new THREE.Mesh(shadowGeo, shadowMat)
    shadow.renderOrder = -1
    shadow.name = 'sports-props-shadow'

    const group = new THREE.Group()
    group.name = 'sports-props'
    group.add(shadow, mesh)
    this.scene.add(group)
    return group
  }
}
