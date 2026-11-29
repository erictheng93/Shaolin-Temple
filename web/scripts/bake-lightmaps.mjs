// 靜態光照烘焙：匯出幾何 → Blender（Cycles）烘焙 → 寫入指紋 → 編碼 KTX2。場景：courtyard（庭院）、arena（演武場）。
//   npm run bake:lightmaps                 完整流程，烘焙所有場景（需要 Blender：PATH 或環境變數 BLENDER；ktx：PATH 或環境變數 KTX）
//   npm run bake:lightmaps -- arena        只烘焙指定的場景（可列多個）
//   node scripts/bake-lightmaps.mjs --export-only   只匯出到 .bake/（之後在已開啟的 Blender 執行 bake-lightmaps.py，見該檔開頭）
//   node scripts/bake-lightmaps.mjs --finish        匯出後不跑 Blender，直接以 assets/lightmaps 現有的 PNG 寫入指紋並編碼
// 幾何由各場景的 buildPlain*()（TempleScene.ts 的 buildPlainCourtyard、ArenaScene.ts 的 buildPlainArena）產生
// （以 Vite 在 Node 執行 TypeScript），與執行時完全相同。
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const exportDir = fileURLToPath(new URL('../.bake/', import.meta.url))
const outDir = fileURLToPath(new URL('../assets/lightmaps/', import.meta.url))

const SCENES = {
  courtyard: {
    label: '庭院',
    module: '/src/game/render/TempleScene.ts',
    build: (m, tracker) => m.buildPlainCourtyard(tracker).bake,
    generated: 'courtyardBake.generated.ts',
    constant: 'BAKED_FINGERPRINT',
  },
  arena: {
    label: '演武場',
    module: '/src/game/render/ArenaScene.ts',
    build: (m, tracker) => m.buildPlainArena(tracker).bake,
    generated: 'arenaBake.generated.ts',
    constant: 'ARENA_BAKED_FINGERPRINT',
  },
}
const args = process.argv.slice(2)
const mode = args.find((a) => a.startsWith('--')) ?? ''
const names = args.filter((a) => !a.startsWith('--'))
for (const n of names) if (!SCENES[n]) throw new Error(`不認得的場景 ${n}（可用：${Object.keys(SCENES).join('、')}）`)
const selected = names.length ? names : Object.keys(SCENES)

const server = await createServer({ root, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
const fingerprints = {}
try {
  const { exportCourtyardBake } = await server.ssrLoadModule('/src/game/render/courtyardBake.ts')
  const { ResourceTracker } = await server.ssrLoadModule('/src/game/render/ResourceTracker.ts')
  for (const name of selected) {
    const scene = SCENES[name]
    const tracker = new ResourceTracker()
    const bake = scene.build(await server.ssrLoadModule(scene.module), tracker)
    const { manifest, data } = exportCourtyardBake(bake)
    tracker.dispose()
    fingerprints[name] = manifest.fingerprint
    mkdirSync(exportDir, { recursive: true })
    writeFileSync(`${exportDir}${name}.json`, JSON.stringify(manifest, null, 1))
    writeFileSync(`${exportDir}${name}.bin`, Buffer.from(data.buffer, data.byteOffset, data.byteLength))
    console.log(`${scene.label}：匯出 ${manifest.objects.length} 個物件、${(data.byteLength / 1024).toFixed(0)} KB，指紋 ${manifest.fingerprint}，圖集 texel ${(bake.atlas.texelSize * 100).toFixed(1)} cm`)
  }
} finally {
  await server.close()
}
if (mode === '--export-only') process.exit(0)

for (const name of selected) {
  if (mode !== '--finish') {
    const blender = process.env.BLENDER ?? 'blender'
    execFileSync(blender, ['-b', '--factory-startup', '-P', fileURLToPath(new URL('./bake-lightmaps.py', import.meta.url)), '--', exportDir, outDir, name], { stdio: 'inherit' })
  }
  const scene = SCENES[name]
  writeFileSync(
    fileURLToPath(new URL(`../src/game/render/${scene.generated}`, import.meta.url)),
    `// 由 npm run bake:lightmaps 產生，請勿手動修改。
// 烘焙當時的${scene.label}幾何指紋；與執行時算出的不同時不載入烘焙貼圖（${name === 'courtyard' ? 'courtyardBake' : 'arenaBake'}.test.ts 也會失敗）。
export const ${scene.constant} = '${fingerprints[name]}'
`,
  )
  execFileSync(process.execPath, [fileURLToPath(new URL('./build-textures.mjs', import.meta.url)), 'lightmaps', `${name}_`], { stdio: 'inherit' })
}
