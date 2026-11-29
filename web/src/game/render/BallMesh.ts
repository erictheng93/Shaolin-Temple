import * as THREE from 'three'
import type { ResourceTracker } from './ResourceTracker'

/** 同時繪製的球上限。 */
export const MAX_BALLS = 4
/** 位置一幀跳超過這個距離（公尺）視為瞬移（重新開球、校正），不滾動。 */
const TELEPORT_DISTANCE = 2
/** 影子圓片的高度（公尺）：庭院鋪石頂面在 0.04，與角色腳下的假影子同高。 */
const SHADOW_Y = 0.06

interface BallKind {
  /** 半徑（公尺）。 */
  radius: number
  roughness: number
  /** 產生等距長方投影（2:1）的貼圖，對應 SphereGeometry 的 UV。 */
  texture: () => HTMLCanvasElement
}

/** 正二十面體的 12 個頂點（單位向量）：足球（截角二十面體）12 個五邊形的中心。 */
function icosahedronVertices(): THREE.Vector3[] {
  const p = (1 + Math.sqrt(5)) / 2
  const out: THREE.Vector3[] = []
  for (const a of [-1, 1])
    for (const b of [-p, p]) out.push(new THREE.Vector3(0, a, b), new THREE.Vector3(a, b, 0), new THREE.Vector3(b, 0, a))
  return out.map((v) => v.normalize())
}

/**
 * 足球貼圖：白底、12 個黑色五邊形，逐像素算球面方向決定顏色，所以兩極也不變形。
 * 五邊形的角朝向相鄰的五邊形（截角二十面體的排法），外接角半徑約 20°；外緣一圈深灰當縫線。
 */
function footballTexture(): HTMLCanvasElement {
  const W = 512
  const H = 256
  const centers = icosahedronVertices()
  // 每個中心的切平面基底：e1 指向任一相鄰頂點（夾角約 63.4°），五邊形的一個角朝那裡
  const bases = centers.map((c) => {
    const n = centers.find((o) => o !== c && o.dot(c) > 0.4)!
    const e1 = n.clone().addScaledVector(c, -n.dot(c)).normalize()
    return { c, e1, e2: new THREE.Vector3().crossVectors(c, e1) }
  })
  const apothem = 0.3 // 弧度：角在相鄰中心連線的 1/3（約 21°）× cos 36°
  const seam = 0.02
  const sector = (2 * Math.PI) / 5
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(W, H)
  const d = new THREE.Vector3()
  for (let j = 0; j < H; j++) {
    const theta = ((j + 0.5) / H) * Math.PI
    for (let i = 0; i < W; i++) {
      const phi = ((i + 0.5) / W) * 2 * Math.PI
      // 與 SphereGeometry 相同的參數化
      d.set(-Math.cos(phi) * Math.sin(theta), Math.cos(theta), Math.sin(phi) * Math.sin(theta))
      let best = bases[0]!
      let bestDot = -2
      for (const b of bases) {
        const k = d.dot(b.c)
        if (k > bestDot) {
          bestDot = k
          best = b
        }
      }
      const radial = Math.acos(Math.min(1, bestDot))
      const ang = Math.atan2(d.dot(best.e2), d.dot(best.e1))
      const local = (((ang % sector) + sector) % sector) - sector / 2
      const r = radial * Math.cos(local) // 到五邊形邊的「距離」（與邊心距比較）
      const v = r < apothem ? 28 : r < apothem + seam ? 120 : 240
      const o = (j * W + i) * 4
      img.data[o] = img.data[o + 1] = img.data[o + 2] = v
      img.data[o + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  return canvas
}

/** 各種球的外觀；之後加排球、籃球、羽毛球就在這裡加一筆。 */
const BALL_KINDS: Record<string, BallKind> = {
  football: { radius: 0.11, roughness: 0.5, texture: footballTexture },
}

/** 貼地的圓形影子：中心深、邊緣透明的放射漸層。 */
function shadowTexture(): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const ctx = c.getContext('2d')!
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
  g.addColorStop(0, 'rgba(0,0,0,1)')
  g.addColorStop(0.5, 'rgba(0,0,0,0.6)')
  g.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 64, 64)
  return c
}

/**
 * 場上的球（動態物件，GameCore 透過 Sports 擁有）：每種球一個 InstancedMesh（第一次用到才建立）加共用的貼地影子，
 * 共 2 個 draw call，沒有球時 0。直接掛在場景上，不與接收烘焙的材質共用；球不投也不接收即時陰影，影子是假的圓片。
 */
export class BallMesh {
  private meshes = new Map<string, THREE.InstancedMesh>()
  private shadows: THREE.InstancedMesh
  /** 每顆球累積的滾動姿勢與上一幀位置（prevValid 為 false 時下一幀只記位置、不轉）。 */
  private spin = Array.from({ length: MAX_BALLS }, () => new THREE.Quaternion())
  private prev = Array.from({ length: MAX_BALLS }, () => new THREE.Vector3())
  private prevValid = false
  private prevKind: string | null = null
  private m = new THREE.Matrix4()
  private q = new THREE.Quaternion()
  private axis = new THREE.Vector3()
  private pos = new THREE.Vector3()
  private scale = new THREE.Vector3()
  private shadowColor = new THREE.Color()
  private static readonly NO_ROTATION = new THREE.Quaternion()

  constructor(
    private readonly scene: THREE.Scene,
    private readonly tracker: ResourceTracker,
  ) {
    const geo = tracker.track(new THREE.CircleGeometry(1, 24))
    geo.rotateX(-Math.PI / 2)
    const mat = tracker.trackMaterial(
      new THREE.MeshBasicMaterial({
        map: tracker.track(new THREE.CanvasTexture(shadowTexture())),
        color: '#000000',
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    )
    // 每顆影子的濃淡放在 instanceColor 的 r（顏色本身固定是黑）
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\n diffuseColor.a *= vColor.r;\n diffuseColor.rgb = vec3(0.0);',
      )
    }
    mat.customProgramCacheKey = () => 'ball-shadow-v1'
    this.shadows = this.makeMesh(geo, mat)
    this.shadows.renderOrder = -1
    this.shadows.setColorAt(0, this.shadowColor) // 先建立 instanceColor，著色器第一次編譯就帶 vColor
  }

  /** 這一幀每顆球的位置（公尺，y 是球心高度）。kind 是運動的 key（'football'…），null 或空陣列就全部隱藏。dt 用來算滾動。 */
  update(kind: string | null, balls: ReadonlyArray<{ x: number; y: number; z: number }>, _dt: number): void {
    const def = kind ? BALL_KINDS[kind] : undefined
    const n = def ? Math.min(balls.length, MAX_BALLS) : 0
    const mesh = def && n > 0 ? this.meshFor(kind!, def) : null
    for (const m of this.meshes.values()) m.visible = m === mesh
    this.shadows.visible = n > 0
    if (!mesh || !def) {
      this.prevValid = false
      return
    }
    if (kind !== this.prevKind) this.prevValid = false
    this.prevKind = kind
    const r = def.radius
    for (let i = 0; i < n; i++) {
      const b = balls[i]!
      const prev = this.prev[i]!
      const spin = this.spin[i]!
      if (this.prevValid) {
        const dx = b.x - prev.x
        const dz = b.z - prev.z
        const dist = Math.hypot(dx, dz)
        if (dist > 1e-5 && dist <= TELEPORT_DISTANCE) {
          // 往 (dx, dz) 滾：繞 up × 移動方向的水平軸轉，轉角 = 位移 / 半徑
          this.q.setFromAxisAngle(this.axis.set(dz / dist, 0, -dx / dist), dist / r)
          spin.premultiply(this.q).normalize()
        }
      }
      prev.set(b.x, b.y, b.z)
      mesh.setMatrixAt(i, this.m.compose(this.pos.set(b.x, b.y, b.z), spin, this.scale.setScalar(r)))
      // 影子：球越高越淡、越大
      const h = Math.max(0, b.y - r)
      const size = r * 1.5 * (1 + h * 0.5)
      this.shadows.setMatrixAt(i, this.m.compose(this.pos.set(b.x, SHADOW_Y, b.z), BallMesh.NO_ROTATION, this.scale.set(size, 1, size)))
      this.shadows.setColorAt(i, this.shadowColor.setScalar(0.75 / (1 + h * 1.2)))
    }
    // 球數變了，之後多出來的那幾顆沒有上一幀位置
    for (let i = n; i < MAX_BALLS; i++) this.prev[i]!.set(Number.NaN, 0, 0)
    this.prevValid = true
    mesh.count = this.shadows.count = n
    mesh.instanceMatrix.needsUpdate = true
    this.shadows.instanceMatrix.needsUpdate = true
    this.shadows.instanceColor!.needsUpdate = true
  }

  dispose(): void {
    for (const m of [...this.meshes.values(), this.shadows]) {
      m.removeFromParent()
      m.dispose()
    }
    this.meshes.clear()
  }

  private meshFor(kind: string, def: BallKind): THREE.InstancedMesh {
    let mesh = this.meshes.get(kind)
    if (mesh) return mesh
    const tex = this.tracker.track(new THREE.CanvasTexture(def.texture()))
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    // 單位球，依實例縮放成各自的半徑
    const geo = this.tracker.track(new THREE.SphereGeometry(1, 32, 20))
    const mat = this.tracker.trackMaterial(new THREE.MeshStandardMaterial({ map: tex, roughness: def.roughness }))
    mesh = this.makeMesh(geo, mat)
    mesh.name = `ball-${kind}`
    this.meshes.set(kind, mesh)
    return mesh
  }

  private makeMesh(geo: THREE.BufferGeometry, mat: THREE.Material): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_BALLS)
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    mesh.count = 0
    mesh.visible = false
    mesh.frustumCulled = false
    mesh.castShadow = mesh.receiveShadow = false
    this.scene.add(mesh)
    return mesh
  }
}
