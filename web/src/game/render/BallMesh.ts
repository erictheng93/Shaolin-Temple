import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { ResourceTracker } from './ResourceTracker'

/** 同時繪製的球上限。 */
export const MAX_BALLS = 4
/** 位置一幀跳超過這個距離（公尺）視為瞬移（重新開球、校正），不滾動。 */
const TELEPORT_DISTANCE = 2
/** 影子圓片的高度（公尺）：庭院鋪石頂面在 0.04，與角色腳下的假影子同高。 */
const SHADOW_Y = 0.06

interface BallKind {
  /** 半徑（公尺，與碰撞相同）：球心離地的高度、影子大小與滾動都用它。 */
  radius: number
  roughness: number
  /** 圓球：產生等距長方投影（2:1）的貼圖，對應 SphereGeometry 的 UV；實例縮放成 radius，依位移滾動。 */
  texture?: () => HTMLCanvasElement
  /**
   * 不是圓球（羽毛球）：自己的幾何（頂點色、雙面），+z 是球頭、原點在碰撞球心；實例縮放成 scale，
   * 球頭朝向速度方向（位置差推出來），靜止時朝下。
   */
  geometry?: () => THREE.BufferGeometry
  scale?: number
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

/**
 * 排球貼圖：18 片皮的排法（立方體的 6 面各 3 條長片，相鄰兩面的長片互相垂直），每面中間那條上色、兩側白，
 * 投到球面上就是彎的色帶；黃、藍依面交錯。同足球逐像素算球面方向，片與片之間一道淺灰縫線。
 */
function volleyballTexture(): HTMLCanvasElement {
  const W = 512
  const H = 256
  const yellow = [236, 190, 40]
  const blue = [30, 80, 170]
  const white = [244, 242, 236]
  const seam = 0.025
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(W, H)
  const d = [0, 0, 0]
  for (let j = 0; j < H; j++) {
    const theta = ((j + 0.5) / H) * Math.PI
    for (let i = 0; i < W; i++) {
      const phi = ((i + 0.5) / W) * 2 * Math.PI
      // 與 SphereGeometry 相同的參數化
      d[0] = -Math.cos(phi) * Math.sin(theta)
      d[1] = Math.cos(theta)
      d[2] = Math.sin(phi) * Math.sin(theta)
      const a = Math.abs(d[0]!) >= Math.abs(d[1]!) && Math.abs(d[0]!) >= Math.abs(d[2]!) ? 0 : Math.abs(d[1]!) >= Math.abs(d[2]!) ? 1 : 2
      // 這一面的長片沿 (a+1) 軸，橫跨 (a+2) 軸切成三條（以角度切，三條一樣寬）
      const u = Math.atan2(d[(a + 2) % 3]!, Math.abs(d[a]!)) / (Math.PI / 4)
      const band = u < -1 / 3 ? 0 : u < 1 / 3 ? 1 : 2
      const v = Math.atan2(d[(a + 1) % 3]!, Math.abs(d[a]!)) / (Math.PI / 4)
      // 縫線：面內兩道，加上與相鄰面的交界
      const edge = Math.min(Math.abs(u + 1 / 3), Math.abs(u - 1 / 3), 1 - Math.abs(u), 1 - Math.abs(v))
      const c = edge < seam ? [170, 168, 160] : band !== 1 ? white : (a + (d[a]! > 0 ? 0 : 1)) % 2 === 0 ? yellow : blue
      const o = (j * W + i) * 4
      img.data[o] = c[0]!
      img.data[o + 1] = c[1]!
      img.data[o + 2] = c[2]!
      img.data[o + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  return canvas
}

/**
 * 籃球貼圖：橘色皮面、八片的黑色縫線：兩條互相垂直的大圓（x = 0、y = 0），加上繞 z 軸的兩條彎線（|z| = 0.7 的緯線圈）。
 * 同足球逐像素算球面方向；皮面的顆粒以雜湊亂數的明暗表現。
 */
function basketballTexture(): HTMLCanvasElement {
  const W = 512
  const H = 256
  const seam = 0.022
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(W, H)
  for (let j = 0; j < H; j++) {
    const theta = ((j + 0.5) / H) * Math.PI
    for (let i = 0; i < W; i++) {
      const phi = ((i + 0.5) / W) * 2 * Math.PI
      // 與 SphereGeometry 相同的參數化
      const x = -Math.cos(phi) * Math.sin(theta)
      const y = Math.cos(theta)
      const z = Math.sin(phi) * Math.sin(theta)
      const line = Math.abs(x) < seam || Math.abs(y) < seam || Math.abs(Math.abs(z) - 0.7) < seam
      const o = (j * W + i) * 4
      if (line) {
        img.data[o] = 28
        img.data[o + 1] = 20
        img.data[o + 2] = 16
      } else {
        const grain = 0.92 + 0.08 * ((((i * 73856093) ^ (j * 19349663)) >>> 0) % 1000) / 1000
        img.data[o] = 214 * grain
        img.data[o + 1] = 104 * grain
        img.data[o + 2] = 38 * grain
      }
      img.data[o + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  return canvas
}

/** 躲避球貼圖：素面的黃色軟球，沒有接縫；只有很淡的顆粒明暗，滾動時看得出在轉。不用紅色，以免和龍隊的顏色混在一起。 */
function dodgeballTexture(): HTMLCanvasElement {
  const W = 64
  const H = 32
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(W, H)
  for (let i = 0; i < W * H; i++) {
    const grain = 0.94 + 0.06 * (((i * 2654435761) >>> 0) % 1000) / 1000
    img.data[i * 4] = 240 * grain
    img.data[i * 4 + 1] = 200 * grain
    img.data[i * 4 + 2] = 40 * grain
    img.data[i * 4 + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
  return canvas
}

/**
 * 羽毛球（實際尺寸，原點在軟木球頭中心、球頭朝 +z）：軟木半球頭、頭後一圈白色裙座，
 * 白色羽毛的開口圓錐裙朝後，裙上兩道細線。全長約 0.085、裙口直徑約 0.065。
 */
export function createShuttleGeometry(): THREE.BufferGeometry {
  const corkR = 0.0125
  const paint = (g: THREE.BufferGeometry, hex: string) => {
    const ng = g.index ? g.toNonIndexed() : g
    if (ng !== g) g.dispose()
    ng.deleteAttribute('uv')
    const c = new THREE.Color(hex)
    const n = ng.attributes.position!.count
    const colors = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) colors.set([c.r, c.g, c.b], i * 3)
    ng.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    return ng
  }
  // 圓柱與半球原本沿 y 軸：rotateX(π/2) 讓 +y 變成 +z
  const cork = new THREE.SphereGeometry(corkR, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2)
  const base = new THREE.CylinderGeometry(corkR, corkR, 0.01, 14, 1).rotateX(Math.PI / 2).translate(0, 0, -0.005)
  const skirtLen = 0.068
  const skirt = new THREE.CylinderGeometry(0.0115, 0.0325, skirtLen, 16, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.008 - skirtLen / 2)
  const band = (z: number, r: number) => new THREE.CylinderGeometry(r + 0.0006, r + 0.0006, 0.0025, 16, 1, true).rotateX(Math.PI / 2).translate(0, 0, z)
  // 兩道線在圓錐上的半徑（線性內插）
  const rAt = (t: number) => 0.0115 + (0.0325 - 0.0115) * t
  const parts = [
    paint(cork, '#c9a77c'),
    paint(base, '#f2efe6'),
    paint(skirt, '#f7f5ef'),
    paint(band(-0.008 - skirtLen * 0.35, rAt(0.35)), '#6f6a60'),
    paint(band(-0.008 - skirtLen * 0.6, rAt(0.6)), '#6f6a60'),
  ]
  const g = mergeGeometries(parts, false)!
  parts.forEach((p) => p.dispose())
  return g
}

/** 各種球的外觀，鍵是運動的 key。 */
const BALL_KINDS: Record<string, BallKind> = {
  football: { radius: 0.11, roughness: 0.5, texture: footballTexture },
  volleyball: { radius: 0.105, roughness: 0.55, texture: volleyballTexture },
  basketball: { radius: 0.12, roughness: 0.7, texture: basketballTexture },
  dodgeball: { radius: 0.1, roughness: 0.85, texture: dodgeballTexture },
  // 碰撞半徑只有 0.035；外觀放大 3.4 倍（2.2 倍時在正常鏡頭距離只剩幾個像素的灰點），演武場正常鏡頭距離下才看得出是羽毛球
  badminton: { radius: 0.035, roughness: 0.75, geometry: createShuttleGeometry, scale: 3.4 },
}
/** 低於這個速度（公尺／秒）視為靜止，羽毛球頭朝下。 */
const REST_SPEED = 0.4
/** 球頭方向追上速度方向的速率（1／秒）：濾掉位置量化造成的抖動。 */
const ORIENT_RATE = 18
const DOWN = new THREE.Vector3(0, -1, 0)
const FORWARD = new THREE.Vector3(0, 0, 1)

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
  /** 每顆羽毛球平滑過的球頭方向（單位向量）。 */
  private heading = Array.from({ length: MAX_BALLS }, () => DOWN.clone())
  private target = new THREE.Vector3()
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
  update(kind: string | null, balls: ReadonlyArray<{ x: number; y: number; z: number }>, dt: number): void {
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
      if (def.geometry) {
        this.orient(i, b, prev, dt)
      } else if (this.prevValid) {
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
      mesh.setMatrixAt(i, this.m.compose(this.pos.set(b.x, b.y, b.z), spin, this.scale.setScalar(def.scale ?? r)))
      // 影子：球越高越淡、越大
      const h = Math.max(0, b.y - r)
      const size = (def.geometry ? r * (def.scale ?? 1) : r) * 1.5 * (1 + h * 0.5)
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

  /**
   * 羽毛球的姿勢：球頭朝向這一幀的位移方向（一階指數平滑），速度低於 REST_SPEED 時朝下；瞬移或沒有上一幀時直接跳到目標方向。
   * 結果寫進 spin[i]（與足球的滾動共用同一個欄位）。
   */
  private orient(i: number, b: { x: number; y: number; z: number }, prev: THREE.Vector3, dt: number): void {
    const dir = this.heading[i]!
    const t = this.target.set(b.x - prev.x, b.y - prev.y, b.z - prev.z)
    const dist = t.length()
    const valid = this.prevValid && !Number.isNaN(prev.x) && dist <= TELEPORT_DISTANCE
    if (valid && dt > 0 && dist > REST_SPEED * dt) t.divideScalar(dist)
    else t.copy(DOWN)
    if (valid && dt > 0) dir.lerp(t, 1 - Math.exp(-ORIENT_RATE * dt))
    else dir.copy(t)
    if (dir.lengthSq() < 1e-8) dir.copy(t) // 正好反向時 lerp 可能經過零向量
    dir.normalize()
    this.spin[i]!.setFromUnitVectors(FORWARD, dir)
  }

  private meshFor(kind: string, def: BallKind): THREE.InstancedMesh {
    let mesh = this.meshes.get(kind)
    if (mesh) return mesh
    if (def.geometry) {
      const geo = this.tracker.track(def.geometry())
      // 雙面：從裙口看得到圓錐內面
      const mat = this.tracker.trackMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: def.roughness, side: THREE.DoubleSide }))
      mesh = this.makeMesh(geo, mat)
      mesh.name = `ball-${kind}`
      this.meshes.set(kind, mesh)
      return mesh
    }
    const tex = this.tracker.track(new THREE.CanvasTexture(def.texture!()))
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
