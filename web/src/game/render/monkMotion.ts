import * as THREE from 'three'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'

export const FLASH_STEPS = ['flash_step_left', 'flash_step_right'] as const
export type MonkMotion = 'jump' | typeof FLASH_STEPS[number]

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

/** 右手掌（第 14 號）從角色模型到 GLB 骨架繫結姿勢的修正，骨骼舞蹈模型掛球拍時共用。 */
export const RIGHT_PALM_BIND = bindOffset(14)

/** 進場時從 GLB 取樣一次。每位玩家每幀只需提供姿勢的列索引。 */
export function bakeMonkMotion(gltf: GLTF) {
  const scene = gltf.scene
  scene.updateMatrixWorld(true)
  const mesh = scene.getObjectByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh
  const root = scene.getObjectByName('Root')!
  const joints = bones.map((name, index) => {
    const bone = mesh.skeleton.getBoneByName(name)!
    const inverse = mesh.skeleton.boneInverses[mesh.skeleton.bones.indexOf(bone)]!
    return { bone, bind: inverse.clone().multiply(bindOffset(index)) }
  })
  const mixer = new THREE.AnimationMixer(scene)
  const rows: number[] = []
  const clips = new Map<MonkMotion, { first: number; lateral: number[] }>()
  const matrix = new THREE.Matrix4()
  const rootPosition = new THREE.Vector3()
  for (const name of ['jump', ...FLASH_STEPS] as const) {
    const clip = THREE.AnimationClip.findByName(gltf.animations, name)
    if (!clip) throw new Error(`缺少角色動畫 ${name}`)
    const last = Math.round(clip.duration * 60)
    const lateral: number[] = []
    clips.set(name, { first: rows.length / (16 * joints.length), lateral })
    const action = mixer.clipAction(clip).setLoop(THREE.LoopOnce, 1)
    action.clampWhenFinished = true
    action.play()
    for (let f = 0; f <= last; f++) {
      mixer.setTime(Math.min(clip.duration, f / 60))
      scene.updateMatrixWorld(true)
      const x = root.getWorldPosition(rootPosition).x
      lateral.push(x)
      for (const { bone, bind } of joints) {
        matrix.multiplyMatrices(bone.matrixWorld, bind)
        // 側移由角色移動器套用，跳躍的垂直位移保留在骨架。
        matrix.elements[12] -= x
        // 起訖各三幀由合十姿勢過渡，手臂不會瞬間切換位置。
        const blend = Math.min(1, f / 3, (last - f) / 3)
        matrix.elements.forEach((value, i) => rows.push(THREE.MathUtils.lerp(i % 5 === 0 ? 1 : 0, value, blend)))
      }
    }
    mixer.stopAllAction()
  }
  mixer.uncacheRoot(scene)
  const width = bones.length * 4
  const texture = new THREE.DataTexture(new Float32Array(rows), width, rows.length / (width * 4), THREE.RGBAFormat, THREE.FloatType)
  texture.needsUpdate = true
  return { texture, clips }
}

export type MonkPoses = ReturnType<typeof bakeMonkMotion>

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
