import { renderToString } from 'vue/server-renderer'
import { createSSRApp } from 'vue'
import { expect, it } from 'vitest'
import Scoreboard from './Scoreboard.vue'

const match = { on: true, sport: '足球', score: [1, 2], target: 5, secsLeft: 83, myTeam: 0, serving: null, round: null, result: null }
const render = (m: object) => renderToString(createSSRApp(Scoreboard, { match: { ...match, ...m } }))
/** 唯一的 live 區域的內容。 */
const live = (html: string) => {
  const found = [...html.matchAll(/<(\w+)[^>]*aria-live="polite"[^>]*>([\s\S]*?)<\/\1>/g)]
  expect(found).toHaveLength(1)
  return found[0]![2]!
}

it('只播報比分與結果，不播報時鐘', async () => {
  const html = await render({})
  expect(html).toContain('1:23')
  expect(live(html)).toContain('1 : 2')
  expect(live(html)).not.toContain('1:23')
  expect(live(await render({ on: false, result: { winner: 1, score: [1, 5], round: null } }))).toContain('虎')
})

it('還沒有比賽時 live 區域已經存在（內容是空的）', async () => {
  expect(live(await render({ on: false }))).toBe('')
})
