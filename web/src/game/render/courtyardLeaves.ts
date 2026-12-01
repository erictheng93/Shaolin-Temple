import * as THREE from 'three'
import { TREES } from '../world/layout'
import { setAttributeUpdateRange } from './bufferRange'

/** 沿葉脈摺起的葉面與細葉柄，共用幾何與庭院材質。 */
export function createLeafGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, -.15, -.055, .003, -.065, -.072, 0, .016, -.044, .002, .094,
    0, .004, .147, .038, .003, .083, .064, 0, .009, .046, .002, -.072,
    0, .018, -.04, .006, .015, .054, -.004, .001, -.185, .004, .001, -.185,
  ], 3))
  geometry.setIndex([
    0, 1, 8, 1, 2, 8, 2, 9, 8, 2, 3, 9, 3, 4, 9,
    4, 5, 9, 5, 6, 9, 6, 8, 9, 6, 7, 8, 7, 0, 8, 10, 0, 11,
  ])
  geometry.computeVertexNormals()
  return geometry
}

const REACH = 1.5
const random = (min: number, max: number) => min + Math.random() * (max - min)

function spawn(tree: (typeof TREES)[number]) {
  // 從朝庭院的樹冠落下，聚在樹幹靠步道的一側，避開後方圍牆與建築。
  const inward = Math.atan2(-tree.z, -tree.x) + random(-.24, .24)
  const radius = random(1.6, 2.3)
  const x = tree.x + Math.cos(inward) * radius
  const z = tree.z + Math.sin(inward) * radius
  return {
    x, z,
    startX: tree.x + Math.cos(inward) * tree.scale,
    startZ: tree.z + Math.sin(inward) * tree.scale,
    height: random(2.6, 3.7) * tree.scale,
    // 鋪石頂面比草皮高 4 公分。中央步道不在樹冠下。
    floor: (Math.abs(x) <= 15 && z >= -19 && z <= 12 ? .04 : 0) + random(.007, .014),
    age: 0,
    fall: random(4.5, 7.5),
    rest: random(18, 35),
    phase: random(0, Math.PI * 2),
    turns: Math.floor(random(2, 5)),
    scale: random(.85, 1.18),
    held: false,
  }
}

export function createCourtyardLeaves(mesh: THREE.InstancedMesh) {
  const treeAt = (i: number) => TREES[i % TREES.length]!
  const leaves = Array.from({ length: mesh.count }, (_, i) => {
    const leaf = spawn(treeAt(i))
    // 首次入場時樹下已有積葉，空中也能看到新的落葉。
    leaf.age = i % 3 === 0 ? random(0, leaf.fall) : leaf.fall + random(0, leaf.rest - 2)
    return leaf
  })
  const pose = new THREE.Object3D()
  function update(dt: number) {
    for (let i = 0; i < leaves.length; i++) {
      let leaf = leaves[i]!
      if (!leaf.held) leaf.age += Math.min(dt, 1)
      if (leaf.age >= leaf.fall + leaf.rest) leaf = leaves[i] = spawn(treeAt(i))
      const progress = Math.min(1, leaf.age / leaf.fall)
      const flutter = Math.sin(Math.PI * progress)
      const roll = (progress - 1) * leaf.turns * Math.PI * 2
      const angle = leaf.phase + roll
      pose.position.set(
        THREE.MathUtils.lerp(leaf.startX, leaf.x, progress) + flutter * .32 * Math.cos(angle),
        leaf.floor + leaf.height * (1 - progress),
        THREE.MathUtils.lerp(leaf.startZ, leaf.z, progress) + flutter * .18 * Math.sin(angle * .65),
      )
      pose.rotation.set(flutter * Math.cos(angle * .68), leaf.phase + progress * 2.3, roll)
      pose.scale.setScalar(leaf.scale * Math.min(1, leaf.age * 3, leaf.fall + leaf.rest - leaf.age))
      pose.updateMatrix()
      mesh.setMatrixAt(i, pose.matrix)
    }
    setAttributeUpdateRange(mesh.instanceMatrix, 0, mesh.count * 16)
  }
  update(0)

  function nearest(x: number, z: number) {
    let closest: (typeof leaves)[number] | null = null
    let best = REACH * REACH
    for (const leaf of leaves) {
      if (leaf.age < leaf.fall || leaf.age >= leaf.fall + leaf.rest - 1) continue
      const distance = (leaf.x - x) ** 2 + (leaf.z - z) ** 2
      if (distance <= best) {
        best = distance
        closest = leaf
      }
    }
    return closest
  }
  return {
    update,
    nearest,
    beginSweep(x: number, z: number) {
      const target = nearest(x, z)
      if (!target) return null
      for (const leaf of leaves) {
        leaf.held = leaf.age >= leaf.fall && Math.hypot(leaf.x - target.x, leaf.z - target.z) <= REACH
      }
      return target
    },
    finishSweep() {
      for (let i = 0; i < leaves.length; i++) {
        if (leaves[i]!.held) leaves[i] = spawn(treeAt(i))
      }
      update(0)
    },
    cancelSweep() {
      for (const leaf of leaves) leaf.held = false
    },
  }
}
