// 在小沙彌骨架的局部座標編舞：Z 向上，-Y 向前，+X 是左側。
import { readFile, writeFile } from 'node:fs/promises'
import { AnimationClip, Euler, MathUtils, Quaternion, QuaternionKeyframeTrack, VectorKeyframeTrack, Vector3 } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'

const models = new URL('../public/models/', import.meta.url)
const bytes = await readFile(new URL('monk-flash-step.glb', models))
const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
// GLTFLoader 將節點 extras 存在 userData，匯出時沿用原始的繫結姿勢。
scene.getObjectByName('Root').traverse(joint => {
  const matrix = joint.userData.inverseBindMatrix
  if (!Array.isArray(matrix) || matrix.length !== 16 || !matrix.every(Number.isFinite)) {
    throw new Error(`Missing or invalid inverseBindMatrix on ${joint.name}`)
  }
})
const times = Array.from({ length: 52 }, (_, frame) => frame / 60)
const rot = (x, y, z) => new Quaternion().setFromEuler(new Euler(...[x, y, z].map(MathUtils.degToRad), 'ZYX'))

// 每欄是一條角度曲線。腳跟先收，膝蓋帶腳向側前方甩出，再把鞋尖勾回中線。
const leg = [
  // 幀、支撐側移角、支撐屈膝、踢側抬膝、展髖、轉髖、屈膝、鞋尖俯仰
  [0, 0, 0, 0, 0, 0, 0, 0], [8, 13, 18, -9, -13, 0, 18, 0],
  [16, 16, 20, -20, -22, 12, 98, 45], [20, 16, 20, -26, -27, 18, 102, 45],
  [25, 17, 14, -65, -48, 18, 62, 18], [29, 17, 12, -72, -30, -22, 16, -16],
  [32, 17, 12, -72, -30, -22, 16, -16], [37, 15, 18, -43, -26, -8, 80, 28],
  [45, 8, 12, -6, -8, 0, 12, 0], [51, 0, 0, 0, 0, 0, 0, 0],
]
const upper = [
  // 幀、側傾、扭腰、踢側張臂、支撐側張臂、屈肘、頭部回望
  [0, 0, 0, 0, 0, 0, 0], [8, -8, -7, 9, 20, 8, 4],
  [19, -12, 12, 20, 39, 26, -7], [29, -24, 27, 52, 80, 56, -16],
  [33, -23, 25, 61, 85, 68, -24], [39, -10, 8, 35, 58, 39, -17],
  [46, 3, -5, 6, 14, 14, 5], [51, 0, 0, 0, 0, 0, 0],
]
function sample(keys, frame) {
  const i = Math.max(1, keys.findIndex(key => key[0] >= frame))
  const a = keys[i - 1], b = keys[i]
  const t = MathUtils.smoothstep(frame, a[0], b[0])
  return a.slice(1).map((v, col) => MathUtils.lerp(v, b[col + 1], t))
}

function clip(left) {
  const kick = left ? 'L' : 'R', base = left ? 'R' : 'L'
  const tracks = new Map()
  function key(name, value) {
    if (!tracks.has(name)) tracks.set(name, [])
    tracks.get(name).push(...value.toArray())
  }
  const mirror = left ? 1 : -1
  const turn = (x, y, z) => rot(x, y * mirror, z * mirror)
  const bind = name => scene.getObjectByName(name).position
  const shin = bind('Shin_' + base), foot = bind('Foot_' + base)
  for (let f = 0; f < times.length; f++) {
    const [shift, bend, lift, open, swivel, fold, toe] = sample(leg, f)
    const [lean, twist, near, far, elbow, look] = sample(upper, f)
    const thigh = turn(-bend / 2, -shift, 0), knee = rot(bend, 0, 0)
    const ankle = thigh.clone().multiply(knee)
    // 反算骨盆位置並抵銷腳踝旋轉，整隻支撐鞋都固定於初始落點。
    const pelvis = bind('Pelvis').clone().add(shin).add(foot)
      .sub(shin.clone().applyQuaternion(thigh)).sub(foot.clone().applyQuaternion(ankle))
    key('Pelvis.position', pelvis)
    key('Thigh_' + base + '.quaternion', thigh)
    key('Shin_' + base + '.quaternion', knee)
    key('Foot_' + base + '.quaternion', ankle.invert())
    const hip = turn(lift, open, swivel), calf = rot(fold, 0, 0)
    key('Thigh_' + kick + '.quaternion', hip)
    key('Shin_' + kick + '.quaternion', calf)
    key('Foot_' + kick + '.quaternion', hip.clone().multiply(calf).invert().multiply(turn(toe, 0, swivel)))
    key('Chest.quaternion', turn(0, lean, twist))
    key('Head.quaternion', turn(near * .09, -lean * .35, look))
    key('Arm_' + kick + '.quaternion', turn(-near * .42, -near, near * .2))
    key('Arm_' + base + '.quaternion', turn(far * .18, far, -far * .12))
    key('Forearm_' + kick + '.quaternion', turn(-elbow, 0, elbow * .18))
    key('Forearm_' + base + '.quaternion', turn(-elbow * .29, 0, -elbow * .22))
  }
  return new AnimationClip('wanderer_kick_' + (left ? 'left' : 'right'), -1,
    Array.from(tracks, ([name, values]) => name.endsWith('.position')
      ? new VectorKeyframeTrack(name, times, values) : new QuaternionKeyframeTrack(name, times, values)))
}

// GLTFExporter 以瀏覽器的 FileReader 讀取 Blob；Node 的 Blob 提供相同的二進位資料。
globalThis.FileReader = class {
  async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.onloadend() }
}
scene.userData.playback = { loop: false, fps: 60 }
const glb = await new GLTFExporter().parseAsync(scene, { binary: true, animations: [clip(true), clip(false)] })
await writeFile(new URL('monk-wanderer-kick.glb', models), new Uint8Array(glb))
