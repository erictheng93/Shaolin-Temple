import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

/**
 * 羽球拍的幾何（手上的球拍 AvatarFactory 與場邊架上的球拍 SportsProps 共用同一個造型）。
 * 座標（公尺）：原點是握把末端，+y 沿拍柄指向拍頭，拍面在 xy 平面（法線 ±z）。顏色在頂點色，不帶 uv。
 * 比真的球拍（約 0.67）短一些，配 Q 版小沙彌的比例。
 */
export const RACKET_LENGTH = 0.57
/** 手握的位置（離握把末端）。 */
export const RACKET_GRIP_Y = 0.06

const HANDLE_COLOR = '#8a5a34'
const WRAP_COLOR = '#6e2a22'
const SHAFT_COLOR = '#3b3532'
const FRAME_COLOR = '#2f2b28'
const STRING_COLOR = '#e8e2d2'

function paint(g: THREE.BufferGeometry, color: string): THREE.BufferGeometry {
  const ng = g.index ? g.toNonIndexed() : g
  if (ng !== g) g.dispose()
  ng.deleteAttribute('uv')
  const c = new THREE.Color(color)
  const n = ng.attributes.position!.count
  const colors = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) colors.set([c.r, c.g, c.b], i * 3)
  ng.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return ng
}

export function createRacketGeometry(): THREE.BufferGeometry {
  const handleLen = 0.15
  const shaftLen = 0.2
  const headRx = 0.085
  const headRy = 0.11
  const headY = handleLen + shaftLen + headRy
  const handle = new THREE.CylinderGeometry(0.014, 0.012, handleLen, 8).translate(0, handleLen / 2, 0)
  const wrap = new THREE.CylinderGeometry(0.0155, 0.0155, 0.1, 8).translate(0, 0.07, 0)
  const shaft = new THREE.CylinderGeometry(0.0045, 0.0045, shaftLen + 0.01, 5).translate(0, handleLen + shaftLen / 2, 0)
  // 拍框：圓環壓成橢圓（圓環本來在 xy 平面）
  const frame = new THREE.TorusGeometry(1, 0.008 / headRx, 5, 28).scale(headRx, headRy, headRx).translate(0, headY, 0)
  const parts = [paint(handle, HANDLE_COLOR), paint(wrap, WRAP_COLOR), paint(shaft, SHAFT_COLOR), paint(frame, FRAME_COLOR)]
  // 拍線：橫豎各幾條細長方體，長度剪到橢圓內
  const t = 0.003
  for (let i = -3; i <= 3; i++) {
    const x = (i / 4) * headRx
    const len = 2 * headRy * Math.sqrt(1 - (x / headRx) ** 2)
    parts.push(paint(new THREE.BoxGeometry(t, len, t).translate(x, headY, 0), STRING_COLOR))
  }
  for (let i = -4; i <= 4; i++) {
    const y = (i / 5) * headRy
    const len = 2 * headRx * Math.sqrt(1 - (y / headRy) ** 2)
    parts.push(paint(new THREE.BoxGeometry(len, t, t).translate(0, headY + y, 0), STRING_COLOR))
  }
  const g = mergeGeometries(parts, false)!
  parts.forEach((p) => p.dispose())
  return g
}
