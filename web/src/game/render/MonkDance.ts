import { AnimationMixer, LoopOnce, SkinnedMesh, type AnimationClip, type Bone, type Group, type Matrix4 } from 'three'
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { ResourceTracker } from './ResourceTracker'
import { RIGHT_PALM_BIND } from './monkMotion'

/** 網格與材質全房共用；第一次跳舞時才為這位玩家複製骨架。 */
export class MonkDance {
  readonly model: Group
  private mixer: AnimationMixer
  private current?: AnimationClip
  private hand: Bone
  private handInverse: Matrix4

  constructor(readonly asset: GLTF) {
    this.model = clone(asset.scene) as Group
    this.mixer = new AnimationMixer(this.model)
    const skeleton = (this.model.getObjectByProperty('isSkinnedMesh', true) as SkinnedMesh).skeleton
    this.hand = skeleton.getBoneByName('Forearm_R')!
    this.handInverse = skeleton.boneInverses[skeleton.bones.indexOf(this.hand)]!
  }

  /** 右手掌的世界姿勢（與 monkMotion 第 14 號同一個基準），讓球拍跟著跳舞的手。 */
  rightPalm(out: Matrix4): Matrix4 {
    this.model.updateMatrixWorld(true)
    return out.multiplyMatrices(this.hand.matrixWorld, this.handInverse).multiply(RIGHT_PALM_BIND)
  }

  pose(name: string, progress: number): void {
    const clip = this.asset.animations.find(a => a.name === name)!
    if (this.current !== clip) {
      this.mixer.stopAllAction()
      const action = this.mixer.clipAction(clip).reset().setLoop(LoopOnce, 1).play()
      action.clampWhenFinished = true
      this.current = clip
    }
    this.mixer.setTime(progress * clip.duration)
    this.model.visible = true
  }

  dispose(): void {
    this.mixer.stopAllAction()
    this.mixer.uncacheRoot(this.model)
    this.model.removeFromParent()
    this.model.traverse(o => { if (o instanceof SkinnedMesh) o.skeleton.dispose() })
  }
}

export function trackDanceAsset(asset: GLTF): ResourceTracker {
  const tracker = new ResourceTracker()
  asset.scene.traverse(o => {
    if (!(o instanceof SkinnedMesh)) return
    tracker.track(o.skeleton)
    tracker.track(o.geometry)
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) tracker.trackMaterial(m)
  })
  return tracker
}
