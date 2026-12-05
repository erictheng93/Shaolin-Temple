import * as THREE from 'three'
import type { ResourceTracker } from './ResourceTracker'

/** 雨絲循環落下的方塊（公尺，跟著鏡頭）：水平 30×30、高 20。 */
const BOX = new THREE.Vector3(30, 20, 30)
/** 落下速度（公尺／秒）與風吹的水平速度（斜落）。 */
const FALL_SPEED = 14
const WIND = new THREE.Vector2(2.2, 0.9)
/** 一條雨絲的長度（沿落下方向）。 */
const STREAK = 0.75
/** 最多的雨絲數（高畫質的上限），幾何一次建好，數量以 drawRange 控制。 */
const MAX_DROPS = 1800
const BASE_COLOR = new THREE.Color('#c4ccd6')
const VELOCITY = new THREE.Vector3(WIND.x, -FALL_SPEED, WIND.y)

/** 取模到 [0, size)（負數也是）。 */
export function wrap(v: number, size: number): number {
  return ((v % size) + size) % size
}

/**
 * 暴雨的雨絲（動態物件，GameCore 擁有）：一個 LineSegments、一個 draw call，沒雨時從場景移除（0 個）。
 * 每條雨絲的位置由頂點著色器以落下位移的 uniform（CPU 依時間逐軸對方塊取模）算出，在跟著鏡頭的方塊裡循環（以世界座標取模，鏡頭移動時雨不跟著走，
 * 方塊邊界在鏡頭四周、被霧與距離遮住）；CPU 每幀只更新位移與鏡頭位置。只在戶外場景使用。
 * 數量 = cap × level：cap 依畫質（省電 400／標準 900／高 1800，動態畫質降級時減半），由 GameCore 決定。
 * 自己的材質，不與接收烘焙光照的材質共用。
 */
export class Rain {
  private readonly mesh: THREE.LineSegments
  private readonly material: THREE.ShaderMaterial
  private parent: THREE.Object3D
  private count = 0

  constructor(parent: THREE.Object3D, tracker: ResourceTracker) {
    this.parent = parent
    // 每條雨絲兩個頂點：seed（方塊內的隨機起點 0～1）與 end（0 頂端、1 底端）
    const seeds = new Float32Array(MAX_DROPS * 2 * 3)
    const ends = new Float32Array(MAX_DROPS * 2)
    for (let i = 0; i < MAX_DROPS; i++) {
      const x = Math.random()
      const y = Math.random()
      const z = Math.random()
      for (let k = 0; k < 2; k++) {
        seeds.set([x, y, z], (i * 2 + k) * 3)
        ends[i * 2 + k] = k
      }
    }
    const geo = tracker.track(new THREE.BufferGeometry())
    // position 只是佔位（three 需要它決定頂點數）；實際位置在著色器裡算
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_DROPS * 2 * 3), 3))
    geo.setAttribute('seed', new THREE.BufferAttribute(seeds, 3))
    geo.setAttribute('end', new THREE.BufferAttribute(ends, 1))
    geo.setDrawRange(0, 0)
    this.material = tracker.trackMaterial(
      new THREE.ShaderMaterial({
        uniforms: {
          offset: { value: new THREE.Vector3() },
          eye: { value: new THREE.Vector3() },
          box: { value: BOX.clone() },
          velocity: { value: VELOCITY.clone() },
          streak: { value: STREAK },
          color: { value: BASE_COLOR.clone() },
          opacity: { value: 0.5 },
        },
        vertexShader: /* glsl */ `
          attribute vec3 seed;
          attribute float end;
          uniform vec3 offset;
          uniform vec3 eye;
          uniform vec3 box;
          uniform vec3 velocity;
          uniform float streak;
          varying float vEnd;
          varying float vFade;
          void main() {
            vEnd = end;
            // 世界座標裡的雨滴頭：起點加上落下的位移（CPU 已對方塊取模），再以鏡頭為中心的方塊取模
            vec3 head = seed * box + offset;
            vec3 corner = eye - box * 0.5;
            vec3 p = corner + mod(head - corner, box);
            // 底端是雨滴頭，頂端沿速度反方向拉出一條
            p -= normalize(velocity) * streak * (1.0 - end);
            // 方塊邊緣淡出，看不到雨絲突然出現或消失
            vec3 d = abs(p - eye) / (box * 0.5);
            vFade = 1.0 - smoothstep(0.75, 1.0, max(max(d.x, d.z), d.y));
            gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 color;
          uniform float opacity;
          varying float vEnd;
          varying float vFade;
          void main() {
            gl_FragColor = vec4(color, opacity * vEnd * vFade);
            #include <colorspace_fragment>
          }`,
        transparent: true,
        depthWrite: false,
      }),
    )
    this.mesh = new THREE.LineSegments(geo, this.material)
    this.mesh.name = 'rain'
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 3
  }

  /** 暴雨強度 0～1 與目前畫質的上限：數量 = cap × level；level 0 時移出場景。 */
  setLevel(level: number, cap: number): void {
    const count = Math.max(0, Math.min(MAX_DROPS, Math.round(cap * Math.min(1, level))))
    if (count === this.count) return
    this.count = count
    this.mesh.geometry.setDrawRange(0, count * 2)
    if (count > 0 && !this.mesh.parent) this.parent.add(this.mesh)
    else if (count === 0) this.mesh.removeFromParent()
  }

  /** 雨絲的亮度倍率（夜裡跟著夜色的曝光變暗）。 */
  setBrightness(b: number): void {
    this.material.uniforms.color!.value.copy(BASE_COLOR).multiplyScalar(b)
  }

  /** 有雨時是否在場景裡（測試與效能面板用）。 */
  get active(): boolean {
    return this.count > 0
  }

  /** 每幀更新時間（秒）與鏡頭位置。沒雨時不做事。 */
  update(timeSec: number, camera: THREE.Camera): void {
    if (this.count === 0) return
    const u = this.material.uniforms
    // 落下的位移在 JS（雙精度）裡逐軸對方塊取模再傳進去：著色器的 float 不會因時間變大而失準，
    // 也不會像「時間取模」那樣在週期接回時因斜吹的位移不是方塊的整數倍而整片橫移一下
    const o = u.offset!.value as THREE.Vector3
    o.set(wrap(VELOCITY.x * timeSec, BOX.x), wrap(VELOCITY.y * timeSec, BOX.y), wrap(VELOCITY.z * timeSec, BOX.z))
    u.eye!.value.copy(camera.position)
  }

  /** 移出場景；GPU 資源由建構時的 tracker 釋放。 */
  dispose(): void {
    this.mesh.removeFromParent()
  }
}
