import { AnimationMixer, LoopOnce, SkinnedMesh, type AnimationClip, type Group } from 'three'
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { ResourceTracker } from './ResourceTracker'

/** 網格與材質全房共用；第一次跳舞時才為這位玩家複製骨架。 */
export class MonkDance {
  readonly model: Group
  private mixer: AnimationMixer
  private current?: AnimationClip

  constructor(readonly asset: GLTF) {
    this.model = clone(asset.scene) as Group
    this.mixer = new AnimationMixer(this.model)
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
