import { InstancedMesh } from 'three'
import { afterEach, expect, it, vi } from 'vitest'
import { TREES } from '../world/layout'
import { createCourtyardLeaves, createLeafGeometry } from './courtyardLeaves'

afterEach(() => vi.restoreAllMocks())

it('落葉停留後回到樹上，掃地期間保留，取消或掃完時解除鎖定', () => {
  vi.spyOn(Math, 'random').mockReturnValue(.5)
  const mesh = new InstancedMesh(createLeafGeometry(), undefined, 2)
  const field = createCourtyardLeaves(mesh)
  const tree = TREES[1]!
  const length = Math.hypot(tree.x, tree.z)
  const x = tree.x - tree.x / length * 1.95
  const z = tree.z - tree.z / length * 1.95
  expect(field.beginSweep(0, 0)).toBeNull()
  expect(field.beginSweep(x, z)).toBeTruthy()
  for (let i = 0; i < 40; i++) field.update(1)
  expect(field.nearest(x, z)).toBeTruthy()
  field.cancelSweep()
  for (let i = 0; i < 15; i++) field.update(1)
  expect(field.nearest(x, z)).toBeNull()
  for (let i = 0; i < 6; i++) field.update(1)
  expect(field.beginSweep(x, z)).toBeTruthy()
  field.finishSweep()
  expect(field.nearest(x, z)).toBeNull()
})
