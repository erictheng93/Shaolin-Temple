import { describe, expect, it } from 'vitest'
import { t } from '../../i18n'
import { actionFailedMessage } from './actionFailed'

describe('actionFailedMessage', () => {
  it('揮空類的原因不提示', () => {
    for (const r of ['out_of_reach', 'missed', 'no_target', 'wrong_sport']) expect(actionFailedMessage(r)).toBeNull()
  })
  it('timeout、no_team、no_match、no_racket、no_ball、empty、not_attacking 有專屬訊息', () => {
    expect(actionFailedMessage('timeout')).toBe(t('action.timeout'))
    expect(actionFailedMessage('no_team')).toBe(t('team.none'))
    expect(actionFailedMessage('no_match')).toBe(t('reason.noMatch'))
    expect(actionFailedMessage('no_racket')).toBe(t('hold.noRacket'))
    expect(actionFailedMessage('no_ball')).toBe(t('hold.noBall'))
    expect(actionFailedMessage('empty')).toBe(t('hold.rackEmpty'))
    expect(actionFailedMessage('not_attacking')).toBe(t('dodge.notAttacking'))
  })
  it('其他原因通用訊息附上 code；沒有原因用通用訊息', () => {
    expect(actionFailedMessage('unsupported_data')).toBe(t('action.failed', { code: 'unsupported_data' }))
    expect(actionFailedMessage()).toBe(t('action.failedUnknown'))
  })
})
