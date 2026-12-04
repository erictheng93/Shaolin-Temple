import * as THREE from 'three'
import type { ResourceTracker } from './ResourceTracker'

/** 焦黑持續多久（毫秒，從被劈算起），最後 SOOT_FADE_MS 線性恢復。 */
export const SOOT_MS = 10_000
export const SOOT_FADE_MS = 2_000
/** 閃電從多高落下（公尺）與落在頭頂的高度（角色公仔高 1.15 m）。 */
const BOLT_TOP = 40
const HEAD_Y = 1.15
/** 帶子的半寬（公尺）：外暈的範圍；亮白核心只佔中間 CORE_FRAC。 */
const TRUNK_HALF_WIDTH = 0.26
const CORE_FRAC = 0.12
/** 主幹的主要折點數與每段再細分的次數（每次細分段數加倍）。 */
const MAJOR_POINTS = [7, 9] as const
const SUBDIVIDE = 3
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

type V3 = THREE.Vector3

/** 在每兩點之間插入中點並往水平兩軸（與少量垂直）隨機推開，推開的量與該段長度成比例；重複 times 次。 */
function subdivide(pts: V3[], times: number, rough: number, rand: () => number, calmLast = false): V3[] {
  let out = pts
  for (let n = 0; n < times; n++) {
    const next: V3[] = [out[0]!]
    for (let i = 0; i < out.length - 1; i++) {
      const a = out[i]!
      const b = out[i + 1]!
      const len = a.distanceTo(b)
      // 最後一段（落到頭頂）推得少，閃電從斜上方直接打進頭頂，不在名牌前面亂繞
      const k = (calmLast && i === out.length - 2 ? 0.12 : rough) * len
      const m = a.clone().lerp(b, 0.4 + rand() * 0.2)
      m.x += (rand() - 0.5) * 2 * k
      m.z += (rand() - 0.5) * 2 * k
      m.y += (rand() - 0.5) * 0.3 * k
      next.push(m, b)
    }
    out = next
  }
  return out
}

/**
 * 一道閃電的幾何（世界座標）：從頭頂上方約 40 m 落到 (x, HEAD_Y, z)。主幹先取 7～9 個大折點（水平兩軸大幅偏移），
 * 再細分三次（每次在中點依段長推開）成 48～64 段的鋸齒；最後一個大折點在頭頂斜上方約 1.1 m、側移 1～1.3 m，
 * 閃電斜斜打進頭頂（給了 approach 時側移取這個水平方向或其反方向，GameCore 傳鏡頭的左右方向，才不會從名牌正後方落下）。另有 1～2 條較細較暗、往外斜下的分叉。
 * 每一段是一條面向鏡頭的帶子（頂點著色器依視線把兩側推開，所以從任何角度看寬度都一樣）：
 * 帶子中間是亮白的細核心，往兩側是淡藍的柔光外暈，同一個幾何、同一個材質（加法混合）。
 * 頂點屬性：position 是中心線上的折點，aDir 是該折點的切線，aSide 是側別 ±1，aLine = (半寬, 亮度)。
 * 回傳幾何與主幹的段數、分叉數（測試用）。
 */
export function buildBoltGeometry(x: number, z: number, seed: number, approach?: number): { geometry: THREE.BufferGeometry; segments: number; branches: number } {
  const rand = seeded(seed)
  const majors = MAJOR_POINTS[0] + Math.floor(rand() * (MAJOR_POINTS[1] - MAJOR_POINTS[0] + 1))
  const top = new THREE.Vector3(x + (rand() - 0.5) * 12, BOLT_TOP, z + (rand() - 0.5) * 12)
  const r = rand()
  const angle = approach === undefined ? r * Math.PI * 2 : approach + (r < 0.5 ? 0 : Math.PI) + (rand() - 0.5) * 0.6
  const reach = 1 + rand() * 0.3
  const last = new THREE.Vector3(x + Math.cos(angle) * reach, HEAD_Y + 1.1, z + Math.sin(angle) * reach)
  const bottom = new THREE.Vector3(x, HEAD_Y, z)
  const coarse: V3[] = []
  for (let i = 0; i < majors - 1; i++) {
    const t = i / (majors - 2)
    const p = top.clone().lerp(last, t)
    if (i > 0 && i < majors - 2) {
      const jitter = 3.5 * Math.sin(Math.PI * t) + 0.8
      p.x += (rand() - 0.5) * 2 * jitter
      p.z += (rand() - 0.5) * 2 * jitter
      p.y += (rand() - 0.5) * 2
    }
    coarse.push(p)
  }
  coarse.push(bottom)
  const trunk = subdivide(coarse, SUBDIVIDE, 0.42, rand, true)

  const branches = 1 + Math.floor(rand() * 2)
  const forks: V3[][] = []
  for (let b = 0; b < branches; b++) {
    // 從主幹中段到下段（離地約 8～25 m）分出去，往外斜下，最低不低於地面 1.5 m
    const from = Math.floor(trunk.length * (0.35 + rand() * 0.4))
    const dirA = rand() * Math.PI * 2
    const n = 3 + Math.floor(rand() * 2)
    const fork = [trunk[from]!.clone()]
    for (let k = 1; k <= n; k++) {
      const prev = fork[k - 1]!
      const a = dirA + (rand() - 0.5) * 1.2
      const step = 1.2 + rand() * 1.4
      const y = prev.y - 1.5 - rand() * 1.5
      if (y < 1.5) break
      fork.push(new THREE.Vector3(prev.x + Math.cos(a) * step, y, prev.z + Math.sin(a) * step))
    }
    if (fork.length < 2) fork.push(fork[0]!.clone().add(new THREE.Vector3(Math.cos(dirA), -0.5, Math.sin(dirA))))
    forks.push(subdivide(fork, 2, 0.4, rand))
  }

  const pos: number[] = []
  const dir: number[] = []
  const sides: number[] = []
  const line: number[] = []
  const strip = (pts: V3[], halfWidth: number, glow: number, taper: boolean) => {
    // 每個折點的切線取前後兩段方向的平均：相鄰兩段在折點共用同一條邊，不重疊（外暈不會在折角亮成一顆珠子）也不留縫
    const tangents = pts.map((p, i) => {
      const t = new THREE.Vector3()
      if (i > 0) t.add(p.clone().sub(pts[i - 1]!).normalize())
      if (i < pts.length - 1) t.add(pts[i + 1]!.clone().sub(p).normalize())
      return t.lengthSq() > 1e-8 ? t.normalize() : pts[Math.min(i + 1, pts.length - 1)]!.clone().sub(pts[Math.max(i - 1, 0)]!).normalize()
    })
    for (let i = 0; i < pts.length - 1; i++) {
      // 兩個三角形：(i,-1) (i,+1) (i+1,+1) ／ (i,-1) (i+1,+1) (i+1,-1)
      for (const [k, side] of [[i, -1], [i, 1], [i + 1, 1], [i, -1], [i + 1, 1], [i + 1, -1]] as const) {
        const p = pts[k]!
        const t = tangents[k]!
        const fade = taper ? 1 - (0.7 * k) / (pts.length - 1) : 1
        pos.push(p.x, p.y, p.z)
        dir.push(t.x, t.y, t.z)
        sides.push(side)
        line.push(halfWidth * fade, glow * fade)
      }
    }
  }
  strip(trunk, TRUNK_HALF_WIDTH, 1, false)
  for (const fork of forks) strip(fork, TRUNK_HALF_WIDTH * 0.6, 0.6, true)
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geometry.setAttribute('aDir', new THREE.Float32BufferAttribute(dir, 3))
  geometry.setAttribute('aSide', new THREE.Float32BufferAttribute(sides, 1))
  geometry.setAttribute('aLine', new THREE.Float32BufferAttribute(line, 2))
  geometry.computeBoundingSphere()
  return { geometry, segments: trunk.length - 1, branches }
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
  /** 被劈當時的場景；本機換了場景就不再畫這道雷的閃電與黑煙。 */
  zone: string
}

/**
 * 雷擊的效果（動態物件，GameCore 擁有並釋放）：閃電本體（每道一個 Mesh，只顯示約 250 ms，之後移除並釋放幾何）
 * 與頭頂的黑煙（所有人共用一個 InstancedMesh，面向鏡頭的煙團，與香煙同一種做法、自己的材質）。
 * 沒有進行中的效果時什麼都不在場景裡（0 個 draw call）。不與接收烘焙光照的材質共用材質。
 */
export class Lightning {
  private strikes: Strike[] = []
  private readonly boltMat: THREE.ShaderMaterial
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
      new THREE.ShaderMaterial({
        uniforms: {
          coreColor: { value: new THREE.Color(1, 1, 1) },
          haloColor: { value: new THREE.Color(0.45, 0.6, 1).multiplyScalar(0.75) },
          coreFrac: { value: CORE_FRAC },
        },
        vertexShader: /* glsl */ `
          attribute vec3 aDir;
          attribute float aSide;
          attribute vec2 aLine;
          varying float vAcross;
          varying float vGlow;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vec3 t = normalize((modelViewMatrix * vec4(aDir, 0.0)).xyz);
            // 面向鏡頭：沿「段方向 × 視線」推開兩側
            vec3 side = cross(t, normalize(mv.xyz));
            float l = length(side);
            side = l > 1e-4 ? side / l : vec3(1.0, 0.0, 0.0);
            // 離鏡頭 12 m 以外稍微放寬（距離的平方根），高處的閃電在畫面上不會細到消失
            float hw = aLine.x * sqrt(max(1.0, -mv.z / 12.0));
            mv.xyz += side * aSide * hw;
            vAcross = aSide;
            vGlow = aLine.y;
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 coreColor;
          uniform vec3 haloColor;
          uniform float coreFrac;
          varying float vAcross;
          varying float vGlow;
          void main() {
            float a = abs(vAcross);
            float core = 1.0 - smoothstep(coreFrac * 0.5, coreFrac, a);
            float halo = exp(-a * a * 7.0) * (1.0 - a);
            gl_FragColor = vec4((coreColor * core + haloColor * halo) * vGlow, 1.0);
            #include <colorspace_fragment>
          }`,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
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

  /**
   * 從 startedAt（performance.now 毫秒）起，在 zone 場景 (x, z) 的人頭上劈一道雷；key 是之後 update 查位置用的鍵。
   * approach 是最後一段從哪個水平方向（弧度，x = cos、z = sin）斜打進頭頂，省略時隨機。
   */
  strike(key: string, x: number, z: number, startedAt: number, zone: string, approach?: number): void {
    const seed = (Math.random() * 0xffffffff) >>> 0
    const mesh = new THREE.Mesh(buildBoltGeometry(x, z, seed, approach).geometry, this.boltMat)
    mesh.name = 'lightning-bolt'
    mesh.frustumCulled = false
    // 比名牌（renderOrder 0）先畫：名牌蓋在閃電上面，不會被外暈洗白
    mesh.renderOrder = -1
    this.parent.add(mesh)
    // 同一個人重複被劈：舊的效果直接結束
    this.strikes = this.strikes.filter((s) => {
      if (s.key !== key) return true
      this.dropBolt(s)
      return false
    })
    this.strikes.push({ key, startedAt, bolt: mesh, seed: seed / 0xffffffff, zone })
    while (this.strikes.length > MAX_SMOKING) this.dropBolt(this.strikes.shift()!)
  }

  /** 進行中的效果數（測試用）。 */
  get activeCount(): number {
    return this.strikes.length
  }

  /**
   * 每幀更新：閃電閃兩下後移除；黑煙跟著被劈的人（positionOf 回傳 null 表示看不到他了，煙就停）。
   * zone 是本機目前的場景：與被劈當時不同（例如自己被劈後幾秒內走進殿裡）時整個效果直接結束。
   * 回傳是否還有進行中的效果。
   */
  update(now: number, zone: string, positionOf: (key: string) => { x: number; z: number } | null): boolean {
    let puffs = 0
    this.strikes = this.strikes.filter((s) => {
      if (s.zone !== zone) {
        this.dropBolt(s)
        return false
      }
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
