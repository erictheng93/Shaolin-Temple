import * as THREE from 'three'
import type { Title } from '../net/protocol'
import { titleKey } from '../world/titles'
import { t } from '../../i18n'

/** 名牌高度（公尺）；寬度依文字長度。 */
const LABEL_HEIGHT = 0.28
/** 貼圖的像素高度：名字一行 44 px（字級 28 px），功德一行 34 px（字級 25 px）。 */
const TITLE_PX = 28
const TITLE_COLORS = ['#d9a066', '#d8dde3', '#ffd54f'] as const
const NAME_PX = 44
const MERIT_PX = 34
/** 功德那一行的世界高度（公尺）；泡泡與名牌的位置要為它多升高一行。 */
export const MERIT_LINE_HEIGHT = (MERIT_PX / NAME_PX) * LABEL_HEIGHT
/** 功德為 0 時那一行的顏色（亮一點的紅，在深色底上讀得清楚）。 */
const MERIT_ZERO_COLOR = '#ff8a80'

function makeLabelTexture(text: string, merit: number, title?: Title): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  const ctx = c.getContext('2d')!
  const font = '500 28px system-ui, "Noto Sans TC", sans-serif'
  const meritFont = '600 25px system-ui, "Noto Sans TC", sans-serif'
  const titleFont = '700 21px system-ui, "Noto Sans TC", sans-serif'
  const titleText = title ? t(titleKey(title.track, title.tier)) : ''
  const meritText = t('nameplate.merit', { n: merit })
  ctx.font = font
  const nameW = ctx.measureText(text).width
  ctx.font = meritFont
  const meritW = ctx.measureText(meritText).width
  ctx.font = titleFont
  const titleW = title ? ctx.measureText(titleText).width : 0
  const w = Math.ceil(Math.max(nameW, meritW, titleW)) + 24
  const top = title ? TITLE_PX : 0
  const h = top + NAME_PX + MERIT_PX
  c.width = w
  c.height = h
  ctx.fillStyle = 'rgba(20,22,28,0.55)'
  ctx.beginPath()
  ctx.roundRect(0, 0, w, h, 22)
  ctx.fill()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  if (title) {
    ctx.font = titleFont
    ctx.lineWidth = 3
    ctx.strokeStyle = '#252125'
    ctx.strokeText(titleText, w / 2, top / 2)
    ctx.fillStyle = TITLE_COLORS[title.tier - 1]!
    ctx.fillText(titleText, w / 2, top / 2)
  }
  // 由上到下：稱號、功德、名字（名字貼著頭頂）
  ctx.font = meritFont
  ctx.fillStyle = merit === 0 ? MERIT_ZERO_COLOR : '#e8d6a0'
  ctx.fillText(meritText, w / 2, top + MERIT_PX / 2 + 1)
  ctx.font = font
  ctx.fillStyle = '#f4efe6'
  ctx.fillText(text, w / 2, top + MERIT_PX + NAME_PX / 2 - 1)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/**
 * 角色頭上的名牌（一個 Sprite）。貼圖與材質是這個名牌獨有的，由它自己擁有並釋放：
 * 改名時換掉貼圖並立即釋放舊的（材質沿用），dispose() 釋放目前的貼圖與材質。名字為空時不建立任何 GPU 資源。
 */
export class Nameplate {
  private sprite: THREE.Sprite | null = null
  private material: THREE.SpriteMaterial | null = null
  private texture: THREE.CanvasTexture | null = null
  private text = ''
  private title?: Title
  get titleHeight(): number {
    return this.title ? TITLE_PX / NAME_PX * LABEL_HEIGHT : 0
  }

  setTitle(title?: Title): void {
    this.title = title
    this.redraw()
  }

  private merit = 0
  private visible = true
  private y = 0

  constructor(
    private readonly parent: THREE.Object3D,
    name: string,
  ) {
    this.set(name)
  }

  /** 名牌的高度（公尺，相對於 parent）；戴斗笠的衣裝會升高，換衣裝時重新設定。 */
  setY(y: number): void {
    this.y = y
    if (this.sprite) this.sprite.position.y = y + (MERIT_LINE_HEIGHT + this.titleHeight) / 2
  }

  get name(): string {
    return this.text
  }

  /** 改名（與功德，省略時沿用目前的）。名字與功德都沒變時不做事；換貼圖後舊貼圖立刻釋放。 */
  set(name: string, merit: number = this.merit): void {
    if (name === this.text && merit === this.merit) return
    this.text = name
    this.merit = merit
    this.redraw()
  }

  /** 只更新功德那一行。 */
  setMerit(merit: number): void {
    this.set(this.text, merit)
  }

  /** 以目前的名字與功德重畫（語言切換時功德那一行的文字會變）。 */
  refresh(): void {
    if (this.text) this.redraw()
  }

  private redraw(): void {
    const name = this.text
    this.texture?.dispose()
    this.texture = null
    if (!name) {
      if (this.material) this.material.map = null
      if (this.sprite) this.sprite.visible = false
      return
    }
    const tex = makeLabelTexture(name, this.merit, this.title)
    this.texture = tex
    if (!this.material || !this.sprite) {
      this.material = new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true })
      this.sprite = new THREE.Sprite(this.material)
      this.parent.add(this.sprite)
    } else {
      // 從沒有貼圖（名字曾被清空）換回有貼圖時 shader 的 USE_MAP 會變，要重新編譯
      if (!this.material.map) this.material.needsUpdate = true
      this.material.map = tex
    }
    this.setY(this.y)
    const img = tex.image as HTMLCanvasElement
    // 名牌底邊維持在原來的高度，多出來的功德那一行往上長（見 setY 的 + MERIT_LINE_HEIGHT / 2）
    const h = (img.height / NAME_PX) * LABEL_HEIGHT
    this.sprite.scale.set((img.width / img.height) * h, h, 1)
    this.sprite.visible = this.visible
  }

  setVisible(visible: boolean): void {
    this.visible = visible
    if (this.sprite) this.sprite.visible = visible && !!this.text
  }

  dispose(): void {
    this.texture?.dispose()
    this.material?.dispose()
    this.sprite?.removeFromParent()
    this.texture = null
    this.material = null
    this.sprite = null
  }
}
