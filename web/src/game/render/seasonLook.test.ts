import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { seasonTint } from './seasonLook'

describe('seasonTint', () => {
  it('貼圖晚到時重新取原色；plain 的季節拿掉貼圖、換季再裝回來', () => {
    const material = new THREE.MeshStandardMaterial({ color: '#808080' })
    const tint = seasonTint(material)
    const half = new THREE.Color(0.5, 0.5, 0.5)
    const snow = new THREE.Color(0.9, 0.9, 1)
    tint(2, half)
    const fallback = material.color.r
    tint(2, half) // 同一季再呼叫不會重複乘
    expect(material.color.r).toBe(fallback)

    // 貼圖載入完成：載入程式把貼圖與原色設回材質
    const map = new THREE.Texture()
    material.map = map
    material.color.setRGB(1, 1, 1)
    tint(2, half)
    expect(material.color.r).toBe(0.5)

    tint(3, snow, true)
    expect(material.map).toBeNull()
    expect(material.color.b).toBe(1)
    tint(1, new THREE.Color(1, 1, 1))
    expect(material.map).toBe(map)
    expect(material.color.r).toBe(1)
  })
})
