import { readFileSync } from 'node:fs'
import { AnimationMixer, LoopOnce, Matrix4, Vector3 } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { expect, it } from 'vitest'
import { bakeMonkMotion, lateralAt, type MonkMotion } from '../render/monkMotion'

async function loadMotion(file: string) {
  const bytes = readFileSync(new URL(`../../../public/models/${file}.glb`, import.meta.url))
  return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
}

it('骨骼片段以 60 FPS 播放，閃身時支撐腳著地，跳躍後回到原位', async () => {
  const gltf = await loadMotion('monk-flash-step')
  const { scene, animations } = gltf
  const poses = bakeMonkMotion(gltf)
  expect(lateralAt(poses, 'flash_step_left', 1)).toBeCloseTo(1.23)
  expect(lateralAt(poses, 'flash_step_right', 1)).toBeCloseTo(-1.23)
  expect(animations.map(clip => clip.name).sort()).toEqual(['flash_step_left', 'flash_step_right', 'jump'])
  const mixer = new AnimationMixer(scene)
  const position = (name: string) => scene.getObjectByName(name)!.getWorldPosition(new Vector3())
  for (const clip of animations) {
    const jump = clip.name === 'jump'
    const last = jump ? 39 : 36
    expect(clip.duration).toBeCloseTo(last / 60)
    const rootTrack = clip.tracks.find(track => track.name === 'Root.position')!
    expect(rootTrack.times.length).toBe(last + 1)
    rootTrack.times.forEach((time, i) => expect(time).toBeCloseTo(i / 60))
    const action = mixer.clipAction(clip).setLoop(LoopOnce, 1)
    action.clampWhenFinished = true
    action.reset().play()
    const left = clip.name === 'flash_step_left'
    const support = left ? 'Foot_R' : 'Foot_L'
    const lead = left ? 'Foot_L' : 'Foot_R'
    mixer.update(0)
    const start = position(support)
    let planted = new Vector3()
    let peak = 0
    for (let f = 1; f <= last * 2; f++) {
      mixer.update(1 / 120)
      peak = Math.max(peak, position('Root').y)
      // 角色實際繪製用的第 5 號是左腳；網格由各玩家的位置承擔側移，骨架保留跳高。
      if (f === 32) {
        const row = poses.clips.get(jump ? 'jump' : left ? 'flash_step_left' : 'flash_step_right')!.first + f / 2
        const data = poses.texture.image
        const foot = new Vector3(.078, .06, .035).applyMatrix4(
          new Matrix4().fromArray(data.data as Float32Array, row * data.width * 4 + 5 * 16),
        )
        foot.x += position('Root').x
        expect(foot.distanceTo(position('Foot_L'))).toBeLessThan(.00001)
      }
      if (!jump && f <= 26) expect(position(support).distanceTo(start)).toBeLessThan(f % 2 ? 0.003 : 0.00001)
      if (f === 46) planted = position(lead)
      if (!jump && f >= 46) expect(position(lead).distanceTo(planted)).toBeLessThan(f % 2 ? 0.003 : 0.00001)
    }
    expect(position('Root').x).toBeCloseTo(jump ? 0 : left ? 1.23 : -1.23)
    expect(position('Root').y).toBeCloseTo(0)
    if (jump) expect(peak).toBeCloseTo(0.45)
    mixer.stopAllAction()
  }
  poses.texture.dispose()
})

it('兩個舞蹈 GLB 可單獨合併取樣，狗熊哆嗦毛只在整支舞的起訖回到合十', async () => {
  const [kick, bear] = await Promise.all([loadMotion('monk-wanderer-kick'), loadMotion('monk-bear-shake')])
  const { clips, texture } = bakeMonkMotion(kick, bear)
  expect([...clips.keys()]).toEqual(['wanderer_kick_left', 'wanderer_kick_right', 'bear_shake_start', 'bear_shake_loop', 'bear_shake_end'])
  const palm = (name: MonkMotion, last = false) => {
    const clip = clips.get(name)!
    const row = clip.first + (last ? clip.lateral.length - 1 : 0)
    return new Matrix4().fromArray(texture.image.data as Float32Array, row * texture.image.width * 4 + 14 * 16)
  }
  const rest = new Matrix4()
  expect(palm('bear_shake_start')).toEqual(rest)
  expect(palm('bear_shake_end', true)).toEqual(rest)
  for (const [a, b] of [['bear_shake_start', 'bear_shake_loop'], ['bear_shake_loop', 'bear_shake_end']] as const) {
    const seam = palm(a, true)
    expect(seam).not.toEqual(rest)
    seam.elements.forEach((v, i) => expect(v).toBeCloseTo(palm(b).elements[i]!, 5))
  }
  texture.dispose()
})
