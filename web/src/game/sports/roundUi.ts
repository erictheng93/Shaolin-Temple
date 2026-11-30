// 躲避球記分板與結果橫幅的文字（純函式，Scoreboard.vue 與測試共用）。時間都是 performance.now 的時基（Sports 已換算）。
import { t } from '../../i18n'

/** UiState.match 的 round：躲避球一輪的狀態。 */
export interface RoundUi {
  no: number
  /** 進攻方：0 龍、1 虎。 */
  attack: number
  phase: 'countdown' | 'live' | 'waiting'
  hits: number
  /** 這一輪的目標；還沒決定為 0。 */
  goal: number
  /** 計時停住時顯示的值（毫秒）。 */
  elapsedMs: number
  /** 計時中：計時為 0 的那一刻；停住（倒數、等待、比賽打完）時為 null。 */
  startedAt: number | null
  /** 倒數中：倒數結束的那一刻；其他時候為 null。 */
  countdownEndsAt: number | null
  /** 各隊進攻那一輪的用時與目標（索引是進攻方），還沒打完的是 null。 */
  times: [number | null, number | null]
  goals: [number | null, number | null]
}

const pad2 = (n: number) => String(n).padStart(2, '0')
const side = (s: number) => t(s === 0 ? 'team.dragon' : 'team.tiger')

/** 毫秒 → 「01:23.4」（無條件捨去到十分之一秒）。 */
export function formatClock(ms: number): string {
  const tenths = Math.floor(Math.max(0, ms) / 100)
  return `${pad2(Math.floor(tenths / 600))}:${pad2(Math.floor(tenths / 10) % 60)}.${tenths % 10}`
}

/** 此刻（performance.now）的計時。 */
export function roundClockMs(r: RoundUi, now: number): number {
  return r.startedAt === null ? r.elapsedMs : Math.max(0, now - r.startedAt)
}

/** 第一行：「第 1 輪　龍隊進攻」「命中 12 / 20」（目標還沒決定時不顯示）與計時；倒數時是 3、2、1，等待時是「等待隊員」。 */
export function roundStatus(r: RoundUi, now: number): string[] {
  const out = [t('round.status', { no: r.no, side: side(r.attack) })]
  if (r.goal > 0) out.push(t('round.hits', { hits: r.hits, goal: r.goal }))
  if (r.phase === 'countdown') out.push(String(r.countdownEndsAt === null ? 3 : Math.max(1, Math.ceil((r.countdownEndsAt - now) / 1000))))
  else if (r.phase === 'waiting') out.push(t('round.waiting'))
  else out.push(formatClock(roundClockMs(r, now)))
  return out
}

/**
 * 一隊打完的那一輪：「龍隊：01:42.3（20 次，平均 5.12 秒）」；10 分鐘到了還沒達到目標是「龍隊：10:00.0（12 / 20 次，時間到）」；
 * 還沒打是「龍隊：—」。hits 是那一隊的比分（比分就是各隊在自己進攻輪的命中數）。
 */
export function roundLine(s: number, ms: number | null, goal: number | null, hits: number): string {
  if (ms === null || goal === null || goal <= 0) return t('round.none', { side: side(s) })
  const time = formatClock(ms)
  if (hits < goal) return t('round.unfinished', { side: side(s), time, hits, goal })
  return t('round.done', { side: side(s), time, n: goal, avg: (ms / goal / 1000).toFixed(2) })
}

/** 記分板第二行：已經打完的輪（還沒有就是空陣列）。 */
export function finishedLines(r: RoundUi, score: [number, number]): string[] {
  return [0, 1].filter((s) => r.times[s] !== null).map((s) => roundLine(s, r.times[s]!, r.goals[s]!, score[s]!))
}

/** 結果橫幅：勝方（或平手）一行，再各隊一行。 */
export function resultLines(winner: number, r: RoundUi, score: [number, number]): string[] {
  return [winner === 2 ? t('round.draw') : t('round.won', { side: side(winner) }), ...[0, 1].map((s) => roundLine(s, r.times[s]!, r.goals[s]!, score[s]!))]
}
