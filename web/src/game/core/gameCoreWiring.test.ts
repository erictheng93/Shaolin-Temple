import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APPROACH_CANCELS } from './approachFlow'

/**
 * GameCore 需要 WebGL，無法在 vitest 建立；這裡以原始碼文字做粗檢查，抓「GameCore 漏掉某個呼叫」：
 * 規則本身由 approachFlow.test.ts 與 retime.test.ts 測，這裡只確認 GameCore 有接上。
 */
const source = readFileSync(new URL('../GameCore.ts', import.meta.url), 'utf8')
/** 去掉註解，註解掉的呼叫不算數。 */
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

describe('GameCore 的接線（原始碼檢查）', () => {
  it('每一種取消原因 GameCore 都至少有一處 this.approach.cancel(...)', () => {
    const missing = APPROACH_CANCELS.filter((cause) => !code.includes(`this.approach.cancel('${cause}')`))
    expect(missing).toEqual([])
  })

  it('approach.cancel 只用清單裡的原因（字串常值）', () => {
    // GameCore 裡所有的 .cancel( 呼叫都要是 this.approach.cancel('<清單裡的原因>')（寫法不同或用變數也算失敗；
    // 之後若有別的物件也有 cancel，再把這條收窄）
    const allCalls = [...code.matchAll(/(?<!this\.zoneFade)\.cancel\(/g)].length
    const listed = [...code.matchAll(/this\.approach\.cancel\('(\w+)'\)/g)].map((m) => m[1]!)
    expect(listed.length).toBeGreaterThanOrEqual(APPROACH_CANCELS.length)
    expect(listed.filter((c) => !(APPROACH_CANCELS as readonly string[]).includes(c))).toEqual([])
    expect(allCalls).toBe(listed.length)
  })

  it('welcome 把快照裡的動作套到遠端玩家時一併收集，並送出 snapshotActions', () => {
    const welcome = code.slice(code.indexOf("case 'welcome':"), code.indexOf("case 'join':"))
    expect(welcome).toMatch(/snapshotActions\.push\(/)
    expect(welcome).toMatch(/this\.events\.emit\('snapshotActions',\s*\{\s*actions:\s*snapshotActions\s*\}\)/)
  })

  it('玩法 API 的 retimeAction 委派給 core/retime 的 retimePlayerAction', () => {
    expect(code).toMatch(/import\s*\{\s*retimePlayerAction\s*\}\s*from\s*'\.\/core\/retime'/)
    // installGameplay 裡的 api 物件：retimeAction 屬性的本體要呼叫 retimePlayerAction，並把參數原樣傳下去
    const api = code.slice(code.indexOf('private installGameplay()'), code.indexOf('for (const mod of gameplayModules)'))
    expect(api).toMatch(
      /retimeAction:\s*\(id, actionId, startedAt\)\s*=>\s*\{(?:(?!\n {6}\w+:)[\s\S])*?\bretimePlayerAction\(\s*\w+,\s*id,\s*actionId,\s*startedAt,\s*performance\.now\(\)\s*\)/,
    )
  })

  it('玩法 API 的 trigger（雷擊）：開車、切換場景中或冷卻中不做事；先取消走向定點、interruptLocal（誦經先送 chant_end）再 beginAction', () => {
    const api = code.slice(code.indexOf('private installGameplay()'), code.indexOf('for (const mod of gameplayModules)'))
    expect(api).toMatch(/trigger:\s*\(actionId\)\s*=>\s*this\.triggerAction\(actionId\)/)
    const body = code.slice(code.indexOf('private triggerAction('), code.indexOf('private offlineSportAction('))
    expect(body).toMatch(/this\.vehicles\.riding !== null/)
    expect(body).toMatch(/this\.fading/)
    const cancel = body.indexOf("this.approach.cancel('struck')")
    // 冷卻檢查在清任何狀態之前
    const cooldown = body.indexOf('this.actions.cooldownLeft(actionId, performance.now()) > 0) return')
    expect(cooldown).toBeGreaterThan(0)
    expect(cancel).toBeGreaterThan(cooldown)
    const interrupt = body.indexOf('this.interruptLocal()')
    const begin = body.indexOf('this.beginAction(actionId, null)')
    expect(cancel).toBeGreaterThan(0)
    expect(interrupt).toBeGreaterThan(cancel)
    expect(begin).toBeGreaterThan(interrupt)
  })

  it('雷擊效果進行中保持全幀率；戶外看得到雨時 frameCap 帶 raining（不降到久放的 10 FPS）', () => {
    expect(code).toMatch(/if \(lightningActive\) this\.lastInputAt = now/)
    const cap = code.slice(code.indexOf('const fps = frameCap({'), code.indexOf('const minInterval'))
    expect(cap).toMatch(/raining: this\.rain\.active/)
  })

  it('掃帚的 E 鍵順序、挑選收件人與 broom 訊息委派給 core/broom', () => {
    expect(code).toMatch(/import\s*\{\s*applyBroomMessage,\s*broomInteract,\s*pickBroomRecipient\s*\}\s*from\s*'\.\/core\/broom'/)
    const interact = code.slice(code.indexOf('private interact()'), code.indexOf('private canGarden()'))
    expect(interact).toMatch(/broomInteract\(this\.hasBroom,/)
    expect(code.slice(code.indexOf('private broomRecipient()'), code.indexOf('releaseBroom(): void'))).toMatch(/pickBroomRecipient\(/)
    const broom = code.slice(code.indexOf("case 'broom':"), code.indexOf("case 'outfit':"))
    expect(broom).toMatch(/this\.hasBroom = applyBroomMessage\(m, this\.selfId, this\.hasBroom, this\.players\.remotes\)/)
  })

  it('轉場開始時的鎖定與取消閃身委派給 core/zoneTransition', () => {
    const begin = code.slice(code.indexOf('private beginZoneTransition('), code.indexOf('private applyZone('))
    expect(begin).toMatch(/this\.zoneFade\.start\(\s*local,\s*performance\.now\(\),/)
    expect(code).toContain('new ZoneFade(FADE_MS, FADE_HOLD_MS)')
  })
})

describe('GameCore 的接線：演武場比賽（原始碼檢查）', () => {
  const caseBody = (name: string) => {
    const i = code.indexOf(`case '${name}':`)
    return i < 0 ? '' : code.slice(i, code.indexOf('break', i))
  }
  it('match／score／team／hold／balls 都分派給 Sports', () => {
    expect(caseBody('match')).toMatch(/this\.sports\.onMatch\(m\)/)
    expect(caseBody('score')).toMatch(/this\.sports\.onScore\(m\)/)
    expect(caseBody('team')).toMatch(/this\.sports\.onTeam\(m\)/)
    expect(caseBody('hold')).toMatch(/this\.sports\.onHold\(m\)/)
    expect(caseBody('balls')).toMatch(/this\.sports\.onBalls\(m\)/)
  })
  it('welcome 重設比賽並由快照重建隊伍與 hold；join 帶隊伍與 hold、leave 移除', () => {
    expect(caseBody('welcome')).toMatch(/this\.sports\.reset\(\)/)
    expect(code.slice(code.indexOf("case 'welcome':"), code.indexOf("case 'join':")).match(/this\.sports\.snapshotTeam\(/g)).toHaveLength(2)
    expect(code.slice(code.indexOf("case 'welcome':"), code.indexOf("case 'join':")).match(/this\.sports\.snapshotHold\(p\.id, p\.hold \?\? 0\)/g)).toHaveLength(2)
    expect(code.slice(code.indexOf("case 'join':"), code.indexOf("case 'leave':"))).toMatch(/this\.sports\.snapshotTeam\(m\.player\.id/)
    expect(code.slice(code.indexOf("case 'join':"), code.indexOf("case 'leave':"))).toMatch(/this\.sports\.snapshotHold\(m\.player\.id, m\.player\.hold \?\? 0\)/)
    expect(code.slice(code.indexOf("case 'leave':"), code.indexOf("case 'move':"))).toMatch(/this\.sports\.remove\(m\.id\)/)
  })
  it('動作列與按動作都尊重 shown；送出時帶 data', () => {
    expect(code).toMatch(/def\.shown\?\.\(\) === false/)
    expect(code).toMatch(/a\.shown\?\.\(\) !== false/)
    expect(code).toMatch(/this\.net\.sendAction\(id, data\)/)
  })
  it('E 鍵在演武場先問 Sports 的次要動作；F 鍵先看 primaryHint；本機跳記到 Sports；SportsProps 建立、注入與釋放', () => {
    const keyE = code.slice(code.indexOf("code === 'KeyE'"), code.indexOf("code === 'Space'"))
    expect(keyE).toContain('this.interact()')
    const interact = code.slice(code.indexOf('private interact()'), code.indexOf('private canGarden()'))
    expect(interact).toContain('this.sports.secondaryAction()')
    const keyF = code.slice(code.indexOf("code === 'KeyF'"), code.indexOf('this.watchBattery()'))
    expect(keyF).toMatch(/this\.sports\.primaryHint\(\)/)
    expect(code).toMatch(/if \(id === 'jump'\) this\.sports\.jumpedAt = now/)
    expect(code).toMatch(/new SportsProps\(this\.renderer\.scene, this\.tracker\)/)
    expect(code).toMatch(/props: this\.sportsProps/)
    expect(code).toMatch(/this\.sportsProps\.dispose\(\)/)
  })

  it('welcome 一開始就取消進行中的場景轉場，dispose 也清掉它的計時器', () => {
    const welcome = code.slice(code.indexOf("case 'welcome':"), code.indexOf("case 'join':"))
    expect(welcome.indexOf('this.zoneFade.cancel(')).toBeGreaterThan(0)
    expect(welcome.indexOf('this.zoneFade.cancel(')).toBeLessThan(welcome.indexOf('this.applyZone('))
    const dispose = code.slice(code.indexOf('  dispose(): void {'), code.indexOf('this.tracker.dispose()'))
    expect(dispose).toContain('this.zoneFade.cancel(')
  })

  it('本機沒有在移動時清掉被擋住的起算時間', () => {
    expect(code).toMatch(/if \(moving\) moving = this\.collideLocal\(beforeX, beforeZ, now\)\s*else this\.blockedSince = null/)
  })
})
