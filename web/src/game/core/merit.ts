import { MERIT_MAX, MERIT_RULES, applyMerit, type MeritReason } from '../world/merit'

const STORAGE_KEY = 'temple.merit'

type MeritStorage = Pick<Storage, 'getItem' | 'setItem'>

/** 本機功德帳本，存在 localStorage；存取失敗一律當作沒有儲存。 */
export class MeritLedger {
  private v = 0
  private readonly storage: MeritStorage | null
  private readonly listeners = new Set<(v: number) => void>()

  constructor(storage?: MeritStorage | null) {
    this.storage = storage === undefined ? defaultStorage() : storage
    this.v = this.load()
  }

  get value(): number {
    return this.v
  }

  /** 依規則增減，回傳新值；值沒變不通知也不寫入。 */
  add(reason: MeritReason): number {
    const next = applyMerit(this.v, MERIT_RULES[reason])
    if (next === this.v) return next
    this.v = next
    try {
      this.storage?.setItem(STORAGE_KEY, String(next))
    } catch {
      // 儲存空間不可用：只保留記憶體中的值
    }
    for (const cb of [...this.listeners]) cb(next)
    return next
  }

  onChange(cb: (v: number) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private load(): number {
    try {
      const raw = this.storage?.getItem(STORAGE_KEY)
      if (raw == null) return 0
      const n = Number(raw)
      if (Number.isNaN(n) || n <= 0) return 0
      return Math.min(MERIT_MAX, Math.floor(n))
    } catch {
      return 0
    }
  }
}

/** 下行 merit 訊息是否要套用：自己的回音一律忽略（本機帳本為準，較舊的回音晚到不可把數字改回去）。 */
export function shouldApplyMeritEcho(selfId: string | null, msgId: string): boolean {
  return selfId === null || msgId !== selfId
}

function defaultStorage(): MeritStorage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}
