import * as THREE from 'three'
import type { ResourceTracker } from './ResourceTracker'

/** 焦黑持續多久（毫秒，從被劈算起），最後 SOOT_FADE_MS 線性恢復。 */
export const SOOT_MS = 10_000
export const SOOT_FADE_MS = 2_000
/** 閃電從多高落下（公尺）與落在頭頂的高度。 */
const BOLT_TOP = 40
const HEAD_Y = 1.2
/** 閃電本體顯示的時間（閃兩下）。 */
const BOLT_MS = 250
/** 頭頂黑煙：從 SMOKE_START 開始冒，到 SMOKE_END 散完（最後 SMOKE_FADE 漸淡）。 */
const SMOKE_START = 1_200
const SMOKE_END = 4_000
const SMOKE_FADE = 1_000
const WISPS = 3
const PUFFS_PER_WISP = 3
/** 同時冒煙的人數上限（超過時最舊的先停）。 */
const MAX_SMOKING = 8

/** 焦黑程度 0～1：until 之前是 1，最後 SOOT_FADE_MS 線性降到 0。 */
export function sootLevel(until: number, now: number): number {
  return Math.min(1, Math.max(0, (until - now) / SOOT_FADE_MS))
}

/** 種子決定的亂數（mulberry32），同一個種子畫出同一道閃電。 */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const CORE = new THREE.Color(1, 1, 1)
const HALO = new THREE.Color(0.22, 0.32, 0.75)
const UP = new THREE.Vector3(0, 1, 0)
const SIDE = new THREE.Vector3(1, 0, 0)

/**
 * 一道閃電的幾何（世界座標）：從頭頂上方約 40 m 落到 (x, HEAD_Y, z) 的鋸齒折線（10～14 段）加 1～2 條分叉。
 * 每一段畫成兩片互相垂直的帶子（從任何角度看都有寬度），兩層合在同一個幾何：細的亮白核心與寬的淡藍外暈（頂點色，加法混合）。
 * 回傳幾何與主幹的段數、分叉數（測試用）。
 */
export function buildBoltGeometry(x: number, z: number, seed: number): { geometry: THREE.BufferGeometry; segments: number; branches: number } {
  const rand = seeded(seed)
  const segments = 10 + Math.floor(rand() * 5)
  const top = new THREE.Vector3(x + (rand() - 0.5) * 10, BOLT_TOP, z + (rand() - 0.5) * 10)
  const bottom = new THREE.Vector3(x, HEAD_Y, z)
  const trunk: THREE.Vector3[] = []
  for (let i = 0; i <= segments; i++) {
    const t = i / segments
    const p = top.clone().lerp(bottom, t)
    if (i > 0 && i < segments) {
      const jitter = 2.4 * Math.sin(Math.PI * t) + 0.4
      p.x += (rand() - 0.5) * 2 * jitter
      p.z += (rand() - 0.5) * 2 * jitter
      p.y += (rand() - 0.5) * 1.5
    }
    trunk.push(p)
  }
  const branches = 1 + Math.floor(rand() * 2)
  const forks: THREE.Vector3[][] = []
  for (let b = 0; b < branches; b++) {
    const from = 2 + Math.floor(rand() * (segments - 5))
    const angle = rand() * Math.PI * 2
    const dx = Math.cos(angle)
    const dz = Math.sin(angle)
    const n = 3 + Math.floor(rand() * 3)
    const fork = [trunk[from]!.clone()]
    for (let k = 1; k <= n; k++) {
      const prev = fork[k - 1]!
      fork.push(new THREE.Vector3(prev.x + dx * (1 + rand() * 1.5), prev.y - 2 - rand() * 2, prev.z + dz * (1 + rand() * 1.5)))
    }
    forks.push(fork)
  }

  const pos: number[] = []
  const col: number[] = []
  const dir = new THREE.Vector3()
  const u = new THREE.Vector3()
  const v = new THREE.Vector3()
  const quad = (a: THREE.Vector3, b: THREE.Vector3, off: THREE.Vector3, c: THREE.Color) => {
    const corners = [a.clone().sub(off), a.clone().add(off), b.clone().add(off), b.clone().sub(off)]
    for (const i of [0, 1, 2, 0, 2, 3]) {
      const p = corners[i]!
      pos.push(p.x, p.y, p.z)
      col.push(c.r, c.g, c.b)
    }
  }
  const ribbon = (pts: THREE.Vector3[], width: number, color: THREE.Color) => {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!
      const b = pts[i + 1]!
      dir.subVectors(b, a).normalize()
      u.crossVectors(dir, Math.abs(dir.y) > 0.9 ? SIDE : UP).normalize()
      v.crossVectors(dir, u).normalize()
      quad(a, b, u.clone().multiplyScalar(width / 2), color)
      quad(a, b, v.clone().multiplyScalar(width / 2), color)
    }
  }
  // 外暈先畫、核心後畫（加法混合不在乎順序，只是習慣）
  ribbon(trunk, 0.9, HALO)
  ribbon(trunk, 0.12, CORE)
  const dim = HALO.clone().multiplyScalar(0.6)
  for (const fork of forks) {
    ribbon(fork, 0.5, dim)
    ribbon(fork, 0.06, CORE.clone().multiplyScalar(0.7))
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  geometry.computeBoundingSphere()
  return { geometry, segments, branches }
}

/** 柔邊圓形的透明度貼圖（程序產生，不需要 canvas）。 */
function softDisc(): THREE.DataTexture {
  const S = 32
  const data = new Uint8Array(S * S * 4)
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const d = Math.hypot(x + 0.5 - S / 2, y + 0.5 - S / 2) / (S / 2)
      const i = (y * S + x) * 4
      data[i] = data[i + 1] = data[i + 2] = 255
      data[i + 3] = Math.round(255 * 0.9 * Math.max(0, 1 - d) ** 1.5)
    }
  }
  const tex = new THREE.DataTexture(data, S, S)
  tex.needsUpdate = true
  return tex
}

interface Strike {
  /** 被劈的人（GameCore 的鍵：自己或遠端玩家 id），黑煙跟著他。 */
  key: string
  startedAt: number
  bolt: THREE.Mesh | null
  seed: number
}

/**
 * 雷擊的效果（動態物件，GameCore 擁有並釋放）：閃電本體（每道一個 Mesh，只顯示約 250 ms，之後移除並釋放幾何）
 * 與頭頂的黑煙（所有人共用一個 InstancedMesh，面向鏡頭的煙團，與香煙同一種做法、自己的材質）。
 * 沒有進行中的效果時什麼都不在場景裡（0 個 draw call）。不與接收烘焙光照的材質共用材質。
 */
export class Lightning {
  private strikes: Strike[] = []
  private readonly boltMat: THREE.MeshBasicMaterial
  private readonly smokeMesh: THREE.InstancedMesh
  private readonly smokeAlpha: THREE.InstancedBufferAttribute
  private m = new THREE.Matrix4()
  private v = new THREE.Vector3()
  private s = new THREE.Vector3()
  private q = new THREE.Quaternion()

  constructor(
    private readonly parent: THREE.Object3D,
    tracker: ResourceTracker,
  ) {
    this.boltMat = tracker.trackMaterial(
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
        fog: false,
      }),
    )
    const smokeMat = tracker.trackMaterial(
      new THREE.ShaderMaterial({
        uniforms: { map: { value: tracker.track(softDisc()) }, color: { value: new THREE.Color('#2a2522') } },
        vertexShader: /* glsl */ `
          attribute float alpha;
          varying float vAlpha;
          varying vec2 vUv;
          void main() {
            vUv = uv;
            vAlpha = alpha;
            vec4 center = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
            center.xy += position.xy * length(instanceMatrix[0].xyz);
            gl_Position = projectionMatrix * center;
          }`,
        fragmentShader: /* glsl */ `
          uniform sampler2D map;
          uniform vec3 color;
          varying float vAlpha;
          varying vec2 vUv;
          void main() {
            gl_FragColor = vec4(color, texture2D(map, vUv).a * vAlpha);
            #include <colorspace_fragment>
          }`,
        transparent: true,
        depthWrite: false,
      }),
    )
    const capacity = MAX_SMOKING * WISPS * PUFFS_PER_WISP
    this.smokeAlpha = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1)
    this.smokeAlpha.setUsage(THREE.DynamicDrawUsage)
    const smokeGeo = tracker.track(new THREE.PlaneGeometry(1, 1))
    smokeGeo.setAttribute('alpha', this.smokeAlpha)
    this.smokeMesh = new THREE.InstancedMesh(smokeGeo, smokeMat, capacity)
    this.smokeMesh.name = 'lightning-smoke'
    this.smokeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.smokeMesh.frustumCulled = false
    this.smokeMesh.renderOrder = 2
    this.smokeMesh.count = 0
  }

  /** 從 startedAt（performance.now 毫秒）起，在 (x, z) 的人頭上劈一道雷；key 是之後 update 查位置用的鍵。 */
  strike(key: string, x: number, z: number, startedAt: number): void {
    const seed = (Math.random() * 0xffffffff) >>> 0
    const mesh = new THREE.Mesh(buildBoltGeometry(x, z, seed).geometry, this.boltMat)
    mesh.name = 'lightning-bolt'
    mesh.frustumCulled = false
    mesh.renderOrder = 4
    this.parent.add(mesh)
    // 同一個人重複被劈：舊的效果直接結束
    this.strikes = this.strikes.filter((s) => {
      if (s.key !== key) return true
      this.dropBolt(s)
      return false
    })
    this.strikes.push({ key, startedAt, bolt: mesh, seed: seed / 0xffffffff })
    while (this.strikes.length > MAX_SMOKING) this.dropBolt(this.strikes.shift()!)
  }

  /** 進行中的效果數（測試用）。 */
  get activeCount(): number {
    return this.strikes.length
  }

  /**
   * 每幀更新：閃電閃兩下後移除；黑煙跟著被劈的人（positionOf 回傳 null 表示看不到他了，煙就停）。
   * 回傳是否還有進行中的效果。
   */
  update(now: number, positionOf: (key: string) => { x: number; z: number } | null): boolean {
    let puffs = 0
    this.strikes = this.strikes.filter((s) => {
      const ms = now - s.startedAt
      if (s.bolt) {
        if (ms >= BOLT_MS) this.dropBolt(s)
        else s.bolt.visible = ms < 0 || ms < 90 || ms >= 140
      }
      if (ms >= SMOKE_END) return s.bolt !== null
      if (ms < SMOKE_START) return true
      const p = positionOf(s.key)
      if (!p) return s.bolt !== null
      const fade = Math.min(1, (SMOKE_END - ms) / SMOKE_FADE, (ms - SMOKE_START) / 300)
      const sec = ms / 1000
      for (let w = 0; w < WISPS; w++) {
        const ox = Math.cos(w * 2.1 + s.seed * 6) * 0.08
        const oz = Math.sin(w * 2.1 + s.seed * 6) * 0.08
        for (let k = 0; k < PUFFS_PER_WISP; k++) {
          const rise = (sec * 0.7 + w / WISPS + k / PUFFS_PER_WISP + s.seed) % 1
          const sway = Math.sin(sec * 2 + w * 3 + rise * 4) * 0.07 * rise
          this.v.set(p.x + ox + sway, HEAD_Y + 0.05 + rise * 0.8, p.z + oz + sway * 0.6)
          const size = 0.1 + rise * 0.28
          this.m.compose(this.v, this.q, this.s.set(size, size, size))
          this.smokeMesh.setMatrixAt(puffs, this.m)
          this.smokeAlpha.setX(puffs, Math.sin(rise * Math.PI) * 0.6 * fade)
          puffs++
        }
      }
      return true
    })
    this.smokeMesh.count = puffs
    if (puffs > 0) {
      this.smokeMesh.instanceMatrix.needsUpdate = true
      this.smokeAlpha.needsUpdate = true
      if (!this.smokeMesh.parent) this.parent.add(this.smokeMesh)
    } else {
      this.smokeMesh.removeFromParent()
    }
    return this.strikes.length > 0
  }

  private dropBolt(s: Strike): void {
    if (!s.bolt) return
    s.bolt.removeFromParent()
    s.bolt.geometry.dispose()
    s.bolt = null
  }

  /** 移出場景、釋放還在的閃電幾何；材質與煙的資源由建構時的 tracker 釋放。 */
  dispose(): void {
    for (const s of this.strikes) this.dropBolt(s)
    this.strikes = []
    this.smokeMesh.removeFromParent()
  }
}
