import type * as THREE from 'three'
import { AnimationSystem, createAnimState, type AnimState } from '../anim/AnimationSystem'
import { AvatarFactory, type Avatar } from '../render/AvatarFactory'
import { isTitleTrack } from './titles'
import type { Title, PlayerSnapshot } from '../net/protocol'
import { canHoldBroom } from '../render/toolShed'
import { sootLevel } from '../render/Lightning'
import { SPAWN } from './layout'
import { DEFAULT_OUTFIT, normalizeOutfit } from './outfits'
import { REMOTE_MOVE_TIMEOUT_MS, REMOTE_SNAP_DISTANCE, sampleBetween, stepDuration, type Sample } from './interp'
import type { MoverState } from './movement'

export interface RemotePlayer {
  broom: boolean
  id: string
  name: string
  title?: Title
  avatar: Avatar
  anim: AnimState
  /** 衣裝編號（world/outfits.ts）。 */
  outfit: number
  /** 隊伍（0 觀戰、1 龍隊、2 虎隊）：選了隊的衣服換成隊伍顏色。 */
  team: number
  /** 手上拿的東西（0 沒有、1 羽球拍），來自伺服器的 hold。 */
  hold: number
  x: number
  z: number
  heading: number
  /** 房內短編號，moves／sync 以此指稱。 */
  n: number
  /** 插值的兩個端點：收到新位置當下的顯示位置，與預計走到新位置的時間點。 */
  from: Sample
  to: Sample
  serverMoving: boolean
  /** 最近一次收到此玩家位置的時間（毫秒），給停止看門狗用。 */
  lastMoveAt: number
  zone: string
  /**
   * 正在做鎖定移動的動作直到此時間（毫秒）。期間不播走路、不打斷動作片段：動作訊息是立即轉送，
   * 對方最後一筆位置要等下一個 tick 才到，這段「走完最後一小段」不應該把跪拜或上香的動畫取消。
   */
  lockedUntil: number
}

export interface LocalPlayer {
  title?: Title
  avatar: Avatar
  /** 衣裝編號（world/outfits.ts）。 */
  outfit: number
  /** 隊伍（0 觀戰、1 龍隊、2 虎隊）。 */
  team: number
  /** 手上拿的東西（0 沒有、1 羽球拍）。 */
  hold: number
  anim: AnimState
  mover: MoverState
  /** 鎖住移動直到此時間（毫秒），由需要定身的動作設定。 */
  lockedUntil: number
}

const LABEL_LIMIT = 12

const CULL_INTERVAL_S = 0.5

/**
 * 管理所有玩家的角色物件與動畫。遠端玩家收到新位置時，從目前顯示的位置等速走過去，花的時間等於位置更新的間隔，
 * 並只顯示距離最近的 maxVisible 人，限制繪製量。
 */
export class Players {
  readonly local: LocalPlayer
  readonly remotes = new Map<string, RemotePlayer>()
  private factory: AvatarFactory
  private cullTimer = 0
  /** 離本機玩家這個距離內的角色用完整模型並投影，其餘用低面數模型（由動態畫質調整）。 */
  nearRadius = 14
  /** 本機玩家所在場景；只顯示同場景的遠端玩家。 */
  localZone = 'courtyard'
  private npcs: Array<{ avatar: Avatar; anim: ReturnType<typeof createAnimState>; zone: string }> = []
  /** 被雷劈而焦黑的角色：焦黑到何時（performance.now 毫秒），每幀由 sootLevel 算出深淺，恢復後移除。 */
  private soot = new Map<Avatar, number>()
  /** 復用篩選陣列，避免 cull() 每半秒分配新陣列。 */
  private cullList: RemotePlayer[] = []

  constructor(
    private readonly parent: THREE.Object3D,
    private readonly anim: AnimationSystem,
    public maxVisible: number,
    localOutfit = DEFAULT_OUTFIT,
  ) {
    this.factory = new AvatarFactory(parent)
    const outfit = normalizeOutfit(localOutfit)
    const avatar = this.factory.create({ name: '', outfit, local: true })
    parent.add(avatar.root)
    this.local = {
      avatar,
      outfit,
      team: 0,
      hold: 0,
      anim: createAnimState(),
      mover: { x: SPAWN.x, z: SPAWN.z, heading: SPAWN.heading, target: null },
      lockedUntil: 0,
    }
    this.syncLocalTransform()
  }

  lateralMotion(name: 'flash_step_left' | 'flash_step_right', progress: number): number {
    return this.factory.lateralMotion(name, progress)
  }

  get count(): number {
    return this.remotes.size + 1
  }

  /** 房內短編號 → 遠端玩家（不含自己）。 */
  private readonly byN = new Map<number, RemotePlayer>()

  upsert(p: PlayerSnapshot, now = performance.now()): RemotePlayer {
    const existing = this.remotes.get(p.id)
    if (existing) {
      if (existing.n !== p.n) {
        this.byN.delete(existing.n)
        existing.n = p.n
        this.byN.set(p.n, existing)
      }
      existing.broom = p.broom ?? false
      existing.zone = p.zone ?? 'courtyard'
      // 同一個 id 的快照帶了不同的名字：以快照為準（v4 的改名走 name 訊息，這裡只是保險）。
      if (p.name !== existing.name) {
        existing.name = p.name
        existing.avatar.setName(p.name)
      }
      const outfit = normalizeOutfit(p.outfit)
      if (p.outfit !== undefined && outfit !== existing.outfit) {
        existing.outfit = outfit
        existing.avatar.setOutfit(outfit)
      }
      if (p.team !== undefined) this.setTeam(p.id, p.team)
      if (p.hold !== undefined) this.setHold(p.id, p.hold)
      this.setTitle(p.id, p.title)
      this.setMerit(p.id, p.merit ?? 0)
      this.rename(p.id, p.name)
      this.snapTo(existing, p.x, p.z, p.heading, now)
      return existing
    }
    const outfit = normalizeOutfit(p.outfit)
    const avatar = this.factory.create({ name: p.name, outfit, local: false })
    this.parent.add(avatar.root)
    const r: RemotePlayer = {
      broom: p.broom ?? false,
      id: p.id,
      name: p.name,
      avatar,
      outfit,
      team: 0,
      hold: 0,
      anim: createAnimState(),
      x: p.x,
      z: p.z,
      heading: p.heading,
      n: p.n,
      from: { x: p.x, z: p.z, heading: p.heading, t: now },
      to: { x: p.x, z: p.z, heading: p.heading, t: now },
      serverMoving: false,
      lastMoveAt: now,
      zone: p.zone ?? 'courtyard',
      lockedUntil: 0,
    }
    this.remotes.set(p.id, r)
    this.byN.set(p.n, r)
    this.setTitle(p.id, p.title)
    this.setMerit(p.id, p.merit ?? 0)
    if (p.team !== undefined) this.setTeam(p.id, p.team)
    if (p.hold !== undefined) this.setHold(p.id, p.hold)
    this.cullTimer = CULL_INTERVAL_S // 下一幀重新計算可見性
    return r
  }

  /** 遠端玩家改名：更新名字與名牌（舊名牌貼圖立即釋放）。不認得的 id 或名字沒變時回傳 false。 */
  rename(id: string, name: string): boolean {
    const r = this.remotes.get(id)
    if (!r || r.name === name) return false
    r.name = name
    r.avatar.setName(name)
    return true
  }

  remove(id: string): void {
    const r = this.remotes.get(id)
    if (!r) return
    r.avatar.dispose()
    this.soot.delete(r.avatar)
    this.remotes.delete(id)
    if (this.byN.get(r.n) === r) this.byN.delete(r.n)
  }

  clearRemotes(): void {
    for (const r of this.remotes.values()) {
      r.avatar.dispose()
      this.soot.delete(r.avatar)
    }
    this.remotes.clear()
    this.byN.clear()
  }

  /** 以短編號套用 moves 的一筆（增量，插值）；對照不到的編號（含自己）忽略。 */
  setRemoteTargetByN(n: number, x: number, z: number, heading: number, moving: boolean, now: number): void {
    const r = this.byN.get(n)
    if (r) this.pushSample(r, x, z, heading, moving, now)
  }

  /** 以短編號套用 sync 的一筆：直接套用位置、面向與移動狀態，不插值。 */
  /**
   * 本機先行的推擠：把遠端玩家在畫面上平移到 (x, z)，插值的兩個端點一起平移。
   * 只是先讓畫面不重疊，實際位置仍以伺服器之後送來的 moves 為準。
   */
  nudgeRemoteByN(n: number, x: number, z: number): void {
    const r = this.byN.get(n)
    if (!r) return
    const dx = x - r.x
    const dz = z - r.z
    r.x = x
    r.z = z
    r.from = { ...r.from, x: r.from.x + dx, z: r.from.z + dz }
    r.to = { ...r.to, x: r.to.x + dx, z: r.to.z + dz }
  }

  syncRemoteByN(n: number, x: number, z: number, heading: number, moving: boolean, now: number): void {
    const r = this.byN.get(n)
    if (!r) return
    this.snapTo(r, x, z, heading, now)
    r.serverMoving = moving
  }

  /** 以字串 id 套用單筆位置（舊的 move 訊息）。 */
  setRemoteTarget(id: string, x: number, z: number, heading: number, moving: boolean, now: number): void {
    const r = this.remotes.get(id)
    if (r) this.pushSample(r, x, z, heading, moving, now)
  }

  private pushSample(r: RemotePlayer, x: number, z: number, heading: number, moving: boolean, now: number): void {
    r.serverMoving = moving
    if (Math.hypot(x - r.x, z - r.z) > REMOTE_SNAP_DISTANCE) {
      this.snapTo(r, x, z, heading, now)
      return
    }
    // 從目前顯示的位置出發，位置永遠連續；等速移動且更新間隔穩定時，剛好在下一筆到達時走到，速度恆定。
    this.place(r, now)
    r.from = { x: r.x, z: r.z, heading: r.heading, t: now }
    r.to = { x, z, heading, t: now + stepDuration(now - r.lastMoveAt) }
    r.lastMoveAt = now
  }

  /** 把顯示位置更新到 now。 */
  private place(r: RemotePlayer, now: number): void {
    sampleBetween(r.from, r.to, now, r)
  }

  /** 不插值，直接放到指定位置（兩筆樣本相同）。 */
  private snapTo(r: RemotePlayer, x: number, z: number, heading: number, now: number): void {
    r.x = x
    r.z = z
    r.heading = heading
    r.from = { x, z, heading, t: now }
    r.to = r.from
    r.lastMoveAt = now
  }

  /** 遠端玩家切換場景：直接移到新位置，不做插值。 */
  setRemoteZone(id: string, zone: string, x: number, z: number, heading: number, now: number): void {
    const r = this.remotes.get(id)
    if (!r) return
    r.zone = zone
    this.snapTo(r, x, z, heading, now)
    r.serverMoving = false
    this.cullTimer = CULL_INTERVAL_S
  }

  /** 遠端玩家被撞飛：設定位移起訖點、時間區間與鎖定。 */
  applyKnock(r: RemotePlayer, fromX: number, fromZ: number, toX: number, toZ: number, startAt: number, endAt: number): void {
    r.from = { x: fromX, z: fromZ, heading: r.heading, t: startAt }
    r.to = { x: toX, z: toZ, heading: r.heading, t: endAt }
    r.serverMoving = false
    r.lastMoveAt = startAt
    sampleBetween(r.from, r.to, startAt, r)
  }

  /** 本機玩家切換場景後立即重新計算可見性。 */
  setLocalZone(zone: string): void {
    this.localZone = zone
    for (const npc of this.npcs) npc.avatar.root.visible = npc.zone === zone
    this.cull()
  }

  /**
   * 加一尊不會走動的 NPC（本機物件，不經網路）。用玩家同一套公仔與批次繪製，不增加 draw call。
   * y 是腳底高度（站在台子或凳子上時用）。回傳控制名牌與點頭的方法。
   */
  addNpc(o: { name: string; outfit: number; zone: string; x: number; y: number; z: number; heading: number }) {
    const avatar = this.factory.create({ name: o.name, outfit: o.outfit, local: false })
    avatar.root.position.set(o.x, o.y, o.z)
    avatar.root.rotation.y = o.heading
    avatar.root.visible = o.zone === this.localZone
    avatar.setLabelVisible(true)
    this.parent.add(avatar.root)
    const npc = { avatar, anim: createAnimState(), zone: o.zone }
    this.npcs.push(npc)
    return { setName: avatar.setName, nod: () => this.anim.play(npc.anim, 'nod', performance.now(), 900) }
  }

  syncLocalTransform(): void {
    const { root } = this.local.avatar
    root.position.set(this.local.mover.x, 0, this.local.mover.z)
    root.rotation.y = this.local.mover.heading
  }

  /** 在玩家頭上顯示對話泡泡；playerId 為 null 代表本機玩家，找不到的遠端玩家忽略。 */
  say(playerId: string | null, text: string, until: number): void {
    const avatar = playerId === null ? this.local.avatar : this.remotes.get(playerId)?.avatar
    avatar?.say(text, until)
  }

  /** 更換衣裝；playerId 為 null 代表本機玩家，找不到的遠端玩家忽略。無效值當成預設衣裝。回傳是否有改變。 */
  setOutfit(playerId: string | null, outfit: number): boolean {
    const p = playerId === null ? this.local : this.remotes.get(playerId)
    if (!p) return false
    const o = normalizeOutfit(outfit)
    if (o === p.outfit) return false
    p.outfit = o
    p.avatar.setOutfit(o)
    return true
  }

  setTitle(playerId: string | null, title?: Title): boolean {
    const p = playerId === null ? this.local : this.remotes.get(playerId)
    const known = title && isTitleTrack(title.track) ? title : undefined
    if (!p || (p.title?.track === known?.track && p.title?.tier === known?.tier)) return false
    p.title = known
    p.avatar.setTitle(known)
    return true
  }

  /** 設定頭上名牌的功德（playerId 為 null 是本機玩家，找不到的遠端玩家忽略）。 */
  setMerit(playerId: string | null, merit: number): void {
    const p = playerId === null ? this.local : this.remotes.get(playerId)
    p?.avatar.setMerit(merit)
  }

  /** 語言切換：全部名牌重畫（第二行的文字隨語言變）。 */
  refreshLabels(): void {
    this.local.avatar.refreshLabel()
    for (const r of this.remotes.values()) r.avatar.refreshLabel()
  }

  /** 設定隊伍（0 觀戰、1 龍隊、2 虎隊；playerId 為 null 是本機玩家）：衣服換成隊伍顏色。不認得的值當觀戰。回傳是否改變。 */
  setTeam(playerId: string | null, team: number): boolean {
    const p = playerId === null ? this.local : this.remotes.get(playerId)
    if (!p) return false
    const t = team === 1 || team === 2 ? team : 0
    if (t === p.team) return false
    p.team = t
    p.avatar.setTeam(t)
    return true
  }

  /** 設定手上拿的東西（0 沒有、1 羽球拍；playerId 為 null 是本機玩家）：拿在手上顯示。不認得的值當 0。回傳是否改變。 */
  setHold(playerId: string | null, item: number): boolean {
    const p = playerId === null ? this.local : this.remotes.get(playerId)
    if (!p) return false
    const h = item === 1 ? 1 : 0
    if (h === p.hold) return false
    p.hold = h
    p.avatar.setHold(h)
    return true
  }

  /** 被雷劈：焦黑到 until（performance.now 毫秒），最後 2 秒漸漸恢復（playerId 為 null 是本機玩家，找不到的遠端玩家忽略）。 */
  setSoot(playerId: string | null, until: number): void {
    const p = playerId === null ? this.local : this.remotes.get(playerId)
    if (p) this.soot.set(p.avatar, until)
  }

  /** 伺服器廣播的遠端玩家衣裝。只作用於遠端玩家：本機玩家（含自己的回音）與未知 id 都忽略。回傳是否有改變。 */
  setRemoteOutfit(playerId: string, outfit: number): boolean {
    return this.remotes.has(playerId) && this.setOutfit(playerId, outfit)
  }

  /** 每幀更新。回傳是否仍有動態需要重繪。riderLookup 存在時，騎車中的玩家以車的位置與面向擺放、不播走路。 */
  update(
    now: number,
    dt: number,
    t: number,
    riderLookup?: (playerId: string) => { x: number; z: number; heading: number } | null,
  ): boolean {
    let active = false
    for (const [avatar, until] of this.soot) {
      avatar.setSoot(sootLevel(until, now))
      if (now >= until) this.soot.delete(avatar)
      else active = true
    }
    for (const r of this.remotes.values()) {
      const car = riderLookup?.(r.id)
      if (car) {
        this.snapTo(r, car.x, car.z, car.heading, now)
        r.anim.moving = false
        if (r.anim.clip !== 'ride' && r.anim.clip !== 'knocked' && r.anim.clip !== 'knockedLong') {
          this.anim.play(r.anim, 'ride', now, Infinity)
        }
      } else {
        // 只清騎乘動畫：騎車時每幀 snapTo 到車上，端點已是車的位置；同一批收到的下車落點（pushSample）不可蓋掉。
        if (r.anim.clip === 'ride') r.anim.clip = null
        // 看門狗：移動中卻太久沒收到位置（對方切到背景、封包遺失），視為已停止。
        if (r.serverMoving && now - r.lastMoveAt > REMOTE_MOVE_TIMEOUT_MS) r.serverMoving = false
        this.place(r, now)
        // 還沒走到最新位置時也要播走路動畫（停止訊息到達後仍有最後一小段路）。
        const arriving = now < r.to.t && (r.from.x !== r.to.x || r.from.z !== r.to.z)
        r.anim.moving = now < r.lockedUntil ? false : r.serverMoving || arriving
      }
      if (!r.avatar.root.visible) continue
      r.avatar.setBroomVisible(r.broom && r.zone === 'courtyard' && !car && canHoldBroom(r.anim.clip))
      r.avatar.root.position.set(r.x, 0, r.z)
      r.avatar.root.rotation.y = r.heading
      this.anim.apply(r.avatar, r.anim, now, dt, t)
      if (this.anim.isActive(r.anim, now)) active = true
      if (r.avatar.tickBubble(now)) active = true
    }

    this.syncLocalTransform()
    this.anim.apply(this.local.avatar, this.local.anim, now, dt, t)
    for (const npc of this.npcs) if (npc.avatar.root.visible) this.anim.apply(npc.avatar, npc.anim, now, dt, t)
    if (this.anim.isActive(this.local.anim, now)) active = true
    if (this.local.avatar.tickBubble(now)) active = true

    this.cullTimer += dt
    if (this.cullTimer >= CULL_INTERVAL_S) {
      this.cullTimer = 0
      this.cull()
    }
    this.factory.sync(this.local.mover.x, this.local.mover.z, this.nearRadius)
    return active
  }

  /** 依距離決定哪些遠端玩家要畫出來、哪些要顯示名牌。 */
  private cull(): void {
    const { x, z } = this.local.mover
    this.cullList.length = 0
    for (const r of this.remotes.values()) {
      if (r.zone === this.localZone) this.cullList.push(r)
      else r.avatar.root.visible = false
    }
    const len = this.cullList.length
    if (len > this.maxVisible || len > LABEL_LIMIT) {
      this.cullList.sort((a, b) => (a.x - x) ** 2 + (a.z - z) ** 2 - ((b.x - x) ** 2 + (b.z - z) ** 2))
    }
    for (let i = 0; i < len; i++) {
      const r = this.cullList[i]!
      r.avatar.root.visible = i < this.maxVisible
      r.avatar.setLabelVisible(i < LABEL_LIMIT)
    }
  }

  dispose(): void {
    this.clearRemotes()
    // NPC 的名牌貼圖與材質是各自獨有的（不在共用 tracker），要逐一釋放
    for (const npc of this.npcs) npc.avatar.dispose()
    this.npcs.length = 0
    this.local.avatar.dispose()
    this.factory.dispose()
  }
}
