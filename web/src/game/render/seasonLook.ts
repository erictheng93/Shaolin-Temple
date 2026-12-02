import * as THREE from 'three'

/**
 * 四季外觀，索引同 skyClock 的 season（春夏秋冬）。只改顏色、不動幾何，所以不需要重新烘焙。
 * canopy／leaf 是庭院樹冠與落葉的實例色（兩色交替）；grass／forest 是乘在原本材質色上的倍率（夏天是 1）。
 */
export const SEASON_LOOKS: ReadonlyArray<{
  canopy: readonly [string, string]
  /** 樹冠不套綠色的底色貼圖（花、雪）。 */
  plainCanopy?: boolean
  /** 草地不套底色貼圖，grass 直接當顏色（雪地）。 */
  plainGrass?: boolean
  leaf: readonly [string, string]
  grass: THREE.Color
  forest: THREE.Color
}> = [
  { canopy: ['#f2a7bd', '#ffd3de'], plainCanopy: true, leaf: ['#ffc4d2', '#ffe9ee'], grass: new THREE.Color(1.05, 1.08, 0.95), forest: new THREE.Color(1.15, 1.2, 0.95) },
  { canopy: ['#5f8a45', '#86ad5a'], leaf: ['#c9a13f', '#7da355'], grass: new THREE.Color(1, 1, 1), forest: new THREE.Color(1, 1, 1) },
  { canopy: ['#d9772b', '#e8b23c'], leaf: ['#d9772b', '#b8432a'], grass: new THREE.Color(1.25, 1.02, 0.7), forest: new THREE.Color(2.3, 1.05, 0.5) },
  { canopy: ['#dfe5e8', '#ffffff'], plainCanopy: true, leaf: ['#ffffff', '#eef2f6'], plainGrass: true, grass: new THREE.Color('#e4eaf0'), forest: new THREE.Color(1.7, 1.45, 2.1) },
]

/**
 * 回傳把季節倍率乘到材質色上的函式，可以每幀呼叫（季節沒變就不做事）。
 * plain 為 true 時拿掉底色貼圖（綠色的貼圖乘不出花與雪的顏色；法線貼圖還在），factor 直接當顏色。
 * 貼圖載入完成時材質的貼圖與顏色會被設回原樣，所以看到新的貼圖就重新取原色再套一次。
 */
export function seasonTint(material: THREE.MeshStandardMaterial): (season: number, factor: THREE.Color, plain?: boolean) => void {
  const base = material.color.clone()
  let map = material.map
  let current = -1
  return (season, factor, plain = false) => {
    if (material.map && material.map !== map) {
      map = material.map
      base.copy(material.color)
      current = -1
    }
    if (season === current) return
    current = season
    const want = plain ? null : map
    if (material.map !== want) {
      material.map = want
      material.needsUpdate = true
    }
    if (plain) material.color.copy(factor)
    else material.color.copy(base).multiply(factor)
  }
}

export const WHITE = new THREE.Color(1, 1, 1)
