import * as THREE from 'three'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { ResourceTracker } from './ResourceTracker'

export const FLASH_STEPS = ['flash_step_left', 'flash_step_right'] as const
export const WANDERER_KICKS = ['wanderer_kick_left', 'wanderer_kick_right'] as const
const motions = ['jump', ...FLASH_STEPS, ...WANDERER_KICKS, 'bear_shake_start', 'bear_shake_loop', 'bear_shake_end'] as const
export type MonkMotion = typeof motions[number]

// 索引與 build-avatar.mjs 的 _BIND 屬性一致。手掌和袖子共用前臂骨，繫結姿勢不同。
const bones = ['Pelvis', 'Chest', 'Head', 'Thigh_L', 'Shin_L', 'Foot_L', 'Arm_L', 'Forearm_L', 'Forearm_L',
  'Thigh_R', 'Shin_R', 'Foot_R', 'Arm_R', 'Forearm_R', 'Forearm_R'] as const

function bindOffset(index: number) {
  const side = index < 9 ? 1 : -1
  const slot = (index - 3) % 6
  if (slot === 5) return new THREE.Matrix4().makeTranslation(side * .217, -.161, -.151)
  if (slot !== 3 && slot !== 4) return new THREE.Matrix4()
  const rotation = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(-side * .11, -.1, .17).normalize(), new THREE.Vector3(side * .38, -1, .18).normalize(),
  )
  return new THREE.Matrix4().makeTranslation(side * .183, .512, .015)
    .multiply(new THREE.Matrix4().makeRotationFromQuaternion(rotation))
    .multiply(new THREE.Matrix4().makeTranslation(-side * .09, -.55, -.08))
}

export function disposeMotionGltf(asset: GLTF): void {
  const tracker = new ResourceTracker()
  asset.scene.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    if (o instanceof THREE.SkinnedMesh) tracker.track(o.skeleton)
    tracker.track(o.geometry)
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) tracker.trackMaterial(m)
  })
  tracker.dispose()
}

type MotionClip = { first: number; lateral: number[]; hatFirst?: number }
export interface MonkPoses {
  texture: THREE.DataTexture
  clips: Map<MonkMotion, MotionClip>
}

// 戴斗笠時把雙手收在帽沿下。只調上臂，前臂、手掌與手持工具沿同一條骨鏈移動。
function bearShakeWithHat(clip: THREE.AnimationClip) {
  const adapted = clip.clone()
  const identity = new THREE.Quaternion()
  const rotation = new THREE.Quaternion()
  for (const track of adapted.tracks) {
    if (track.name !== 'Arm_L.quaternion' && track.name !== 'Arm_R.quaternion') continue
    for (let i = 0; i < track.values.length; i += 4) {
      rotation.fromArray(track.values, i).slerp(identity, 0.72).toArray(track.values, i)
    }
  }
  return adapted
}

/** 把新載入的片段接在既有列之後，保留已可用的姿勢和列索引。 */
export function bakeMonkMotion([first, ...others]: [GLTF, ...GLTF[]], previous?: MonkPoses): MonkPoses {
  const mesh = first.scene.getObjectByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh
  const binds = bones.map((name, index) => {
    const bone = mesh.skeleton.getBoneByName(name)!
    return mesh.skeleton.boneInverses[mesh.skeleton.bones.indexOf(bone)]!.clone().multiply(bindOffset(index))
  })
  const rows: number[] = []
  const clips = new Map(previous?.clips)
  const previousRows = previous?.texture.image.height ?? 0
  const matrix = new THREE.Matrix4()
  const rootPosition = new THREE.Vector3()
  for (const gltf of [first, ...others]) {
    const scene = gltf.scene
    const root = scene.getObjectByName('Root')!
    const joints = bones.map(name => scene.getObjectByName(name)!)
    const mixer = new THREE.AnimationMixer(scene)
    function sample(clip: THREE.AnimationClip, name: MonkMotion) {
      const blendStart = name !== 'bear_shake_loop' && name !== 'bear_shake_end'
      const blendEnd = name !== 'bear_shake_loop' && name !== 'bear_shake_start'
      const last = Math.round(clip.duration * 60)
      const lateral: number[] = []
      const first = previousRows + rows.length / (16 * bones.length)
      const action = mixer.clipAction(clip).setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
      action.play()
      for (let f = 0; f <= last; f++) {
        mixer.setTime(Math.min(clip.duration, f / 60))
        scene.updateMatrixWorld(true)
        const x = root.getWorldPosition(rootPosition).x
        lateral.push(x)
        const blend = Math.min(1, blendStart ? f / 3 : 1, blendEnd ? (last - f) / 3 : 1)
        for (const [i, bone] of joints.entries()) {
          matrix.multiplyMatrices(bone.matrixWorld, binds[i]!)
          // 側移由角色移動器套用，跳躍的垂直位移保留在骨架。
          matrix.elements[12] -= x
          matrix.elements.forEach((value, i) => rows.push(THREE.MathUtils.lerp(i % 5 === 0 ? 1 : 0, value, blend)))
        }
      }
      mixer.stopAllAction()
      return { first, lateral }
    }
    for (const name of motions) {
      const clip = THREE.AnimationClip.findByName(gltf.animations, name)
      if (!clip) continue
      const sampled: MotionClip = sample(clip, name)
      if (name.startsWith('bear_shake_')) sampled.hatFirst = sample(bearShakeWithHat(clip), name).first
      clips.set(name, sampled)
    }
    mixer.uncacheRoot(scene)
  }
  const width = bones.length * 4
  const offset = previousRows * width * 4
  const data = new Float32Array(Math.max(width * 4, offset + rows.length))
  if (previous) data.set(previous.texture.image.data as Float32Array)
  data.set(rows, offset)
  const texture = new THREE.DataTexture(data, width, data.length / (width * 4), THREE.RGBAFormat, THREE.FloatType)
  texture.needsUpdate = true
  return { texture, clips }
}

export function lateralAt(poses: MonkPoses, name: MonkMotion, progress: number): number {
  const samples = poses.clips.get(name)!.lateral
  const frame = THREE.MathUtils.clamp(progress, 0, 1) * (samples.length - 1)
  const lo = Math.floor(frame)
  return THREE.MathUtils.lerp(samples[lo]!, samples[Math.min(lo + 1, samples.length - 1)]!, frame - lo)
}

export function patchMonkMotion(material: THREE.Material, palette: THREE.IUniform<THREE.DataTexture | null>) {
  const previous = material.onBeforeCompile.bind(material)
  const key = material.customProgramCacheKey()
  material.customProgramCacheKey = () => key + '-monk-motion'
  material.onBeforeCompile = (shader, renderer) => {
    previous(shader, renderer)
    shader.uniforms.monkPalette = palette
    shader.vertexShader = `
      uniform highp sampler2D monkPalette;
      attribute vec3 monkBind;
      attribute float monkRow;
      mat4 monkJoint(float joint) {
        ivec2 p = ivec2(int(joint) * 4, int(monkRow) - 1);
        return mat4(texelFetch(monkPalette,p,0), texelFetch(monkPalette,p+ivec2(1,0),0),
                    texelFetch(monkPalette,p+ivec2(2,0),0), texelFetch(monkPalette,p+ivec2(3,0),0));
      }
    ` + shader.vertexShader.replace('void main() {', `void main() {
      mat4 monkPose = mat4(1.0);
      if (monkRow > 0.0) {
        monkPose = monkJoint(monkBind.x);
        if (monkBind.z > 0.0) monkPose = (1.0-monkBind.z)*monkPose + monkBind.z*monkJoint(monkBind.y);
      }`)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = mat3(monkPose) * objectNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = (monkPose * vec4(transformed, 1.)).xyz;')
  }
}
