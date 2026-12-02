import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { AvatarRig } from './AvatarFactory'
import type { ResourceTracker } from './ResourceTracker'
import { FLASH_STEPS, WANDERER_KICKS } from './monkMotion'

const broomClips = new Set<string | null>([null, 'sweep', 'jump', ...FLASH_STEPS, ...WANDERER_KICKS, 'bear_shake'])

export function canHoldBroom(clip: string | null): boolean {
  return broomClips.has(clip)
}

export const TOOL_SHED_ENTRANCE = { x: 18.3, z: 9.5 }

function paint(g: THREE.BufferGeometry, tint: number): THREE.BufferGeometry {
  const c = new THREE.Color(tint)
  const colors = new THREE.Float32BufferAttribute(new Float32Array(g.getAttribute('position').count * 3), 3)
  for (let i = 0; i < colors.count; i++) colors.setXYZ(i, c.r, c.g, c.b)
  return g.setAttribute('color', colors)
}

function join(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const geometry = mergeGeometries(parts)!
  for (const part of parts) part.dispose()
  return geometry
}

/** 握點為原點，竹柄朝上、扇狀棕櫚刷頭朝下。工具架與手持共用。 */
export function createBroomGeometry(): THREE.BufferGeometry {
  const parts = [paint(new THREE.CylinderGeometry(0.014, 0.019, 0.83, 8).translate(0, 0.005, 0), 0xb6925a)]
  for (let i = -5; i <= 5; i++) {
    const tuft = new THREE.CylinderGeometry(0.015, 0.032, 0.32, 6)
    tuft.scale(1, 1, 0.7).translate(0, -0.16, 0).rotateZ(i * 0.083).translate(i * 0.007, -0.36, 0)
    parts.push(paint(tuft, [0xb99254, 0xcba567, 0xa57c44][(i + 5) % 3]!))
  }
  for (const [y, radius] of [[-0.39, 0.065], [-0.43, 0.079]] as const) {
    parts.push(paint(new THREE.CylinderGeometry(radius, radius, 0.021, 12).scale(1, 1, 0.45).translate(0, y, 0), 0x754d32))
  }
  return join(parts)
}

/** 木板背牆、竹掃帚架、雙坡筒瓦屋頂。面西靠東牆，石基整塊都在行走邊界外。 */
export function createToolShed(tracker: ResourceTracker, signTexture?: THREE.Texture): THREE.Group {
  const root = new THREE.Group()
  root.name = 'tool-shed'
  root.position.set(20.55, 0, TOOL_SHED_ENTRANCE.z)
  root.rotation.y = -Math.PI / 2
  const parts: THREE.BufferGeometry[] = []
  function box(x: number, y: number, z: number, w: number, h: number, d: number, color: number, slope = 0) {
    parts.push(paint(new THREE.BoxGeometry(w, h, d).rotateX(slope).translate(x, y, z), color))
  }
  box(0, 0.09, 0, 3.1, 0.18, 2.2, 0x8b8679)
  for (const x of [-1.38, 1.38]) {
    for (const z of [-0.91, 0.91]) {
      box(x, 0.25, z, 0.23, 0.16, 0.23, 0x817b6e)
      box(x, 1.29, z, 0.16, 2.04, 0.16, 0x79503a)
    }
    box(x, 0.69, 0, 0.15, 1.02, 1.83, 0xa68468)
    box(x, 1.22, 0, 0.21, 0.09, 1.92, 0x634734)
  }
  for (let i = 0; i < 14; i++) {
    box((i - 6.5) * 0.207, 1.17, -0.92, 0.202, 1.98, 0.12, [0x816046, 0x8b6649, 0x79583e][i % 3]!)
  }
  box(0, 2.19, 0.91, 3.1, 0.23, 0.17, 0x674633)
  box(0, 1.16, -0.70, 2.60, 0.09, 0.13, 0x533c2e)
  for (const x of [-0.69, 0.04, 0.77]) {
    parts.push(createBroomGeometry().scale(1.42, 1.42, 1.42).rotateZ(0.14).rotateX(-0.13).translate(x, 1.14, -0.55))
  }
  const pitch = 0.34
  for (const side of [-1, 1]) {
    const roofZ = side * 0.685
    box(0, 2.53, roofZ, 3.65, 0.10, 1.46, 0x45494a, side * pitch)
    for (let i = -10; i <= 10; i++) {
      const tile = new THREE.CylinderGeometry(0.068, 0.076, 1.46, 8)
      tile.rotateX(Math.PI / 2 + side * pitch).translate(i * 0.177, 2.60, roofZ)
      parts.push(paint(tile, [0x62676a, 0x555b5c, 0x686967][(i + 10) % 3]!))
    }
  }
  parts.push(paint(new THREE.CylinderGeometry(0.107, 0.107, 3.76, 12).rotateZ(Math.PI / 2).translate(0, 2.89, 0), 0x525758))

  const building = new THREE.Mesh(tracker.track(join(parts)), tracker.trackMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93 })))
  building.castShadow = building.receiveShadow = true
  root.add(building)
  if (signTexture) {
    const plaque = new THREE.Mesh(tracker.track(new THREE.PlaneGeometry(1.47, 0.31)), tracker.trackMaterial(new THREE.MeshStandardMaterial({ map: signTexture, roughness: 0.82 })))
    plaque.position.set(0, 2.16, 1.007)
    root.add(plaque)
  }
  return root
}

/** 一個週期為刷過地面再提起收回；三次後回到持握姿勢。 */
export function poseHeldBroom(rig: AvatarRig, progress: number): void {
  const phase = progress * Math.PI * 6
  const enter = Math.min(1, progress * 24, (1 - progress) * 24)
  rig.pivot.rotation.x = enter * (0.15 + 0.06 * Math.sin(phase))
  rig.pivot.rotation.y = enter * 0.44 * Math.sin(phase)
  rig.propAngle = enter * Math.sin(phase)
}
