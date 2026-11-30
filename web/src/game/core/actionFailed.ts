import { t, type MessageKey } from '../../i18n'

/**
 * 運動動作被規則拒絕但不提示的原因：本機動畫照播，看起來就是揮空（設計 00 第 5 節）。
 * wrong_sport 是按鍵與比賽狀態短暫不同步（剛換運動、剛結束），也不提示。
 */
const SILENT_REASONS = new Set(['out_of_reach', 'missed', 'no_target', 'wrong_sport'])
/** 有專屬訊息的原因。 */
const REASON_KEYS = new Map<string, MessageKey>([
  ['timeout', 'action.timeout'],
  ['no_team', 'team.none'],
  ['no_match', 'reason.noMatch'],
  ['no_racket', 'hold.noRacket'],
  ['no_ball', 'hold.noBall'],
  ['empty', 'hold.rackEmpty'],
  ['not_attacking', 'dodge.notAttacking'],
])

/**
 * 動作 ack 失敗的提示；null 表示不提示。timeout（本機逾時）、no_team、no_match、no_racket、no_ball（籃球沒持球就投）、empty（球拍架空了）、not_attacking（躲避球的防守方撿球）有專屬訊息，
 * 其餘（unknown_action、unsupported_data…）通用訊息附上原始 code。
 */
export function actionFailedMessage(reason?: string): string | null {
  if (reason && SILENT_REASONS.has(reason)) return null
  const key = reason ? REASON_KEYS.get(reason) : undefined
  if (key) return t(key)
  return reason ? t('action.failed', { code: reason }) : t('action.failedUnknown')
}
