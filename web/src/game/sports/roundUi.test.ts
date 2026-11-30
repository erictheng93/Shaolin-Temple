import { describe, expect, it } from 'vitest'
import { t } from '../../i18n'
import { finishedLines, formatClock, resultLines, roundLine, roundStatus, type RoundUi } from './roundUi'

const r = (o: Partial<RoundUi> = {}): RoundUi => ({
  no: 1, attack: 0, phase: 'live', hits: 12, goal: 20, elapsedMs: 0, startedAt: 1000, countdownEndsAt: null, times: [null, null], goals: [null, null], ...o,
})

describe('躲避球記分板的文字', () => {
  it('formatClock：mm:ss.t，捨去到十分之一秒', () => {
    expect(formatClock(0)).toBe('00:00.0')
    expect(formatClock(83_499)).toBe('01:23.4')
    expect(formatClock(600_000)).toBe('10:00.0')
    expect(formatClock(-5)).toBe('00:00.0')
  })

  it('第一行：計時中從 startedAt 走；倒數 3、2、1；等待隊員；目標還沒決定不顯示命中', () => {
    const status = t('round.status', { no: 1, side: t('team.dragon') })
    expect(roundStatus(r(), 84_400)).toEqual([status, t('round.hits', { hits: 12, goal: 20 }), '01:23.4'])
    const cd = r({ phase: 'countdown', goal: 0, hits: 0, startedAt: null, countdownEndsAt: 5000 })
    expect([2001, 2000, 4500, 4999, 6000].map((now) => roundStatus(cd, now))).toEqual([['3'], ['3'], ['1'], ['1'], ['1']].map((c) => [status, ...c]))
    expect(roundStatus(cd, 3000)).toEqual([status, '2'])
    expect(roundStatus(r({ phase: 'waiting', startedAt: null }), 0).at(-1)).toBe(t('round.waiting'))
    // 停住時顯示 elapsedMs
    expect(roundStatus(r({ startedAt: null, elapsedMs: 102_300 }), 999_999).at(-1)).toBe('01:42.3')
  })

  it('打完的輪：用時、次數、平均；時間到沒打完；還沒打', () => {
    expect(roundLine(0, 102_300, 20, 20)).toBe(t('round.done', { side: t('team.dragon'), time: '01:42.3', n: 20, avg: '5.12' }))
    expect(roundLine(1, 600_000, 20, 12)).toBe(t('round.unfinished', { side: t('team.tiger'), time: '10:00.0', hits: 12, goal: 20 }))
    expect(roundLine(1, null, null, 0)).toBe(t('round.none', { side: t('team.tiger') }))
    expect(finishedLines(r(), [3, 0])).toEqual([])
    expect(finishedLines(r({ times: [102_300, null], goals: [20, null] }), [20, 3])).toEqual([roundLine(0, 102_300, 20, 20)])
  })

  it('結果橫幅：勝方或平手，再兩隊各一行', () => {
    const done = r({ times: [102_300, 130_800], goals: [20, 30] })
    expect(resultLines(1, done, [20, 30])).toEqual([t('round.won', { side: t('team.tiger') }), roundLine(0, 102_300, 20, 20), roundLine(1, 130_800, 30, 30)])
    expect(resultLines(2, done, [20, 30])[0]).toBe(t('round.draw'))
  })
})
