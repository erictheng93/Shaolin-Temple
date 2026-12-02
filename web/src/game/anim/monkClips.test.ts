import { readFileSync } from 'node:fs'
import { AnimationMixer, LoopOnce, Matrix4, type Mesh, Vector3 } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { expect, it } from 'vitest'
import { bakeMonkMotion, lateralAt, type MonkMotion } from '../render/monkMotion'

async function loadMotion(file: string) {
  const bytes = readFileSync(new URL(`../../../public/models/${file}.glb`, import.meta.url))
  return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
}

it.each(['monk-flash-step', 'monk-wanderer-kick', 'monk-bear-shake'])('%s 只攜帶骨架與動畫', async file => {
  const { parser } = await loadMotion(file)
  expect(parser.json.meshes).toBeUndefined()
  expect(parser.json.skins).toBeUndefined()
  expect(parser.json.materials).toBeUndefined()
})

it('骨骼片段以 60 FPS 播放，閃身時支撐腳著地，跳躍後回到原位', async () => {
  const gltf = await loadMotion('monk-flash-step')
  const { scene, animations } = gltf
  const poses = bakeMonkMotion([gltf])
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
  const { clips, texture } = bakeMonkMotion([kick, bear])
  expect([...clips.keys()]).toEqual(['wanderer_kick_left', 'wanderer_kick_right', 'bear_shake_start', 'bear_shake_loop', 'bear_shake_end'])
  const palm = (name: MonkMotion, last: boolean, hat: boolean) => {
    const clip = clips.get(name)!
    const row = (hat ? clip.hatFirst! : clip.first) + (last ? clip.lateral.length - 1 : 0)
    return new Matrix4().fromArray(texture.image.data as Float32Array, row * texture.image.width * 4 + 14 * 16)
  }
  const rest = new Matrix4()
  for (const hat of [false, true]) {
    expect(palm('bear_shake_start', false, hat)).toEqual(rest)
    expect(palm('bear_shake_end', true, hat)).toEqual(rest)
    for (const [a, b] of [['bear_shake_start', 'bear_shake_loop'], ['bear_shake_loop', 'bear_shake_end']] as const) {
      const seam = palm(a, true, hat)
      expect(seam).not.toEqual(rest)
      const next = palm(b, false, hat)
      seam.elements.forEach((v, i) => expect(v).toBeCloseTo(next.elements[i]!, 5))
    }
  }
  texture.dispose()
})

it('追加舞蹈時保留已啟用的跳躍與閃身姿勢列', async () => {
  const base = bakeMonkMotion([await loadMotion('monk-flash-step')])
  const full = bakeMonkMotion([await loadMotion('monk-bear-shake')], base)
  expect([...full.clips.keys()]).toEqual([...base.clips.keys(), 'bear_shake_start', 'bear_shake_loop', 'bear_shake_end'])
  const data = base.texture.image.data as Float32Array
  expect((full.texture.image.data as Float32Array).subarray(0, data.length)).toEqual(data)
  for (const [name, clip] of base.clips) expect(full.clips.get(name)).toBe(clip)
  base.texture.dispose()
  full.texture.dispose()
})

it('戴斗笠跳狗熊哆嗦毛時，近遠模型的雙手與袖子每一幀都在帽沿平面下', async () => {
  const { clips, texture } = bakeMonkMotion([await loadMotion('monk-bear-shake')])
  for (const model of ['monk', 'monk-lod']) {
    const { scene } = await loadMotion(model)
    const arms = []
    let brim = Infinity
    // 帽沿向後傾 0.16 弧度，將頂點投影到帽沿法線上比較高度。
    const normal = new Vector3(0, Math.cos(.16), -Math.sin(.16))
    for (const name of ['body', 'skin']) {
      const mesh = scene.getObjectByName(name) as Mesh
      const geo = mesh.geometry
      const pos = geo.getAttribute('position'), bind = geo.getAttribute('_bind')
      for (let i = 0; i < pos.count; i++) {
        const point = new Vector3().fromBufferAttribute(pos, i)
        if (name === 'skin' && geo.getAttribute('_part').getX(i) === 1) brim = Math.min(brim, point.dot(normal))
        if ([6, 7, 8, 12, 13, 14].includes(bind.getX(i))) {
          arms.push({ point, a: bind.getX(i), b: bind.getY(i), w: bind.getZ(i) })
        }
      }
    }
    expect(arms.length).toBeGreaterThan(0)
    expect(brim).toBeLessThan(1)
    for (const clip of clips.values()) {
      const headInverse = new Matrix4()
      let clearance = Infinity
      for (let frame = 0; frame < clip.lateral.length; frame++) {
        const row = clip.hatFirst! + frame
        const matrices = Array.from({ length: 15 }, (_, bone) =>
          new Matrix4().fromArray(texture.image.data as Float32Array, (row * texture.image.width * 4) + bone * 16))
        headInverse.copy(matrices[2]!).invert()
        const v = new Vector3(), v2 = new Vector3()
        for (const { point, a, b, w } of arms) {
          v.copy(point).applyMatrix4(matrices[a]!).lerp(v2.copy(point).applyMatrix4(matrices[b]!), w).applyMatrix4(headInverse)
          clearance = Math.min(clearance, brim - v.dot(normal))
        }
      }
      expect(clearance).toBeGreaterThan(.005)
    }
  }
  texture.dispose()
})
