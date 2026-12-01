import { expect, it } from 'vitest'
import * as THREE from 'three'
import { WORLD_BOUNDS } from '../world/layout'
import type { AvatarRig } from './AvatarFactory'
import { ResourceTracker } from './ResourceTracker'
import { createToolShed, poseHeldBroom, TOOL_SHED_ENTRANCE } from './toolShed'

it('keeps the timber frame outside the walking area and the entrance within reach', () => {
  const resources = new ResourceTracker()
  const shed = createToolShed(resources)
  const bounds = new THREE.Box3().setFromObject(shed)
  expect(bounds.min.x).toBeGreaterThan(WORLD_BOUNDS.maxX)
  expect(TOOL_SHED_ENTRANCE.x).toBeLessThan(WORLD_BOUNDS.maxX)
  expect(bounds.min.x - TOOL_SHED_ENTRANCE.x).toBeLessThan(1.5)
  expect(TOOL_SHED_ENTRANCE.z).toBeGreaterThan(bounds.min.z)
  expect(TOOL_SHED_ENTRANCE.z).toBeLessThan(bounds.max.z)
  resources.dispose()
})

it('turns the monk with each of three broom strokes and returns to rest', () => {
  const rig = { pivot: new THREE.Group(), propAngle: 0 } as AvatarRig
  for (let stroke = 0; stroke < 3; stroke++) {
    poseHeldBroom(rig, (stroke + 0.25) / 3)
    expect(rig.pivot.rotation.y).toBeGreaterThan(0.4)
    expect(rig.propAngle).toBeGreaterThan(0.9)
    poseHeldBroom(rig, (stroke + 0.75) / 3)
    expect(rig.pivot.rotation.y).toBeLessThan(-0.4)
    expect(rig.propAngle).toBeLessThan(-0.9)
  }
  poseHeldBroom(rig, 1)
  expect(Math.abs(rig.propAngle)).toBe(0)
})
