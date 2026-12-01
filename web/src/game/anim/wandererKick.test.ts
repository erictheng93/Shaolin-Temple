import { readFileSync } from 'node:fs'
import { AnimationMixer, LoopOnce, Quaternion, Vector3 } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { expect, it } from 'vitest'

it('浪子踢球左右鏡像、收腿後畫弧，支撐腳在取樣幀之間也保持接地', async () => {
  const file = new URL('../../../public/models/monk-wanderer-kick.glb', import.meta.url)
  const { animations, scene } = await new GLTFLoader().parseAsync(Uint8Array.from(readFileSync(file)).buffer, '')
  expect(animations.map(a => a.name)).toEqual(['wanderer_kick_left', 'wanderer_kick_right'])
  const mixer = new AnimationMixer(scene)
  const arc: Vector3[] = []
  for (const clip of animations) {
    const left = clip.name.endsWith('left')
    const planted = scene.getObjectByName(left ? 'Foot_R' : 'Foot_L')!
    const kicking = scene.getObjectByName(left ? 'Foot_L' : 'Foot_R')!
    const start = planted.getWorldPosition(new Vector3())
    const flat = planted.getWorldQuaternion(new Quaternion())
    expect(clip.duration).toBeCloseTo(0.85)
    for (const track of clip.tracks) {
      expect(track.times).toHaveLength(52)
      track.times.forEach((t, i) => expect(t).toBeCloseTo(i / 60))
    }
    const action = mixer.clipAction(clip).setLoop(LoopOnce, 1)
    action.clampWhenFinished = true
    action.play()
    for (let i = 0; i <= 102; i++) {
      mixer.update(i === 0 ? 0 : 1 / 120)
      expect(planted.getWorldPosition(new Vector3()).distanceTo(start)).toBeLessThan(0.0001)
      expect(planted.getWorldQuaternion(new Quaternion()).angleTo(flat)).toBeLessThan(0.001)
      const foot = kicking.getWorldPosition(new Vector3())
      if (!left) foot.x *= -1
      if (left) arc.push(foot)
      else expect(foot.distanceTo(arc[i]!)).toBeLessThan(0.00001)
    }
    mixer.update(.1)
    expect(action.isRunning()).toBe(false)
    mixer.stopAllAction()
  }
  expect(arc[32]!.z).toBeLessThan(arc[0]!.z - .06)
  expect(arc[50]!.x).toBeGreaterThan(arc[0]!.x + .07)
  expect(arc[58]!.x).toBeLessThan(arc[0]!.x)
  expect(arc[58]!.z).toBeGreaterThan(arc[0]!.z + .2)
  expect(arc[64]!.distanceTo(arc[58]!)).toBeLessThan(.00001)
  expect(arc[102]!.distanceTo(arc[0]!)).toBeLessThan(.00001)
})
