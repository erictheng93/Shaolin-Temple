import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// node 環境沒有 WebGL：換掉 renderer 與 PMREM，其餘（Sky、燈光、場景）用真的 three。
// bakes 記下每次烘焙環境貼圖當下天空的 rayleigh。
const bakes = vi.hoisted(() => [] as number[])
vi.mock('three', async (importOriginal) => {
  const THREE = await importOriginal<typeof import('three')>()
  class WebGLRenderer {
    shadowMap = { enabled: false, type: 0 }
    toneMapping = 0
    toneMappingExposure = 1
    info = { render: { calls: 0, triangles: 0 } }
    setClearColor(): void {}
    setPixelRatio(): void {}
    setSize(): void {}
    render(): void {}
    dispose(): void {}
  }
  class PMREMGenerator {
    fromScene(scene: import('three').Scene) {
      const sky = scene.children[0] as unknown as { material: { uniforms: { rayleigh: { value: number } } } }
      bakes.push(sky.material.uniforms.rayleigh.value)
      return { texture: new THREE.Texture(), dispose: () => {} }
    }
    dispose(): void {}
  }
  return { ...THREE, WebGLRenderer, PMREMGenerator }
})

const { SceneRenderer, OUTDOOR_ENV, HALL_ENV } = await import('./SceneRenderer')

type Rig = { renderer: InstanceType<typeof SceneRenderer>; restore: () => void; rayleigh: () => number }

function makeRenderer(): Rig {
  const listeners = new Map<string, () => void>()
  const canvas = {
    clientWidth: 800,
    clientHeight: 600,
    addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
    removeEventListener: () => {},
  } as unknown as HTMLCanvasElement
  const preset = { antialias: false, shadowMapSize: 0, maxPixelRatio: 1, maxPixels: 1e7 } as never
  const renderer = new SceneRenderer(canvas, preset, { onContextLost() {}, onContextRestored() {} })
  // context 恢復會換新的天空，每次都重新取
  const sky = () => (renderer as unknown as { sky: { material: { uniforms: { rayleigh: { value: number } } } } }).sky
  return { renderer, restore: () => listeners.get('webglcontextrestored')!(), rayleigh: () => sky().material.uniforms.rayleigh.value }
}

describe('SceneRenderer 日夜重設', () => {
  beforeEach(() => {
    bakes.length = 0
    vi.stubGlobal('window', { devicePixelRatio: 1 })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('夜裡進殿、白天回庭院：天空的 rayleigh 回到白天', () => {
    const { renderer, rayleigh } = makeRenderer()
    const day = rayleigh()
    renderer.setDaylight(1, 0)
    expect(rayleigh()).toBeLessThan(day)
    renderer.setEnvironment(HALL_ENV)
    renderer.setEnvironment(OUTDOOR_ENV)
    renderer.setDaylight(0, 0) // 快取相同而提早返回，天空仍須是白天
    expect(rayleigh()).toBe(day)
  })

  it('夜裡 context 恢復：以白天的天空重新烘焙環境貼圖', () => {
    const { renderer, restore } = makeRenderer()
    const day = bakes[0]!
    renderer.setDaylight(1, 0)
    restore()
    expect(bakes).toEqual([day, day])
  })

  it('在殿內 context 恢復：不烘焙，回到庭院時才以白天的天空烘焙', () => {
    const { renderer, restore } = makeRenderer()
    const day = bakes[0]!
    renderer.setDaylight(1, 0)
    renderer.setEnvironment(HALL_ENV)
    restore()
    expect(bakes).toEqual([day])
    renderer.setEnvironment(OUTDOOR_ENV)
    expect(bakes).toEqual([day, day])
  })

  it('context 恢復：換新的天空並釋放舊的（雲的雜訊貼圖只畫一次，舊的已經是空的）', () => {
    const { renderer, restore } = makeRenderer()
    const inScene = () => renderer.scene.children.filter((o) => 'isSky' in o) as (import('three').Object3D & { dispose: () => void })[]
    const old = inScene()[0]!
    const dispose = vi.spyOn(old, 'dispose')
    restore()
    expect(dispose).toHaveBeenCalledOnce()
    expect(inScene()).toHaveLength(1)
    expect(inScene()[0]).not.toBe(old)
  })

  it('暴雨乘在日夜上：曝光、天空變暗、霧拉近；閃白提亮；殿內不受影響；換環境後重設', () => {
    const { renderer, rayleigh } = makeRenderer()
    const gl = renderer.renderer
    const fog = () => renderer.scene.fog as import('three').Fog
    const day = gl.toneMappingExposure
    const dayFar = fog().far
    renderer.setDaylight(0.5, 0)
    const dusk = gl.toneMappingExposure
    const duskSky = rayleigh()
    renderer.setStorm(1, 0)
    expect(gl.toneMappingExposure).toBeCloseTo(dusk * 0.45)
    expect(rayleigh()).toBeCloseTo(duskSky * 0.3)
    expect(fog().far).toBeLessThan(dayFar)
    renderer.setStorm(1, 1)
    expect(gl.toneMappingExposure).toBeCloseTo(dusk * 0.45 * 3)
    renderer.setEnvironment(HALL_ENV)
    const hall = gl.toneMappingExposure
    renderer.setStorm(0.5, 1)
    expect(gl.toneMappingExposure).toBe(hall)
    renderer.setEnvironment(OUTDOOR_ENV)
    expect(gl.toneMappingExposure).toBe(day)
    expect(fog().far).toBe(dayFar)
  })
})
