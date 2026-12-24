import * as THREE from 'three'
import { t, type MessageKey } from '../i18n'
import { AnimationSystem } from './anim/AnimationSystem'
import { AudioManager } from './audio/AudioManager'
import { clearAuth, type StoredAuth } from './core/auth'
import { Emitter } from './core/Emitter'
import { frameCap, isLowBattery } from './core/frameCap'
import { debugPosition, type DebugPosition } from './core/position'
import { normalizeName } from './core/names'
import { decideRename, isRenamePending } from './core/rename'
import { ADAPTIVE_LEVELS, AdaptiveQuality } from './core/AdaptiveQuality'
import { ApproachFlow } from './core/approachFlow'
import { retimePlayerAction } from './core/retime'
import { MeritLedger, shouldApplyMeritEcho } from './core/merit'
import { applyBroomMessage, broomInteract, pickBroomRecipient } from './core/broom'
import { ZoneFade } from './core/zoneTransition'
import { effectivePreset, readDeviceInfo, readNetworkInfo, resolveQuality, saveSettings, type QualityLevel, type QualityPreset, type Settings } from './core/settings'
import { ActionRegistry } from './gameplay/ActionRegistry'
import { gameplayModules } from './gameplay/modules'
import type { GameEvents, GameplayApi } from './gameplay/types'
import { InputController } from './input/InputController'
import { NetworkClient, type ConnectionStatus } from './net/NetworkClient'
import { titleKey } from './world/titles'
import { sanitizeChat, type AuthKind, type BroomOp, type ServerMessage } from './net/protocol'
import { BellStriker } from './render/BellStriker'
import { ResourceTracker } from './render/ResourceTracker'
import { buildHallScene, type HallScene } from './render/HallScene'
import { IncenseSystem } from './render/IncenseSystem'
import { buildArenaScene, type ArenaScene } from './render/ArenaScene'
import { ArenaState } from './core/arenaState'
import { actionFailedMessage } from './core/actionFailed'
import { BallMesh } from './render/BallMesh'
import { SportsProps } from './render/sportsProps'
import { Sports } from './sports/Sports'
import type { RoundUi } from './sports/roundUi'
import { DIZZY_MS } from './gameplay/modules/dodgeball'
import { ARENA_LAYOUTS, normalizeArenaLayout } from './world/arena'
import { SPORT_ACTIONS } from './world/sports/match'
import { HALL_ENV, OUTDOOR_ENV, SceneRenderer } from './render/SceneRenderer'
import { DAY_MS, nightExposure, skyClock } from './core/skyClock'
import { doubleFlash, flashIntensity, flashesBetween, storm, thunderDelayMs } from './core/weather'
import { Rain } from './render/Rain'
import { Lightning, SOOT_MS } from './render/Lightning'
import { BELL_HALL_LOWPASS_HZ } from './world/bell'
import { buildTempleScene, type TempleScene } from './render/TempleScene'
import { canHoldBroom, poseHeldBroom } from './render/toolShed'
import { TOOL_SHED_ENTRANCE } from './world/layout'
import { CarFleet } from './render/CarFleet'
import { resolveMove, type Body } from './world/collide'
import { BOOTH_NPC, sessionState } from './world/vehicles'
import { Vehicles, type RideUi } from './vehicles/Vehicles'
import { VehicleAudio } from './vehicles/sfx'
import { handleKnock, type KnockFlight } from './vehicles/knock'
import { resolveCollisions, stepMover, type MoveConfig } from './world/movement'
import { findPath, type Point } from './world/pathfind'
import { normalizeOutfit } from './world/outfits'
import { isKnockDriver } from './world/merit'
import { Players } from './world/Players'
import type { SpotContext } from './world/worship'
import { CENSERS, ZONES, entryCamera, isZoneId, pitchRange, portalApproach, portalAt, portalForTap, type CameraPose, type Portal, type Pose, type ZoneId } from './world/zones'

export interface UiAction {
  id: string
  label: string
  glyph?: string
  cooldownMs: number
  /** 冷卻結束的時間（performance.now 毫秒），UI 自行計算倒數。 */
  readyAt: number
  /** 目前場景不能用時的原因（按鈕變暗，按下時提示）；可用時沒有這個欄位。 */
  unavailable?: string
}

/** 聊天紀錄的一則（收到伺服器廣播當下建立，name 在當下解析）。 */
export interface ChatEntry {
  /** 本機流水號，給列表 key。 */
  seq: number
  id: string
  name: string
  text: string
  /** 伺服器 Unix 毫秒。 */
  at: number
  /** 收到的時間（performance.now 毫秒），UI 用來淡出舊訊息。 */
  seen: number
  self: boolean
}

/** sendChat 的結果；empty 與 sent 之外都由 UI 提示。 */
export type ChatSendResult = 'sent' | 'empty' | 'rate' | 'offline'

const CHAT_LOG_MAX = 30
const CHAT_BUBBLE_MS = 6000

/**
 * 伺服器 error 的 code 對應的訊息；未列出的 code 顯示通用訊息（不顯示伺服器的英文 message）。
 * code 來源：server/src（connection.rs、room.rs）與 web/scripts/mock-server.mjs。
 */
const SERVER_ERRORS = new Map<string, MessageKey>([
  ['unsupported_version', 'server.unsupportedVersion'],
  ['invalid_zone', 'server.invalidZone'],
  ['broom_unavailable', 'garden.unavailable'],
  ['car_unavailable', 'server.carUnavailable'],
  ['booth_crowded', 'server.boothCrowded'],
  ['claim_cooldown', 'server.claimCooldown'],
  ['dismount_first', 'server.dismountFirst'],
  ['session_closed', 'server.sessionClosed'],
  ['rate_limited', 'server.rateLimited'],
  ['need_teams', 'server.needTeams'],
])

/** 給 Vue 的低頻狀態摘要。遊戲核心只在內容改變時推送；字串在推送當下以目前語言解析。 */
export interface UiState {
  unlockedTitles: Record<string, number>
  selectedTitle: string | null
  status: ConnectionStatus
  networkEnabled: boolean
  room: string | null
  online: number
  quality: QualityLevel
  /** 動態畫質目前的等級（0 為完整）與最大等級。 */
  adaptive: { level: number; max: number }
  contextLost: boolean
  /** 場景切換中（畫面淡出黑幕）。 */
  fading: boolean
  zone: ZoneId
  /** 本機玩家目前的衣裝編號（world/outfits.ts）。 */
  outfit: number
  /** 身份：連線前沿用本機的登入狀態，連線後以伺服器的 welcome.auth 為準。 */
  auth: AuthKind
  actions: UiAction[]
  chat: ChatEntry[]
  stats: Array<{ key: string; label: string; value: string | number }>
  gardening: { nearShed: boolean; shedOpen: boolean; hasBroom: boolean; canRelease: boolean; recipient: string | null; canSweep: boolean; stroke: number }
  ride: RideUi
  /** 演武場的佈置與可選清單；只在演武場時非 null。 */
  arena: { layout: number; layouts: Array<{ id: number; label: string }> } | null
  /**
   * 演武場的比賽與隊伍；只在演武場時非 null。canStart：目前的佈置有比賽規則（顯示開始／結束按鈕）。
   * sport 是運動名稱（已翻譯）；target 是獲勝分數、secsLeft 是剩下的秒數（沒有就是 null）；myTeam 0 觀戰、1 龍、2 虎；
   * serving 是羽球等待發球時的發球方（0 龍、1 虎），其他時候為 null；
   * result 是剛分出的結果（winner 0 龍、1 虎、2 平手；躲避球另帶最後一則 round 給橫幅），顯示 8 秒後變回 null；
   * round 是躲避球目前這一輪（sports/roundUi.ts，時間已換成 performance.now 的時基），其他運動為 null。
   */
  match: {
    on: boolean
    canStart: boolean
    sport: string
    score: [number, number]
    target: number | null
    secsLeft: number | null
    myTeam: number
    serving: number | null
    result: { winner: number; score: [number, number]; round: RoundUi | null } | null
    round: RoundUi | null
  } | null
  /**
   * pos：本機玩家的場景與座標（取整到 0.1 公尺），只在開啟「顯示效能資訊」時帶出；
   * 沒開時為 null，走路不會讓 UiState 的內容改變而多推送。
   */
  perf: {
    fps: number
    frameMs: number
    calls: number
    triangles: number
    rttMs: number | null
    pos: DebugPosition | null
    carCorrectionP95?: number | null
  }
}

export interface GameCoreOptions {
  canvas: HTMLCanvasElement
  settings: Settings
  wsUrl?: string
  onUi(state: UiState): void
  onToast(message: string): void
  /** 自己的名字確定了（伺服器清理後的結果，或離線模式直接生效）；Vue 據此同步設定。 */
  onNameChanged?(name: string): void
}

/** Battery Status API（Chromium 才有）的最小介面。 */
interface BatteryManagerLike extends EventTarget {
  charging: boolean
  level: number
}

const SWEEP_STROKE_MS = 740
const SWEEP_MS = 3 * SWEEP_STROKE_MS
const MOVE_SPEED = 3.2
const SFX_HEARING_RANGE = 28
const UI_PUSH_MS = 250
/** 伺服器糾正本機位置時，差距小於這個距離（公尺）就滑過去，否則瞬移。 */
const SMOOTH_CORRECTION_M = 1
/** 場景切換：淡出時間與淡入前的停留（毫秒），需與 App.vue 的 CSS 過場一致。 */
const FADE_MS = 400
const FADE_HOLD_MS = 150

interface ZoneSceneRef {
  root: THREE.Object3D
  walkSurface: THREE.Object3D
}
interface ZoneView {
  /** 第一次進入時建立場景並加進 renderer.scene；之後回傳同一個。 */
  ensure(): ZoneSceneRef
  env: typeof HALL_ENV | typeof OUTDOOR_ENV
  indoor: boolean
}

/** 開發用：網址加 ?sky=<天數> 固定天色與季節（整數部分 0 春～3 冬，小數部分 0 午夜、0.5 正午），例如 ?sky=2.5 是秋天正午。 */
const SKY_DEBUG = import.meta.env.DEV && new URLSearchParams(location.search).has('sky')
  ? Number(new URLSearchParams(location.search).get('sky')) * DAY_MS
  : null

/** 開發用：網址加 ?storm=<0～1> 固定暴雨強度（?storm=1 強制暴雨，遠處閃電整天都有）。 */
const STORM_DEBUG = import.meta.env.DEV && new URLSearchParams(location.search).has('storm')
  ? Math.min(1, Math.max(0, Number(new URLSearchParams(location.search).get('storm')) || 0))
  : null

/** 雨絲數量上限（暴雨強度 1 時）：依畫質；動態畫質降級時再減半。 */
const RAIN_CAP: Record<QualityLevel, number> = { low: 400, medium: 900, high: 1800 }
/** 自己被劈時鏡頭震動的時間。 */
const STRUCK_SHAKE_MS = 300
/** 遠雷的音量；殿內的再乘 THUNDER_HALL_GAIN 並低通（同殿內鐘聲）。 */
const THUNDER_FAR_GAIN = 0.55
const THUNDER_HALL_GAIN = 0.6

const moveConfigFor = (zone: ZoneId): MoveConfig => ({ speed: MOVE_SPEED, bounds: ZONES[zone].bounds, obstacles: ZONES[zone].obstacles })

/**
 * 遊戲核心：擁有所有子系統，並負責它們的建立與釋放順序。
 * 渲染頻率（rAF + 畫質幀率上限）與網路頻率（NetworkClient 的 sendHz）分開管理。
 */
export class GameCore {
  readonly events = new Emitter<GameEvents>()
  private renderer: SceneRenderer
  private tracker = new ResourceTracker()
  private temple: TempleScene
  /** 殿內場景：第一次進殿時才建立，避免拖慢首次進場。 */
  private hall: HallScene | null = null
  /** 演武場：第一次走進去時才建立。 */
  private arena: ArenaScene | null = null
  /** 演武場目前的佈置（全房共用，不論人在哪個場景都記住；場景還沒建立時建立後套用）。 */
  private readonly arenaState = new ArenaState((n) => {
    this.arena?.setLayout(n)
    this.wake()
    this.pushUi(true)
  })
  /** welcome 之後補送的 arena 不提示（performance.now() 的截止時間）。 */
  private arenaQuietUntil = 0
  private zone: ZoneId = 'courtyard'
  /** 各場景的顯示設定：新增場景只要在這裡加一筆。 */
  private readonly zoneViews: Record<ZoneId, ZoneView> = {
    courtyard: {
      ensure: () => this.temple,
      env: OUTDOOR_ENV,
      indoor: false,
    },
    hall: {
      ensure: () => {
        if (!this.hall) {
          this.hall = buildHallScene(this.renderer.renderer, this.tracker, this.assetPreset(), () => this.wake())
          this.renderer.scene.add(this.hall.root)
        }
        return this.hall
      },
      env: HALL_ENV,
      indoor: true,
    },
    arena: {
      ensure: () => {
        if (!this.arena) {
          this.arena = buildArenaScene(this.renderer.renderer, this.tracker, this.assetPreset(), () => this.wake())
          this.renderer.scene.add(this.arena.root)
          this.arena.setLayout(this.arenaState.layout)
        }
        return this.arena
      },
      env: OUTDOOR_ENV,
      indoor: false,
    },
  }
  /** 已經 ensure 過的場景（切換時只切換這些的可見性）。 */
  private readonly builtViews: Partial<Record<ZoneId, ZoneSceneRef>> = {}
  private inPortal = false
  /** 小幅糾正還沒滑完的位移。 */
  private slideX = 0
  private slideZ = 0
  private posTrail: Array<{ t: number; x: number; z: number }> = []
  /** 被人擋住、完全走不動的起始時間。 */
  private blockedSince: number | null = null
  /** 離開各場景前的鏡頭，回來時還原（只用於 restoreCamera 的場景）。 */
  private savedCamera: Partial<Record<ZoneId, CameraPose>> = {}
  /** 尋路尚未走到的轉折點（目前目標在 mover.target）。 */
  private path: Point[] = []
  /** 本機正在進行、鎖定移動的動作 id（鎖定結束後不一定清除，以 lockedUntil 為準）；用來判斷能不能提前結束（endAction）。 */
  private lockedAction: string | null = null
  /** 香爐裡的香與煙（兩個場景共用，只畫目前場景的香爐）。 */
  private incense: IncenseSystem
  /** 鐘亭的撞木（只在庭院顯示）。 */
  private striker: BellStriker
  /** 暴雨的雨絲（只在戶外場景，沒雨時不在場景裡）。 */
  private rain: Rain
  /** 雷擊的閃電本體與頭頂黑煙。 */
  private lightning: Lightning
  /** 目前的暴雨強度（core/weather.ts，或開發用的 ?storm=）。 */
  private stormLevel = 0
  /** 最近一次（看得到的）雷擊開始的時刻（performance.now 毫秒），閃白用。 */
  private strikeFlashAt = -Infinity
  private readonly strikeView = new THREE.Vector3()
  /** 自己被劈時鏡頭震動到何時（performance.now 毫秒）。 */
  private shakeUntil = 0
  /** 遠處閃電已經排過雷聲的時刻（伺服器時間），下一幀從這裡接著找。 */
  private flashScanAt = 0
  /** 動態畫質的等級下限（adaptiveFloor 的快取）：等級高於它表示已降級，雨絲減半。 */
  private adaptiveMin = 0
  /** 演武場比賽的球（Sports 決定畫什麼）。 */
  private ballMesh: BallMesh
  /** 比賽的場邊器材（羽球的球拍架與一籃羽毛球；Sports 決定畫什麼）。 */
  private sportsProps: SportsProps
  /** 演武場的比賽、隊伍與球的外插（離線模式另外自己當伺服器）。 */
  private sports: Sports
  readonly fleet: CarFleet
  private readonly boothNpc: ReturnType<Players['addNpc']>
  private claimUi: { open: boolean; pending: boolean; result: number | null; error: string | null } = { open: false, pending: false, result: null, error: null }
  readonly vehicles: Vehicles
  private lastPortalToastAt = -Infinity
  private readonly zoneFade = new ZoneFade(FADE_MS, FADE_HOLD_MS)
  private get fading(): boolean {
    return this.zoneFade.active
  }
  private anim = new AnimationSystem()
  private players: Players
  private input: InputController
  private net: NetworkClient
  /** 本機功德帳本（localStorage）；本機為準，伺服器只負責轉送給其他人看。 */
  private unlockedTitles: Record<string, number> | null = null
  private merit = new MeritLedger()
  private audio = new AudioManager()
  private actions = new ActionRegistry()
  /**
   * 走向定點、抵達後才開始的動作（approach）與定點上的就位等候（startWait）；
   * 玩家自己移動、點擊地面、按動作、切換場景等時取消（取消原因見 ApproachCancel）。
   */
  private approach = new ApproachFlow({
    actions: this.actions,
    position: () => this.players.local.mover,
    standAt: (pose) => this.standAt(pose),
    begin: (id, pose) => this.beginAction(id, pose),
    walkTo: (pose) => this.walkTo(pose),
    toast: (text) => this.opts.onToast(text),
  })
  private uninstallers: Array<() => void> = []
  private moveCfg!: MoveConfig
  private vehicleAudio: VehicleAudio
  private knockFlight: KnockFlight | null = null
  /** 虛擬搖桿的類比向量（螢幕座標：x 右、y 下，長度 0～1）；非零時優先於鍵盤。 */
  private stickX = 0
  private stickY = 0
  private raycaster = new THREE.Raycaster()
  private marker: THREE.Mesh
  private markerUntil = 0

  private settings: Settings
  private quality: QualityLevel
  /** 目前畫質對應的預設（自動畫質在慢速網路或資料節省時，貼圖與神像已降級）。 */
  private preset: QualityPreset
  private raf = 0
  private lastTime = 0
  private lastRender = 0
  private startTime = performance.now()
  private adaptive: AdaptiveQuality
  private lastInputAt = performance.now()
  private dirty = true
  private snapCamera = true
  private paused = false
  private contextLost = false
  private flashDistance = 0
  private wasMoving = false
  private disposed = false
  private lowBattery = false
  private battery: BatteryManagerLike | null = null

  private room: string | null = null
  private selfId: string | null = null
  /** 自己目前的名字（伺服器確認過的；離線模式為本機設定）。 */
  private selfName = ''
  /** 送出改名的時間（頻率限制用）。 */
  private lastRenameAt = -Infinity
  /** 等伺服器回報 name 的改名是何時送出的；收到回報後重設。超過 RENAME_PENDING_MS 自動不算等待中（不需計時器）。 */
  private renameSentAt = -Infinity
  private auth: AuthKind = 'guest'
  /** 自己的房內短編號；sync 中出現它代表伺服器校正了自己的位置。 */
  private selfN = -1
  private chatLog: ChatEntry[] = []
  private chatSeq = 0
  private serverOffset = 0
  /** 伺服器廣播的廟會手動狀態；null＝依時鐘。每次 welcome 重設（有手動狀態時伺服器會在 welcome 後補送）。 */
  private fairOverride: boolean | null = null
  private rtt: number | null = null
  private stats = new Map<string, { label: MessageKey; value: string | number }>()
  private uiTimer: ReturnType<typeof setInterval>
  private lastUiStatus: ConnectionStatus | '' = ''
  private lastUiNetworkEnabled = false
  private lastUiRoom: string | null = null
  private lastUiOnline = -1
  private lastUiQuality: QualityLevel | '' = ''
  private lastUiAdaptiveLevel = -1
  private lastUiContextLost = false
  private lastUiFading = false
  private lastUiZone: ZoneId | '' = ''
  private lastUiOutfit = -1
  private lastUiAuth: AuthKind = 'guest'
  private lastUiChatLen = 0
  private lastUiStatsSize = -1
  private lastUiPendingCooldowns = 0
  private lastUiPerfFps = -1
  private lastUiPerfFrameMs = -1
  private lastUiPerfCalls = -1
  private lastUiPerfTriangles = -1
  private lastUiPerfRtt: number | null = null
  private lastUiPerfPosKey = ''
  private lastUiPerfCorrectionP95: number | null | undefined = undefined
  private shedOpen = false
  private displayedRecipient: string | null = null
  private hasBroom = false
  private sweepStart: number | null = null
  private gardeningPrompt = false
  private readonly promptPoint = new THREE.Vector3()
  private lastGardeningKey = ''
  private lastUiRideKey = ''
  private lastUiMatchKey = ''
  private frames = 0
  private frameMsSum = 0
  private fps = 0
  private frameMs = 0
  private fpsWindowStart = performance.now()
  private readonly isTouch = readDeviceInfo().coarse

  constructor(private readonly opts: GameCoreOptions) {
    this.settings = opts.settings
    this.quality = resolveQuality(opts.settings.quality)
    // 自動畫質且為觸控裝置：固定從等級 1 起、最高也只到等級 1。幀率有上限時「順暢」量不出 GPU 餘裕，升到完整解析度只是多發熱。
    const floor = this.adaptiveFloor(opts.settings)
    this.adaptive = new AdaptiveQuality(floor, floor)
    this.adaptiveMin = floor
    const preset = this.assetPreset()
    this.preset = preset

    // 起始等級的解析度與完整模型範圍（等級 0 時等於預設值）。
    const startLevel = ADAPTIVE_LEVELS[this.adaptive.level]!

    this.renderer = new SceneRenderer(
      opts.canvas,
      preset,
      {
        onContextLost: () => {
          this.cancelSweep()
          this.contextLost = true
          this.stopLoop()
          this.pushUi(true)
        },
        onContextRestored: () => {
          this.contextLost = false
          this.pushUi(true)
          this.wake()
        },
      },
      startLevel.resolution,
    )
    this.renderer.onResize = () => this.wake()

    this.temple = buildTempleScene(this.renderer.renderer, this.tracker, preset, () => this.wake())
    this.renderer.scene.add(this.temple.root)
    this.incense = new IncenseSystem(this.renderer.scene, this.tracker, CENSERS)
    this.striker = new BellStriker(this.renderer.scene, this.tracker)
    this.rain = new Rain(this.renderer.scene, this.tracker)
    this.lightning = new Lightning(this.renderer.scene, this.tracker)
    this.ballMesh = new BallMesh(this.renderer.scene, this.tracker)
    this.sportsProps = new SportsProps(this.renderer.scene, this.tracker)

    const markerGeo = this.tracker.track(new THREE.RingGeometry(0.28, 0.4, 24))
    markerGeo.rotateX(-Math.PI / 2)
    const markerMat = this.tracker.trackMaterial(
      new THREE.MeshBasicMaterial({ color: '#fff6e0', transparent: true, opacity: 0, depthWrite: false }),
    )
    this.marker = new THREE.Mesh(markerGeo, markerMat)
    this.marker.position.y = 0.08
    this.marker.visible = false
    this.renderer.scene.add(this.marker)

    this.players = new Players(this.renderer.scene, this.anim, this.maxVisibleFor(this.quality), opts.settings.outfit)
    this.players.nearRadius = startLevel.nearRadius

    this.input = new InputController(opts.canvas, {
      onTap: (x, y) => this.onTap(x, y),
      onRotate: (dx, dy) => {
        this.renderer.rotate(-dx * 0.006, dy * 0.004)
        this.wake()
      },
      onZoom: (d) => {
        this.renderer.zoom(d)
        this.wake()
      },
      onActivity: () => {
        this.lastInputAt = performance.now()
        // 使用者有操作時順便嘗試恢復被系統中斷的音訊（iOS）。
        if (this.audio.audible && !this.audio.running && !this.paused) void this.audio.resume()
        this.wake()
      },
      onKey: (code) => {
        if (this.shedOpen) return
        if (code === 'KeyE') {
          this.interact()
        } else if (code === 'Space' && this.vehicles.riding === null) {
          // 開車時不跳，也不提示「先下車」
          this.performAction('jump')
        } else if ((code === 'KeyQ' || code === 'KeyR') && this.vehicles.riding === null) {
          this.performAction('flash_step')
        } else if (code === 'KeyF') {
          // 目前運動的主要動作（足球是踢、羽球是擊）；不在演武場或沒有比賽時不做事。
          // 羽球沒拿拍時「擊」不顯示（shown），按了不會執行，所以在這裡先提示
          const id = this.sports.primaryAction()
          const hint = id ? this.sports.primaryHint() : null
          if (hint) this.toast(hint)
          else if (id) this.performAction(id)
        }
      },
    })

    this.watchBattery()

    this.net = new NetworkClient({ url: opts.wsUrl, name: '', outfit: this.players.local.outfit, merit: this.merit.value })
    this.sports = new Sports({
      online: this.net.enabled,
      now: () => performance.now(),
      selfId: () => this.selfId ?? 'local',
      serverOffset: () => this.serverOffset,
      arenaLayout: () => this.arenaState.layout,
      toast: (text) => this.opts.onToast(text),
      play: (name, gain) => this.audio.play(name, gain === undefined ? {} : { gain }),
      poseOf: (id) => {
        if (id === null) return this.players.local.mover
        const r = this.players.remotes.get(id)
        return r && r.zone === this.zone ? r : null
      },
      setTeamLook: (id, team) => {
        if (this.players.setTeam(id, team)) this.wake()
      },
      nameOf: (id) => (id === (this.selfId ?? 'local') ? this.selfName : (this.players.remotes.get(id)?.name ?? null)),
      setHold: (id, item) => {
        if (this.players.setHold(id, item)) this.wake()
      },
      dizzy: (id) => {
        const anim = id === null ? this.players.local.anim : this.players.remotes.get(id)?.anim
        if (!anim) return
        this.anim.play(anim, 'dizzy', performance.now(), DIZZY_MS)
        this.wake()
      },
      balls: this.ballMesh,
      props: this.sportsProps,
      changed: () => {
        this.wake()
        this.pushUi(true)
      },
    })
    this.fleet = new CarFleet(this.renderer.scene, this.tracker)
    // 模型到齊前是替代用的方塊；載入完成後重繪一次。
    void this.fleet.load().then(() => this.wake())
    // 領車 NPC：站在檔口櫃台後的凳子上（櫃台頂 1.15 公尺，不墊高只看得到頭頂）。
    this.boothNpc = this.players.addNpc({ name: t('ride.npcName'), zone: 'courtyard', ...BOOTH_NPC })
    this.vehicles = new Vehicles({
      fleet: this.fleet,
      net: this.net,
      selfId: () => this.selfId,
    })
    this.vehicleAudio = new VehicleAudio(this.audio)
    this.moveCfg = {
      ...moveConfigFor('courtyard'),
      slowZones: () => this.vehicles.slowZones(),
    }
    this.net.events.on('status', () => this.pushUi(true))
    this.net.events.on('message', (m) => this.onServerMessage(m))
    this.net.events.on('rtt', (ms) => {
      this.rtt = ms
      this.vehicles.onRtt(ms)
    })
    this.net.events.on('sessionExpired', (session) => {
      // 權杖失效：清掉本機權杖，照常以訪客身份遊玩（權杖本身不出現在提示或 console）
      clearAuth(session)
      this.toast('auth.expired')
    })

    this.audio.setVolumes(this.volumes())
    this.uninstallers.push(this.anim.registerClip('sweep', poseHeldBroom))
    this.installGameplay()
    // 功德：頭上名牌、HUD 與伺服器都跟著帳本；啟動時先套用保存的值
    const showMerit = (v: number) => {
      this.players.setMerit(null, v)
      this.setStatValue('merit', 'stat.merit', v)
    }
    showMerit(this.merit.value)
    this.uninstallers.push(
      this.merit.onChange((v) => {
        showMerit(v)
        this.net.setMerit(v)
        this.wake()
      }),
    )
    this.actions.subscribe(() => this.pushUi(true))

    document.addEventListener('visibilitychange', this.onVisibility)
    this.uiTimer = setInterval(() => this.pushUi(false), UI_PUSH_MS)
  }

  /**
   * 進入遊戲：必須在使用者點擊事件中呼叫，才能啟用音訊。auth 是本機存的登入權杖（沒有登入為 null），
   * 只放進 hello.session；顯示的名字一律是玩家自己選的。
   */
  async enter(playerName: string, auth: StoredAuth | null = null): Promise<void> {
    this.selfName = playerName
    this.auth = auth?.provider ?? 'guest'
    this.net.setSession(auth?.session)
    this.net.setName(playerName)
    this.players.local.avatar.setName(playerName)
    await this.audio.unlock()
    this.audio.startAmbient()
    this.net.connect()
    this.snapCamera = true
    this.wake()
    this.pushUi(true)
  }

  /**
   * 送出聊天。連線時由伺服器回音顯示（不先顯示，避免重複）；離線模式（沒有 VITE_WS_URL）本機直接回音。
   * 斷線時直接丟棄，回傳 'offline' 讓 UI 提示。
   */
  sendChat(text: string): ChatSendResult {
    const res = this.net.sendChat(text)
    if (res === 'offline' && !this.net.enabled) {
      this.onChat({ t: 'chat', id: this.selfId ?? 'local', text: sanitizeChat(text), at: Date.now() })
      return 'sent'
    }
    return res
  }

  setTitle(track: string | null): void {
    this.net.setTitle(track)
  }

  /**
   * 更換本機玩家的衣裝：立即套用到角色、存進設定、重繪並更新 UiState。無效值當成預設衣裝。
   * 離線模式到此為止；連線時另外通知伺服器（見下方接點）。
   */
  setOutfit(outfit: number): void {
    const o = normalizeOutfit(outfit)
    if (o !== this.settings.outfit) {
      this.settings = { ...this.settings, outfit: o }
      saveSettings(this.settings)
    }
    if (!this.players.setOutfit(null, o)) return
    // 本機立即換，不等伺服器；限速、補送與重連時的 hello 由 NetworkClient 負責。
    this.net.setOutfit(o)
    this.wake()
    this.pushUi(true)
  }

  /**
   * 進場後改名。空白時用隨機法號。連線中送 rename，以伺服器回報的名字為準（收到後提示）；
   * 斷線中則在重連的 hello 帶新名字；離線模式直接生效。
   */
  rename(name: string): void {
    const next = normalizeName(name)
    const now = performance.now()
    // 與目前名字相同：不送、不佔用頻率額度，也不提示（伺服器對同名不會回報）
    const decision = decideRename(next, this.selfName, now, this.net.enabled ? this.lastRenameAt : -Infinity)
    if (decision === 'unchanged') return
    if (!this.net.enabled) {
      this.applySelfName(next, true)
      return
    }
    if (decision === 'throttled') {
      this.toast('name.throttled')
      return
    }
    this.lastRenameAt = this.renameSentAt = now
    this.net.setName(next)
  }

  /** 自己的名字確定了：同步回設定，必要時提示。 */
  private applySelfName(name: string, announce: boolean): void {
    this.selfName = name
    // 自己頭上的名牌跟著換（伺服器清理後的結果為準）
    this.players.local.avatar.setName(name)
    this.wake()
    this.opts.onNameChanged?.(name)
    if (announce) this.toast('name.updated', { name })
  }

  /** 開始渲染場景（進場前就先顯示背景畫面）。 */
  start(): void {
    this.wake()
  }

  private interact(): void {
    const { x, z } = this.players.local.mover
    const choice = broomInteract(this.hasBroom, {
      ride: () => this.vehicles.ui(x, z),
      nearShed: () => this.nearToolShed(),
      canGarden: () => this.canGarden(),
    })
    if (choice === 'ride') return this.toggleRide()
    if (choice === 'shed') return this.setShedOpen(true)
    if (choice === 'release') return this.releaseBroom()
    // 演武場有器材的比賽是拿／放球拍（羽球）、撿球與抄球（籃球、躲避球），其他時候是庭院上下車
    const id = this.zone === 'arena' ? this.sports.secondaryAction() : null
    const hint = id ? this.sports.secondaryHint() : null
    if (hint) this.toast(hint)
    else if (id) this.performAction(id)
    else this.toggleRide()
  }

  private canGarden(): boolean {
    return this.zone === 'courtyard' && !this.fading && this.vehicles.riding === null &&
      this.knockFlight === null && this.sweepStart === null && !this.players.local.anim.clip &&
      performance.now() >= this.players.local.lockedUntil
  }

  private nearToolShed(): boolean {
    const { x, z } = this.players.local.mover
    return this.canGarden() && Math.hypot(x - TOOL_SHED_ENTRANCE.x, z - TOOL_SHED_ENTRANCE.z) <= 2
  }

  setShedOpen(open: boolean): void {
    if (open && !this.nearToolShed()) return
    if (open) {
      this.approach.cancel('move')
      this.path = []
      this.players.local.mover.target = null
      this.input.clearKeys()
      this.stickX = this.stickY = 0
    }
    this.shedOpen = open
    this.pushUi(true)
  }

  private changeBroom(op: BroomOp): void {
    if (this.net.enabled) {
      if (!this.net.sendBroom(op)) this.toast('garden.unavailable')
    } else {
      this.hasBroom = op === 'take'
    }
    this.wake()
  }

  private broomRecipient() {
    const { x, z } = this.players.local.mover
    return pickBroomRecipient(x, z, this.players.remotes.values(), (id) => this.vehicles.riderCar(id))
  }

  releaseBroom(): void {
    if (!this.hasBroom || !this.canGarden() || this.nearToolShed() || this.shedOpen) return
    const recipient = this.broomRecipient()
    if ((recipient?.id ?? null) !== this.displayedRecipient) {
      this.pushUi(true)
      return
    }
    this.changeBroom(recipient ? { give: recipient.id } : 'drop')
  }

  exchangeShedBroom(): void {
    if (!this.shedOpen || !this.nearToolShed()) return
    this.changeBroom(this.hasBroom ? 'return' : 'take')
    this.setShedOpen(false)
  }

  startSweeping(): void {
    if (!this.hasBroom || this.shedOpen || !this.canGarden()) return
    const local = this.players.local
    const { x, z } = local.mover
    const target = this.temple.leafField.beginSweep(x, z)
    if (!target) return
    this.approach.cancel('move')
    this.standAt({ x, z, heading: Math.atan2(target.x - x, target.z - z) })
    const now = performance.now()
    this.sweepStart = now
    local.lockedUntil = now + SWEEP_MS
    this.lockedAction = null
    this.anim.play(local.anim, 'sweep', now, SWEEP_MS)
    this.pushUi(true)
    this.wake()
  }

  private cancelSweep(): void {
    if (this.sweepStart === null) return
    this.sweepStart = null
    this.temple.leafField.cancelSweep()
    if (this.players.local.anim.clip === 'sweep') {
      this.players.local.anim.clip = null
      this.players.local.lockedUntil = 0
    }
  }

  /** E 鍵與上下車按鈕：騎乘中下車；旁邊有空車就上車；否則在領車 NPC 前開關領車視窗。 */
  toggleRide(): void {
    if (this.fading || performance.now() < this.players.local.lockedUntil) return
    const local = this.players.local.mover
    const ride = this.vehicles.ui(local.x, local.z)
    if (!ride.riding && !ride.nearCar && ride.booth) {
      this.setClaimOpen(!this.claimUi.open)
      return
    }
    // 時段關閉：旁邊有空車也不能上（領車視窗照常開，裡面顯示倒數，按「抽一台」時才提示）
    if (!ride.riding && ride.nearCar && this.sessionClosed()) {
      this.toast('server.sessionClosed')
      return
    }
    this.vehicles.toggleRide(local.x, local.z)
  }

  /** 廟會時段是否關閉：離線或尚未收到伺服器時間時視為開放。 */
  private sessionClosed(): boolean {
    return this.net.enabled && this.selfId !== null && !(this.fairOverride ?? sessionState(performance.now() + this.serverOffset).open)
  }

  /** 手動開關廟會時段（暫時的功能）：送出與目前相反的狀態，畫面等伺服器廣播才變。 */
  toggleFair(): void {
    if (this.net.enabled && this.selfId !== null) this.net.sendFair(this.sessionClosed())
  }

  /** 切換演武場佈置：連線時以伺服器廣播為準、不先套用；離線模式直接套用。 */
  setArenaLayout(n: number): void {
    if (this.net.enabled) {
      if (this.selfId !== null) this.net.sendArena(n)
      return
    }
    // 切換佈置先結束比賽（同伺服器）
    if (normalizeArenaLayout(n) !== this.arenaState.layout) this.sports.offlineStop()
    if (this.arenaState.set(n)) this.toast('arena.changed', { name: t(ARENA_LAYOUTS[this.arenaState.layout]!.label) })
  }

  /** 開始／結束比賽：連線時以伺服器廣播為準、不先套用；離線模式直接套用。 */
  toggleMatch(): void {
    if (this.net.enabled) {
      if (this.selfId !== null) this.net.sendMatch(!this.sports.on)
      return
    }
    const err = this.sports.offlineToggle()
    if (err) this.toast(SERVER_ERRORS.get(err) ?? 'server.error')
  }

  /** 選隊（0 觀戰、1 龍隊、2 虎隊）：連線時以伺服器廣播為準；離線模式直接套用。 */
  setTeam(team: number): void {
    if (this.net.enabled) {
      if (this.selfId !== null) this.net.sendTeam(team)
      return
    }
    this.sports.offlineTeam(team)
  }

  /** 開關領車視窗。 */
  setClaimOpen(open: boolean): void {
    this.claimUi = { open, pending: false, result: null, error: null }
    this.pushUi(true)
  }

  /** 在領車視窗裡按「抽一台」：車種由伺服器隨機分配。 */
  claimCar(): void {
    if (this.claimUi.pending) return
    if (this.sessionClosed()) {
      this.toast('server.sessionClosed')
      return
    }
    // 沒連線時 sendClaim() 不會送出，不可進入等待（否則按鈕永遠停用）
    if (this.net.connectionStatus !== 'online') {
      this.claimUi = { open: true, pending: false, result: null, error: 'top.offline' }
      this.pushUi(true)
      return
    }
    this.claimUi = { open: true, pending: true, result: null, error: null }
    this.vehicles.claim()
    this.pushUi(true)
  }

  /**
   * 玩家按下動作。不能在目前場景使用時提示原因；需要先走到定點的動作（approach）先自動走過去，抵達後才開始。
   * 正在做可提前結束的動作（endAction，例如誦經）時，按任何動作都先起身；按的是同一個動作就只起身。
   */
  performAction(id: string): void {
    const now = performance.now()
    this.lastInputAt = now
    if (this.vehicles.riding !== null) {
      this.toast('reason.dismountFirst')
      return
    }
    const local = this.players.local
    const def = this.actions.get(id)
    if (!def || def.hidden || def.shown?.() === false || this.fading) return
    // 動作列的按鈕與 F 鍵同一套提示（羽球發球方離球太遠）
    const hint = id === this.sports.primaryAction() ? this.sports.primaryHint() : null
    if (hint) {
      this.toast(hint)
      return
    }
    // 按任何動作都取消正在定點上的等候（按的是同一個動作會在下面重新就位）
    this.approach.cancel('action')
    if (now < local.lockedUntil) {
      const interrupted = this.interruptLocal()
      if (!interrupted || interrupted === id) return
    }
    const reason = def.unavailableReason?.(this.zone)
    if (reason) {
      this.opts.onToast(reason)
      return
    }
    if (this.actions.cooldownLeft(id, now) > 0) return
    if (!def.approach) {
      this.beginAction(id, null)
      return
    }
    this.approach.start(id, this.spotContext())
  }

  /** 站到站位上、面向神龕或香爐；位置與面向一起送出（排在之後的動作之前）。 */
  private standAt(pose: Pose): void {
    Object.assign(this.players.local.mover, { x: pose.x, z: pose.z, heading: pose.heading, target: null })
    this.path = []
    this.marker.visible = false
    this.net.sendPosition(pose.x, pose.z, pose.heading, false)
  }

  /** 開始執行動作（已在定點或不需要定點）：冷卻、鎖定移動、動畫、音效、事件與送出。 */
  private beginAction(actionId: string, pose: Pose | null): void {
    const now = performance.now()
    const local = this.players.local
    const def = this.actions.tryBegin(actionId, now)
    if (!def) return
    const id = def.id
    if (pose) this.standAt(pose)
    this.flashDistance = 0
    if (def.locksMovement) {
      local.lockedUntil = now + def.durationMs
      this.lockedAction = id
      local.mover.target = null
      this.path = []
    }
    this.anim.play(local.anim, def.animation, now, def.durationMs)
    if (id === 'jump') this.sports.jumpedAt = now
    if (def.sound) this.audio.play(def.sound)
    this.events.emit('actionPerformed', {
      playerId: this.selfId ?? 'local',
      actionId: id,
      local: true,
      zone: this.zone,
      startedAt: now,
      x: local.mover.x,
      z: local.mover.z,
    })
    this.wake()
    this.pushUi(true)

    const data = def.data?.()
    // 離線模式的運動動作交給 Sports 的本機主機（結果的意義同 ack）
    const sent =
      !this.net.enabled && SPORT_ACTIONS.includes(id)
        ? Promise.resolve(this.offlineSportAction(id, data))
        : this.net.sendAction(id, data)
    void sent.then((res) => {
      if (this.disposed) return
      if (res.ok) {
        def.onConfirmed?.()
        return
      }
      const msg = actionFailedMessage(res.reason)
      if (msg) this.opts.onToast(msg)
    })
  }

  /**
   * 玩法以程式觸發動作（GameplayApi.trigger，包含 hidden 的動作，例如被雷劈的 struck）：開車中、場景切換中、被車撞飛中或該動作還在冷卻時不做事。
   * 先取消走向定點與就位等候、提前結束可結束的鎖定動作（誦經先送出 endAction，別人的畫面才不會留著跪坐），
   * 清掉其他鎖定與尋路（同被車撞飛），再照一般路徑開始（冷卻、動畫、送出與 ack）。
   */
  private triggerAction(actionId: string): void {
    if (this.vehicles.riding !== null || this.fading || this.knockFlight !== null) return
    if (!this.actions.get(actionId)) return
    // 還在冷卻中就什麼都不動（不要先清掉走向定點、鎖定與尋路，結果 beginAction 又不做事）
    if (this.actions.cooldownLeft(actionId, performance.now()) > 0) return
    this.approach.cancel('struck')
    this.cancelSweep()
    this.interruptLocal()
    const local = this.players.local
    this.path = []
    local.mover.target = null
    this.marker.visible = false
    this.lockedAction = null
    local.lockedUntil = 0
    local.anim.clip = null
    this.beginAction(actionId, null)
  }

  /** 在玩家身上畫雷擊（GameplayApi.scene.lightning）：閃電、閃白、頭頂冒煙與焦黑；自己被劈時鏡頭震動。 */
  private strikeLightning(playerId: string, startedAt: number): void {
    const self = playerId === 'local' || playerId === this.selfId
    const r = self ? null : this.players.remotes.get(playerId)
    if (!self && (!r || r.zone !== this.zone)) return
    const x = r ? r.x : this.players.local.mover.x
    const z = r ? r.z : this.players.local.mover.z
    // 最後一段從鏡頭的左邊或右邊斜打進頭頂，不從名牌正後方或正前方落下
    const view = this.renderer.camera.getWorldDirection(this.strikeView)
    this.lightning.strike(self ? 'local' : playerId, x, z, startedAt, this.zone, Math.atan2(view.x, -view.z))
    this.players.setSoot(self ? null : playerId, startedAt + SOOT_MS)
    this.strikeFlashAt = startedAt
    if (self) this.shakeUntil = startedAt + STRUCK_SHAKE_MS
    this.wake()
  }

  /** 雷擊黑煙跟著的位置：自己（'local'）或同場景、畫得出來的遠端玩家（畫面上的位置）。 */
  private lightningTarget(key: string): { x: number; z: number } | null {
    if (key === 'local') return this.players.local.mover
    const r = this.players.remotes.get(key)
    return r && r.zone === this.zone && r.avatar.root.visible ? r : null
  }

  private offlineSportAction(id: string, data: Record<string, unknown> | undefined): { ok: boolean; reason?: string } {
    const dir = typeof data?.dir === 'number' ? data.dir : this.players.local.mover.heading
    const reason = this.sports.offlineAction(id, dir)
    return reason === null ? { ok: true } : { ok: false, reason }
  }

  /** 此刻的出手方向（弧度，與 heading 同定義）：有搖桿或方向鍵輸入時取輸入的世界方向，沒有就是角色面向。 */
  private aimDir(): number {
    const k = this.moveInput()
    if (k.x === 0 && k.y === 0) return this.players.local.mover.heading
    const yaw = this.renderer.yaw
    return Math.atan2(Math.cos(yaw) * k.x + Math.sin(yaw) * k.y, -Math.sin(yaw) * k.x + Math.cos(yaw) * k.y)
  }

  /**
   * 提前結束本機正在進行的鎖定動作（只限有 endAction 的動作）：解除鎖定，改為執行 endAction（送出後其他玩家也停止）。
   * 回傳被結束的動作 id；沒有可結束的動作時回傳 null。
   */
  private interruptLocal(): string | null {
    const local = this.players.local
    const running = this.lockedAction
    const def = running ? this.actions.get(running) : undefined
    if (!running || !def?.endAction || performance.now() >= local.lockedUntil) return null
    local.lockedUntil = 0
    this.lockedAction = null
    local.anim.clip = null
    this.beginAction(def.endAction, null)
    return running
  }

  /** 以尋路走向某點並顯示目標標記（直到抵達或 markerMs 過後）。找不到路時回傳 false。 */
  private walkTo(p: Point, markerMs = 60_000): boolean {
    const local = this.players.local
    const path = findPath({ x: local.mover.x, z: local.mover.z }, p, this.moveCfg)
    if (!path) return false
    local.mover.target = path.shift() ?? null
    this.path = path
    this.marker.position.set(p.x, 0.08, p.z)
    this.marker.visible = true
    this.markerUntil = performance.now() + markerMs
    this.wake()
    return true
  }

  /** 參拜點選擇需要的資訊：自己的位置與同場景其他玩家（顯示位置與最新收到的位置都算）。 */
  private spotContext(): SpotContext {
    const local = this.players.local.mover
    const others: Array<{ x: number; z: number }> = []
    for (const r of this.players.remotes.values()) {
      if (r.zone !== this.zone) continue
      others.push({ x: r.x, z: r.z }, { x: r.to.x, z: r.to.z })
    }
    return { zone: this.zone, x: local.x, z: local.z, selfId: this.selfId ?? 'local', others }
  }

  /** 載入資產用的預設：只有自動畫質才依網路狀況降級，使用者明確選的畫質照選擇。 */
  private assetPreset(): QualityPreset {
    return effectivePreset(this.quality, this.settings.quality === 'auto' ? readNetworkInfo() : undefined)
  }

  /** 動態畫質的等級下限：自動畫質且為觸控裝置時為 1（不升到完整解析度），其餘為 0。 */
  private adaptiveFloor(settings: Settings): number {
    return settings.quality === 'auto' && readDeviceInfo().coarse ? 1 : 0
  }

  applySettings(settings: Settings): void {
    // 等級相同但 auto ↔ 手動切換時，網路降級與否會變（例如 auto 的 high 因 3G 降到 512 貼圖，改選手動 high），也要更新預設。
    const settingChanged = settings.quality !== this.settings.quality
    const prevLocale = this.settings.locale
    if (settings.locale !== prevLocale) this.boothNpc.setName(t('ride.npcName'))
    this.settings = settings
    const q = resolveQuality(settings.quality)
    if (q !== this.quality || settingChanged) {
      this.quality = q
      this.preset = this.assetPreset()
      this.renderer.setQuality(this.preset)
      this.players.maxVisible = this.maxVisibleFor(q)
    }
    // 自動 ↔ 手動切換時動態畫質的下限也要跟著變；下限拉高時等級被推上去，同步解析度與完整模型範圍。
    if (settingChanged) this.adaptiveMin = this.adaptiveFloor(settings)
    if (settingChanged && this.adaptive.setMinLevel(this.adaptiveMin)) {
      const level = ADAPTIVE_LEVELS[this.adaptive.level]!
      this.renderer.setResolutionScale(level.resolution)
      this.players.nearRadius = level.nearRadius
    }
    this.audio.setVolumes(this.volumes())
    if (settings.locale !== prevLocale) this.players.refreshLabels()
    // 設定面板的衣裝選擇也可能經由這裡進來（App 的 settings 與 UiState.outfit 同步）
    if (settings.outfit !== this.players.local.outfit) this.setOutfit(settings.outfit)
    this.wake()
    this.pushUi(true)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.zoneFade.cancel(this.players.local)
    document.removeEventListener('visibilitychange', this.onVisibility)
    this.battery?.removeEventListener('levelchange', this.onBattery)
    this.battery?.removeEventListener('chargingchange', this.onBattery)
    this.battery = null
    clearInterval(this.uiTimer)
    this.stopLoop()
    for (const off of this.uninstallers) off()
    this.uninstallers = []
    this.input.dispose()
    this.incense.dispose()
    this.striker.dispose()
    this.rain.dispose()
    this.lightning.dispose()
    this.ballMesh.dispose()
    this.sportsProps.dispose()
    this.vehicles.dispose()
    this.fleet.dispose()
    this.net.dispose()
    void this.audio.dispose()
    this.players.dispose()
    this.hall?.dispose()
    this.arena?.dispose()
    this.tracker.dispose()
    this.renderer.dispose()
    this.events.clear()
  }

  // ---------- 渲染迴圈 ----------

  /** 喚醒渲染迴圈並要求立即重繪（迴圈在背景分頁或 context 遺失時停止）。 */
  private wake = (): void => {
    this.dirty = true
    if (this.paused || this.contextLost || this.disposed) return
    if (!this.raf) this.raf = requestAnimationFrame(this.frame)
  }

  /** 低電量時降低幀率上限；Safari／Firefox 沒有 getBattery，維持原樣。 */
  private onBattery = (): void => {
    const b = this.battery
    if (!b) return
    const low = isLowBattery(b.charging, b.level)
    if (low === this.lowBattery) return
    this.lowBattery = low
    this.wake()
  }

  private watchBattery(): void {
    const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> }
    if (typeof nav.getBattery !== 'function') return
    nav
      .getBattery()
      .then((b) => {
        if (this.disposed) return
        this.battery = b
        b.addEventListener('levelchange', this.onBattery)
        b.addEventListener('chargingchange', this.onBattery)
        this.onBattery()
      })
      .catch(() => {})
  }

  private stopLoop(): void {
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  private frame = (time: number): void => {
    this.raf = 0
    if (this.paused || this.contextLost) return
    const preset = this.preset

    // 依目標幀率略過多餘的 rAF（高更新率螢幕上限制在 30/60 FPS）。
    const fps = frameCap({
      activeFps: preset.activeFps,
      idleMs: time - this.lastInputAt,
      lowBattery: this.lowBattery,
      touch: this.isTouch,
      raining: this.rain.active,
    })
    const minInterval = 1000 / fps - 1
    if (!this.dirty && time - this.lastRender < minInterval) {
      this.raf = requestAnimationFrame(this.frame)
      return
    }

    const dt = this.lastTime ? Math.min(0.1, (time - this.lastTime) / 1000) : 0
    this.lastTime = time
    const t = (time - this.startTime) / 1000
    const cpuStart = performance.now()

    this.update(time, dt, t)
    this.renderer.render()
    if (this.gardeningPrompt) {
      const { x, z } = this.players.local.mover
      const p = this.promptPoint.set(x, 1.95, z).project(this.renderer.camera)
      const stage = this.opts.canvas.parentElement
      if (stage) {
        stage.style.setProperty('--gardening-x', p.z < -1 || p.z > 1 ? '-9999px' : `${(p.x + 1) * 50}%`)
        stage.style.setProperty('--gardening-y', `${(1 - p.y) * 50}%`)
      }
    }
    // 依實際幀間隔動態調整：變慢時降低解析度、縮小完整模型與投影的範圍，順暢一段時間後再升回。
    if (this.lastRender && this.adaptive.sample(time, time - this.lastRender, 1000 / fps)) {
      const level = ADAPTIVE_LEVELS[this.adaptive.level]!
      this.renderer.setResolutionScale(level.resolution)
      this.players.nearRadius = level.nearRadius
      this.pushUi(true)
    }
    this.lastRender = time
    this.dirty = false
    this.countFrame(performance.now() - cpuStart, time)

    // 場景有持續的環境動畫（落葉、樹影、香煙），前景時不降幀也不停止；背景分頁由 onVisibility 停止迴圈。
    this.raf = requestAnimationFrame(this.frame)
  }

  private update(now: number, dt: number, t: number): boolean {
    const local = this.players.local
    if (this.sweepStart !== null && now - this.sweepStart >= SWEEP_MS) {
      this.temple.leafField.finishSweep()
      this.sweepStart = null
    }
    let moving = false
    // 有移動意圖就保持迴圈運作；喚醒後第一幀 dt=0 不會位移，不能只看本幀是否移動。
    let wantsMove = false

    if (this.knockFlight !== null) {
      const flight = this.knockFlight
      const p = Math.min(1, Math.max(0, (now - flight.start) / (flight.end - flight.start)))
      local.mover.x = flight.fromX + (flight.toX - flight.fromX) * p
      local.mover.z = flight.fromZ + (flight.toZ - flight.fromZ) * p
      this.players.syncLocalTransform()
      if (p >= 1) {
        this.knockFlight = null
      }
      wantsMove = true
    }

    const riding = this.vehicles.riding !== null
    if (riding) {
      this.lastInputAt = now
      this.path = []
      this.approach.cancel('ride')
      const k = this.moveInput()
      wantsMove = k.x !== 0 || k.y !== 0
      const yaw = this.renderer.yaw
      const dirX = Math.cos(yaw) * k.x + Math.sin(yaw) * k.y
      const dirZ = -Math.sin(yaw) * k.x + Math.cos(yaw) * k.y
      this.vehicles.setStick(dirX, dirZ)
      // 騎士放上車的位置在 vehicles.update() 之後（沒有預測時車要到那裡才更新到這一幀）。
      this.vehicles.advance(dt, now)
      moving = false
      local.anim.moving = false
      if (local.anim.clip !== 'ride' && local.anim.clip !== 'knocked' && local.anim.clip !== 'knockedLong') {
        this.anim.play(local.anim, 'ride', now, Infinity)
      }
      if (this.wasMoving) {
        this.net.sendPosition(local.mover.x, local.mover.z, local.mover.heading, false)
        this.wasMoving = false
      }
    } else {
      if (local.anim.clip === 'ride') {
        local.anim.clip = null
      }
      // 可提前結束的動作（誦經）進行中按方向鍵：起身，接著照常移動
      if (now < local.lockedUntil) {
        const k = this.moveInput()
        if (k.x !== 0 || k.y !== 0) this.interruptLocal()
      }
      const clip = local.anim.clip
      if (clip === 'flash_step_left' || clip === 'flash_step_right') {
        const progress = Math.min(1, Math.max(0, (now - local.anim.clipStart) / local.anim.clipDuration))
        const distance = this.players.lateralMotion(clip, progress)
        const delta = distance - this.flashDistance
        this.flashDistance = distance
        const m = local.mover
        // 分段前進，低幀率或從背景恢復也逐段檢查障礙與其他玩家。
        const steps = Math.ceil(Math.abs(delta) / 0.04)
        for (let i = 0; i < steps; i++) {
          const x = m.x, z = m.z
          Object.assign(m, resolveCollisions(x + Math.cos(m.heading) * delta / steps, z - Math.sin(m.heading) * delta / steps, this.moveCfg))
          if (Math.hypot(m.x - x, m.z - z) < 1e-6 || !this.collideLocal(x, z, now)) break
          moving = true
        }
        wantsMove = progress < 1
      } else if (now >= local.lockedUntil) {
        const k = this.moveInput()
        if (k.x !== 0 || k.y !== 0) {
          // 鍵盤／搖桿操作取消尋路路徑與正在走向定點的動作
          this.path = []
          this.approach.cancel('move')
        }
        wantsMove = k.x !== 0 || k.y !== 0 || local.mover.target !== null
        const yaw = this.renderer.yaw
        // 鏡頭在角色後方 (sin yaw, cos yaw) 方向，畫面「上」= 遠離鏡頭。
        const dirX = Math.cos(yaw) * k.x + Math.sin(yaw) * k.y
        const dirZ = -Math.sin(yaw) * k.x + Math.cos(yaw) * k.y
        const target = local.mover.target
        const beforeX = local.mover.x
        const beforeZ = local.mover.z
        moving = stepMover(local.mover, { dirX, dirZ }, dt, this.moveCfg)
        if (moving) moving = this.collideLocal(beforeX, beforeZ, now)
        else this.blockedSince = null
        if (target && !local.mover.target) {
          // 抵達轉折點就接著走下一段；被擋住（離轉折點仍遠）則放棄整條路徑。
          const arrived = Math.hypot(target.x - local.mover.x, target.z - local.mover.z) < 0.2
          local.mover.target = arrived ? (this.path.shift() ?? null) : null
          if (!arrived) this.path = []
        }
        // 走向定點的動作：路走完（或被擋住）時，抵達就開始（或就位等候），沒抵達就提示；等候中等到 startWait 歸零才開始
        if (this.approach.update(now, local.mover.target !== null)) moving = false
      }
      local.anim.moving = moving

      if (moving) {
        this.net.sendPosition(local.mover.x, local.mover.z, local.mover.heading, true)
      } else if (this.wasMoving) {
        this.net.sendPosition(local.mover.x, local.mover.z, local.mover.heading, false)
      }
      this.wasMoving = moving
    }

    // 走進出入口（從外面踏入，避免出生點剛好在出入口時來回觸發）
    // 小幅糾正：約 150 毫秒內補完（每幀補掉剩餘位移的一部分）。補上去的量也加到位置紀錄裡，
    // 之後的糾正才不會把同一段差額再算一次。
    if (this.slideX !== 0 || this.slideZ !== 0) {
      const a = 1 - Math.exp(-dt / 0.05)
      const p = resolveCollisions(local.mover.x + this.slideX * a, local.mover.z + this.slideZ * a, this.moveCfg)
      const ax = p.x - local.mover.x
      const az = p.z - local.mover.z
      for (const s of this.posTrail) {
        s.x += ax
        s.z += az
      }
      local.mover.x = p.x
      local.mover.z = p.z
      this.slideX *= 1 - a
      this.slideZ *= 1 - a
      if (Math.hypot(this.slideX, this.slideZ) < 0.005) this.slideX = this.slideZ = 0
      moving = true
    }
    // 最近 1.5 秒走過的位置，糾正時用來找「伺服器算那個位置時本機在哪裡」
    this.posTrail.push({ t: now, x: local.mover.x, z: local.mover.z })
    while (this.posTrail.length > 2 && this.posTrail[0]!.t < now - 1500) this.posTrail.shift()
    const portal = portalAt(this.zone, local.mover.x, local.mover.z)
    if (portal) {
      if (riding) {
        if (now - this.lastPortalToastAt > 4000) {
          this.toast('ride.dismountFirst')
          this.lastPortalToastAt = now
        }
      } else if (!this.inPortal && !this.fading && this.knockFlight === null) {
        this.beginZoneTransition(portal)
      }
    }
    this.inPortal = portal !== null && !riding && this.knockFlight === null

    // 車先算好這一幀的位置，騎在上面的人（players.update 會讀 riderCar）才不會比車晚一幀。
    const serverNow = now + this.serverOffset
    const vehiclesActive = this.vehicles.update(now, serverNow, dt)
    const rider = riding ? this.vehicles.riderCar(this.selfId ?? '') : null
    if (rider) {
      local.mover.x = rider.x
      local.mover.z = rider.z
      local.mover.heading = rider.heading
      local.mover.target = null
    }
    local.avatar.setBroomVisible(this.hasBroom && this.zone === 'courtyard' && !riding &&
      canHoldBroom(local.anim.clip))
    const playersActive = this.players.update(now, dt, t, (id) => this.vehicles.riderCar(id))
    this.sports.update(now, dt, local.mover.x, local.mover.z, riding)
    // 比賽進行中（人在演武場）球在動：照「有操作」處理，不降到閒置幀率（背景分頁不會跑到這裡）
    if (this.sports.active) this.lastInputAt = now
    this.incense.update(now, t)
    const striking = this.zone === 'courtyard' && this.striker.update(now)
    // 天色與季節：連線時照伺服器時間（全房一致），還沒有伺服器時間時照本機時鐘
    const sky = skyClock(SKY_DEBUG ?? (this.serverOffset ? now + this.serverOffset : Date.now()))
    this.renderer.setDaylight(sky.night, sky.glow)
    this.temple.setSky(sky.season, sky.night)
    this.arena?.setSeason(sky.season)
    this.audio.setNight(sky.night > 0.5)
    const outdoor = !this.zoneViews[this.zone].indoor
    this.updateStorm(now, outdoor, sky.night)
    if (this.zone === 'hall') this.hall?.update(t, dt)
    else if (this.zone === 'courtyard') this.temple.update(t, dt)
    // 殿內越靠近神龕（z 從 1 到 -3.5），鏡頭注視點越往上抬，像抬頭仰望神像。
    const lookUp = this.zone === 'hall' ? Math.min(1, Math.max(0, (1 - local.mover.z) / 4.5)) : 0
    const cameraMoving = this.renderer.follow(local.mover.x, local.mover.z, dt, this.snapCamera, 1.1 + lookUp * 1.6)
    this.snapCamera = false
    if (now < this.shakeUntil) {
      // 被劈的鏡頭震動：每幀亂推一下，下一幀 follow 會把它拉回來
      const a = 0.14 * Math.min(1, (this.shakeUntil - now) / STRUCK_SHAKE_MS)
      this.renderer.camera.position.x += (Math.random() - 0.5) * 2 * a
      this.renderer.camera.position.y += (Math.random() - 0.5) * 2 * a
      this.renderer.camera.position.z += (Math.random() - 0.5) * 2 * a
    }
    this.rain.update(t, this.renderer.camera)
    const lightningActive = this.lightning.update(now, this.zone, (key) => this.lightningTarget(key))
    // 雷擊效果（閃兩下、閃白、震動、觸電抖動）都很短：進行中照「有操作」處理，不降到閒置幀率
    if (lightningActive) this.lastInputAt = now

    let markerActive = false
    if (this.marker.visible) {
      const left = this.markerUntil - now
      const mat = this.marker.material as THREE.MeshBasicMaterial
      if (left <= 0 || !local.mover.target) {
        this.marker.visible = false
      } else {
        mat.opacity = Math.min(1, left / 400) * 0.8
        const s = 1 + Math.sin(t * 6) * 0.08
        this.marker.scale.set(s, 1, s)
        markerActive = true
      }
    }

    const sceneMotion =
      this.zone === 'courtyard' && (this.temple.hasTransientMotion() || striking || vehiclesActive)
    if (moving || wantsMove) this.lastInputAt = now
    return moving || wantsMove || playersActive || cameraMoving || markerActive || sceneMotion || lightningActive
  }

  /**
   * 暴雨（全房一致，core/weather.ts）：戶外的暗化、遠處閃電的閃白與雨絲；雷聲在閃電後 1～3 秒傳來，殿內只聽到悶雷（低通）。
   * 雨聲跟著暴雨強度，不分室內外（殿內由 AudioManager 壓低）。
   */
  private updateStorm(now: number, outdoor: boolean, night: number): void {
    const serverNow = this.serverOffset ? now + this.serverOffset : Date.now()
    const forced = STORM_DEBUG !== null && STORM_DEBUG > 0
    const level = STORM_DEBUG ?? storm(serverNow)
    this.stormLevel = level
    const ambientFlash = outdoor && level > 0 ? flashIntensity(serverNow, forced) : 0
    const flash = outdoor ? Math.max(ambientFlash, doubleFlash(now - this.strikeFlashAt)) : 0
    this.renderer.setStorm(outdoor ? level : 0, flash)
    const cap = RAIN_CAP[this.quality] / (this.adaptive.level > this.adaptiveMin ? 2 : 1)
    this.rain.setLevel(outdoor ? level : 0, cap)
    this.rain.setBrightness(nightExposure(night))
    this.audio.setStorm(level)
    // 只排剛發生的閃電（回前景或時間校正後不補一串雷聲）
    const from = Math.max(this.flashScanAt, serverNow - 1000)
    if (level > 0 && from < serverNow) {
      for (const f of flashesBetween(from, serverNow, forced)) {
        const at = f - serverNow + now + thunderDelayMs(f)
        this.audio.play('thunderFar', outdoor ? { at, gain: THUNDER_FAR_GAIN } : { at, gain: THUNDER_FAR_GAIN * THUNDER_HALL_GAIN, lowpass: BELL_HALL_LOWPASS_HZ })
      }
    }
    this.flashScanAt = serverNow
  }

  private countFrame(cpuMs: number, time: number): void {
    // 迴圈剛從停止狀態恢復：重開統計區間，避免把閒置時間算進幀率。
    if (time - this.fpsWindowStart > 2000) {
      this.fpsWindowStart = time
      this.frames = 0
      this.frameMsSum = 0
      return
    }
    this.frames++
    this.frameMsSum += cpuMs
    const elapsed = time - this.fpsWindowStart
    if (elapsed >= 1000) {
      this.fps = Math.round((this.frames * 1000) / elapsed)
      this.frameMs = this.frameMsSum / this.frames
      this.frames = 0
      this.frameMsSum = 0
      this.fpsWindowStart = time
    }
  }

  // ---------- 輸入 ----------

  /** 滑鼠點擊地面：尋路走過去（桌機；觸控裝置用搖桿，InputController 不會送出手指點擊）。 */
  private onTap(ndcX: number, ndcY: number): void {
    if (this.vehicles.riding !== null) return
    // 鎖定中只有可提前結束的動作（誦經）能被點擊打斷：起身並走向點擊處
    if (performance.now() < this.players.local.lockedUntil && !this.interruptLocal()) return
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.renderer.camera)
    const surface = this.zoneViews[this.zone].ensure().walkSurface
    const hit = this.raycaster.intersectObject(surface, false)[0]
    if (!hit) return
    // 點到主殿建築時走向殿門，而不是被推到建築最近的邊緣。
    const tapPortal = portalForTap(this.zone, hit.point.x, hit.point.z)
    const want = tapPortal ? portalApproach(tapPortal) : { x: hit.point.x, z: hit.point.z }
    this.approach.cancel('tap')
    this.walkTo(resolveCollisions(want.x, want.z, this.moveCfg), 1600)
  }

  /** 虛擬搖桿輸入（螢幕座標，長度 0～1）。高頻呼叫，只存值並喚醒迴圈。 */
  setMoveStick(x: number, y: number): void {
    if (x === this.stickX && y === this.stickY) return
    this.stickX = x
    this.stickY = y
    this.wake()
  }

  /** 目前的移動方向輸入：搖桿非零時優先於鍵盤。 */
  private moveInput(): { x: number; y: number } {
    return this.stickX !== 0 || this.stickY !== 0 ? { x: this.stickX, y: this.stickY } : this.input.keyDirection
  }

  // ---------- 場景切換 ----------

  /** 淡出 → 切換場景 → 淡入。期間鎖住移動。 */
  private beginZoneTransition(portal: Portal): void {
    const local = this.players.local
    local.mover.target = null
    this.path = []
    this.approach.cancel('zone')
    this.lockedAction = null
    this.input.clearKeys()
    this.stickX = this.stickY = 0
    this.zoneFade.start(
      local,
      performance.now(),
      () => {
        this.applyZone(portal.to, portal.spawn)
        this.net.sendZone(portal.to, portal.spawn.x, portal.spawn.z, portal.spawn.heading)
        this.toast(portal.to === 'courtyard' ? 'zone.returned' : 'zone.entered', { zone: t(ZONES[portal.to].name) })
      },
      () => {
        this.pushUi(true)
        this.wake()
      },
    )
    this.pushUi(true)
  }

  /** 立即切換到指定場景與位置（無過場）。 */
  private applyZone(zone: ZoneId, pose: Pose): void {
    if (this.vehicles.riding !== null) {
      this.net.sendRide(null)
    }
    this.cancelSweep()
    this.shedOpen = false
    this.vehicles.setLocalZone(zone)
    const view = this.zoneViews[zone]
    this.builtViews[zone] = view.ensure()
    // 庭院一開始就存在：第一次切換就是進別的場景（例如斷線恢復在殿內）時也要把它藏起來
    this.builtViews.courtyard ??= this.temple
    if (zone !== this.zone) {
      const r = this.renderer
      this.savedCamera[this.zone] = { yaw: r.yaw, pitch: r.pitch, distance: r.distance }
    }
    this.zone = zone
    this.moveCfg = {
      ...moveConfigFor(zone),
      slowZones: () => this.vehicles.slowZones(),
    }
    for (const [id, built] of Object.entries(this.builtViews)) built.root.visible = id === zone
    this.renderer.setEnvironment(view.env)
    const def = ZONES[zone]
    this.renderer.setCameraLimits(def.camera, def.cameraBounds, pitchRange(zone))
    // 出殿回到庭院時還原進殿前的視角；殿內則放在角色背後看向神龕。
    const cam = entryCamera(zone, pose, this.savedCamera[zone], this.renderer.pitch)
    this.renderer.yaw = cam.yaw
    this.renderer.pitch = cam.pitch
    this.renderer.distance = cam.distance

    const pos = resolveCollisions(pose.x, pose.z, this.moveCfg)
    Object.assign(this.players.local.mover, { ...pos, heading: pose.heading, target: null })
    // 直接放到權威落點：尚未補完的小幅糾正與位置紀錄屬於之前的落點（可能是別的場景），一起清掉
    this.slideX = this.slideZ = 0
    this.posTrail.length = 0
    this.path = []
    this.approach.cancel('zone')
    this.knockFlight = null
    this.players.setLocalZone(zone)
    this.incense.setZone(zone)
    this.striker.visible = zone === 'courtyard'
    this.sports.setZone(zone)
    this.inPortal = portalAt(zone, pos.x, pos.z) !== null
    this.marker.visible = false
    this.audio.setIndoor(view.indoor)
    this.snapCamera = true
    this.wake()
    this.pushUi(true)
  }

  /** 伺服器拒絕了自己送出的位置（跳太遠或穿過障礙物）：回到伺服器上的位置，取消進行中的移動。 */
  /**
   * 本機先行的玩家碰撞：走進別人的範圍時自己少走一半、對方在畫面上被推開一半（world/collide.ts，與伺服器同一套規則）。
   * 回傳這一幀實際上有沒有移動。
   */
  private collideLocal(prevX: number, prevZ: number, now: number): boolean {
    const m = this.players.local.mover
    const others: Body[] = []
    for (const r of this.players.remotes.values()) {
      if (r.zone !== this.zone || this.vehicles.riderCar(r.id)) continue
      // 不論對方在做什麼動作都推得動（與伺服器相同）
      others.push({ n: r.n, x: r.x, z: r.z })
    }
    if (others.length === 0) return true
    const valid = (x: number, z: number) => {
      const p = resolveCollisions(x, z, this.moveCfg)
      return Math.abs(p.x - x) < 1e-6 && Math.abs(p.z - z) < 1e-6
    }
    const r = resolveMove({ x: m.x, z: m.z }, { x: prevX, z: prevZ }, others, 0, valid)
    m.x = r.x
    m.z = r.z
    for (const o of r.moved) this.players.nudgeRemoteByN(o.n, o.x, o.z)
    // 被人擋住走不動超過 1.5 秒：放棄點擊移動的目標（人會被推開，所以不重新尋路）
    const advanced = Math.hypot(m.x - prevX, m.z - prevZ) > 1e-4
    if (advanced) this.blockedSince = null
    else if (this.blockedSince === null) this.blockedSince = now
    else if (now - this.blockedSince > 1500 && m.target) {
      m.target = null
      this.path = []
      this.approach.cancel('blocked')
      this.marker.visible = false
      this.blockedSince = null
    }
    return advanced
  }

  /**
   * 伺服器把本機玩家放到 (x, z)。這個位置是伺服器「一個來回延遲之前」算的，那之後本機已經又走了一段：
   * 所以拿它和本機當時的位置比，只把差額補到現在的位置上（伺服器照單全收時差額是 0，完全不動）。
   * 差額小（被人推了一下、碰撞結果略有出入）就滑過去，差額大（下車、被撞飛落地、被拒絕）才瞬移到伺服器的位置。
   */
  private correctLocal(x: number, z: number): void {
    const cur = this.players.local.mover
    const at = performance.now() - (this.rtt ?? 0)
    // 走過的位置紀錄裡，時間不晚於 at 的最後一筆；沒有紀錄就用現在的位置
    let past: { x: number; z: number } = cur
    for (let i = this.posTrail.length - 1; i >= 0; i--) {
      if (this.posTrail[i]!.t <= at) {
        past = this.posTrail[i]!
        break
      }
      past = this.posTrail[i]!
    }
    const dx = x - past.x
    const dz = z - past.z
    if (Math.hypot(dx, dz) < SMOOTH_CORRECTION_M) {
      // 已經在補的位移也算在「當時的位置」裡，所以直接換成新的差額
      this.slideX = dx
      this.slideZ = dz
      this.wake()
      return
    }
    this.posTrail.length = 0
    this.slideX = this.slideZ = 0
    const pos = resolveCollisions(x, z, this.moveCfg)
    Object.assign(this.players.local.mover, { ...pos, target: null })
    this.path = []
    this.cancelSweep()
    this.approach.cancel('correction')
    this.marker.visible = false
    this.snapCamera = true
    this.wake()
  }

  // ---------- 生命週期 ----------

  private onVisibility = (): void => {
    this.vehicles.onVisibilityChange(document.hidden)
    if (document.hidden) {
      this.cancelSweep()
      if (this.vehicles.riding !== null) {
        this.net.sendRide(null)
      }
      this.paused = true
      this.stopLoop()
      this.input.clearKeys()
      // 定點上的等候不留到回前景（可能已隔很久）才開始
      this.approach.cancel('background')
      this.net.setBackground(true)
      void this.audio.suspend()
    } else {
      this.paused = false
      // 回前景：時間基準重設，避免一次跳一大步；鏡頭直接到位。
      this.lastTime = 0
      this.snapCamera = true
      this.net.setBackground(false)
      if (this.audio.unlocked) void this.audio.resume()
      this.wake()
    }
  }

  // ---------- 網路 ----------

  private onServerMessage(m: ServerMessage): void {
    switch (m.t) {
      case 'welcome': {
        // 轉場中重連：伺服器的場景與位置為準，放棄還沒套用的切換
        this.zoneFade.cancel(this.players.local)
        this.unlockedTitles = null
        this.players.setTitle(null)
        this.selfId = m.selfId
        this.room = m.room
        this.auth = m.auth
        this.serverOffset = m.serverTime - performance.now()
        this.players.clearRemotes()
        // 比賽狀態歸零、隊伍由快照重建；比賽中伺服器會在 welcome 後補送 match（不提示）
        this.sports.reset()
        const snapshotActions: GameEvents['snapshotActions']['actions'] = []
        for (const p of m.players) {
          // 自己的位置平常由本機決定；短編號只對照遠端玩家，moves 中不會有自己，sync 中的自己是伺服器的校正。
          if (p.id === m.selfId) {
            this.hasBroom = p.broom ?? false
            this.selfN = p.n
            // 伺服器清理過的名字為準（斷線期間改名時，重連的 hello 已帶新名字）
            const pending = isRenamePending(this.renameSentAt, performance.now())
            if (p.name !== this.selfName || pending) this.applySelfName(p.name, pending)
            this.renameSentAt = -Infinity
            // 伺服器記錄的場景與位置為準（斷線恢復時可能在殿內）。
            const zone: ZoneId = isZoneId(p.zone) ? p.zone : 'courtyard'
            this.applyZone(zone, { x: p.x, z: p.z, heading: p.heading })
            this.sports.snapshotTeam(p.id, p.team ?? 0)
            this.sports.snapshotHold(p.id, p.hold ?? 0)
          } else {
            const r = this.players.upsert(p)
            this.sports.snapshotTeam(p.id, p.team ?? 0)
            this.sports.snapshotHold(p.id, p.hold ?? 0)
            if (p.action) {
              const def = this.actions.playback(p.action.id)
              if (def) {
                const startedAt = p.action.startedAt - this.serverOffset
                if (def.locksMovement) r.lockedUntil = startedAt + def.durationMs
                this.anim.play(r.anim, def.animation, performance.now(), def.durationMs, startedAt)
                snapshotActions.push({ playerId: r.id, actionId: p.action.id, zone: r.zone, startedAt, x: r.x, z: r.z })
              }
            }
          }
        }
        this.vehicles.onWelcome(m.cars ?? [])
        this.fairOverride = null
        // 伺服器佈置為 0 時不補送，所以先歸零；補送的 arena 約在同時抵達，不提示
        this.arenaQuietUntil = performance.now() + 1000
        this.arenaState.reset()
        // 快照帶進來的動作已直接套到角色上（不經 actionPerformed，不補播聲音、不補效果）；另外通知玩法，例如合力敲鐘要分組、對齊。
        this.events.emit('snapshotActions', { actions: snapshotActions })
        break
      }
      case 'join':
        if (m.player.id !== this.selfId) {
          this.players.upsert(m.player)
          this.sports.snapshotTeam(m.player.id, m.player.team ?? 0)
          this.sports.snapshotHold(m.player.id, m.player.hold ?? 0)
          this.events.emit('playerJoined', { id: m.player.id, name: m.player.name })
        }
        break
      case 'leave':
        this.players.remove(m.id)
        this.sports.remove(m.id)
        this.events.emit('playerLeft', { id: m.id })
        break
      case 'move':
        if (m.id !== this.selfId) this.players.setRemoteTarget(m.id, m.x, m.z, m.heading, m.moving, performance.now())
        break
      case 'moves': {
        const now = performance.now()
        for (const [n, x, z, heading, moving] of m.m) this.players.setRemoteTargetByN(n, x, z, heading, moving === 1, now)
        break
      }
      case 'sync': {
        const now = performance.now()
        for (const [n, x, z, heading, moving] of m.m) {
          if (n === this.selfN) this.correctLocal(x, z)
          else this.players.syncRemoteByN(n, x, z, heading, moving === 1, now)
        }
        break
      }
      case 'action':
        this.onRemoteAction(m)
        break
      case 'zone':
        if (m.id !== this.selfId) this.players.setRemoteZone(m.id, m.zone, m.x, m.z, m.heading, performance.now())
        break
      case 'chat':
        this.onChat(m)
        break
      case 'broom': {
        this.hasBroom = applyBroomMessage(m, this.selfId, this.hasBroom, this.players.remotes)
        this.pushUi(true)
        break
      }
      case 'outfit':
        // 自己的回音一律忽略：本機已立即套用，較舊的回音晚到不可把外觀改回去（setRemoteOutfit 只動遠端玩家）。
        if (m.id !== this.selfId) this.players.setRemoteOutfit(m.id, m.outfit)
        break
      case 'title': {
        const self = m.id === this.selfId
        const changed = this.players.setTitle(self ? null : m.id, m.track === null ? undefined : m)
        if (self && changed) this.pushUi(true)
        break
      }
      case 'titles': {
        const previous = this.unlockedTitles
        const entries = Object.entries(m.unlocked)
        if (previous && entries.length === Object.keys(previous).length && entries.every(([id, tier]) => previous[id] === tier)) break
        this.unlockedTitles = m.unlocked
        if (previous) {
          for (const [track, tier] of entries) {
            if (tier <= (previous[track] ?? 0)) continue
            this.toast('title.unlocked', { name: t(titleKey(track, tier)) })
            this.audio.play('daqing')
          }
        }
        this.pushUi(true)
        break
      }
      case 'merit':
        // 自己的回音一律忽略（含 welcome 後補送的那一則）：本機帳本為準
        if (shouldApplyMeritEcho(this.selfId, m.id)) this.players.setMerit(m.id, m.merit)
        break
      case 'name':
        if (m.id === this.selfId) {
          this.applySelfName(m.name, isRenamePending(this.renameSentAt, performance.now()) || m.name !== this.selfName)
          this.renameSentAt = -Infinity
        } else {
          this.players.rename(m.id, m.name)
        }
        break
      case 'pong':
        this.serverOffset = m.serverTime - performance.now()
        break
      case 'car':
        this.vehicles.onCar(m)
        // 自己剛領到車：視窗顯示抽到的車種，NPC 點頭。
        if (this.claimUi.pending && m.driver !== null && m.driver === this.selfId) {
          this.claimUi = { open: true, pending: false, result: m.kind, error: null }
          this.boothNpc.nod()
        }
        this.pushUi(true)
        this.wake()
        break
      case 'carGone':
        this.vehicles.onCarGone(m.c)
        this.pushUi(true)
        this.wake()
        break
      case 'fair':
        this.fairOverride = m.open
        this.pushUi(true)
        break
      case 'arena':
        // 只提示收到當下人在演武場的玩家；welcome 後的補送、走進演武場都不提示
        if (this.arenaState.set(m.layout) && this.zone === 'arena' && performance.now() > this.arenaQuietUntil) {
          this.toast('arena.changed', { name: t(ARENA_LAYOUTS[this.arenaState.layout]!.label) })
        }
        break
      case 'match':
        this.sports.onMatch(m)
        break
      case 'score':
        this.sports.onScore(m)
        break
      case 'team':
        this.sports.onTeam(m)
        break
      case 'hold':
        this.sports.onHold(m)
        break
      case 'round':
        this.sports.onRound(m)
        break
      case 'balls':
        this.sports.onBalls(m)
        break
      case 'cars':
        this.vehicles.onCars(m.ack, m.cars, performance.now())
        for (const c of m.cars) {
          if (c.bump !== 0) {
            this.vehicleAudio.playBump(c, this.players.local.mover.x, this.players.local.mover.z, performance.now())
          }
        }
        this.wake()
        break
      case 'knock':
        this.onKnock(m)
        this.wake()
        break
      case 'error':
        if (this.claimUi.pending) {
          // 領車被拒絕：原因顯示在視窗裡，不另外跳提示。
          this.claimUi = { open: true, pending: false, result: null, error: SERVER_ERRORS.get(m.code) ?? 'server.error' }
          this.pushUi(true)
          break
        }
        this.toast(SERVER_ERRORS.get(m.code) ?? 'server.error')
        break
    }
    if (m.t === 'welcome' || m.t === 'join' || m.t === 'leave' || m.t === 'name' || m.t === 'car' || m.t === 'carGone') this.pushUi(true)
    this.wake()
  }

  private onChat(m: Extract<ServerMessage, { t: 'chat' }>): void {
    const self = m.id === (this.selfId ?? 'local')
    const now = performance.now()
    const name = (self ? this.selfName : this.players.remotes.get(m.id)?.name) || t('player.visitor')
    this.chatLog = [...this.chatLog, { seq: ++this.chatSeq, id: m.id, name, text: m.text, at: m.at, seen: now, self }].slice(-CHAT_LOG_MAX)
    this.players.say(self ? null : m.id, m.text, now + CHAT_BUBBLE_MS)
    this.pushUi(true)
  }

  private onKnock(m: Extract<ServerMessage, { t: 'knock' }>): void {
    const now = performance.now()
    if (m.id === this.selfId) this.cancelSweep()
    else if (this.vehicles.riding !== null && isKnockDriver(this.vehicles.riderCar(this.selfId ?? 'local'), { x: m.x, z: m.z })) {
      // 別人被我開的車撞飛（撞擊位置離本機車輛夠近）：扣功德
      this.merit.add('hitPedestrian')
    }
    handleKnock(
      {
        selfId: this.selfId,
        serverOffset: this.serverOffset,
        fading: this.fading,
        local: this.players.local,
        clearLocalActions: () => {
          this.approach.cancel('knock')
          this.path = []
          this.lockedAction = null
          this.players.local.anim.clip = null
        },
        playAnim: (anim, clip, n, durationMs, startedAt) => {
          this.anim.play(anim, clip, n, durationMs, startedAt)
        },
        playAudio: (knockX, knockZ, selfX, selfZ) => {
          if (this.zone === 'courtyard') {
            this.vehicleAudio.playKnock(knockX, knockZ, selfX, selfZ)
          }
        },
        setKnockFlight: (flight) => {
          this.knockFlight = flight
        },
        syncLocalTransform: () => {
          this.players.syncLocalTransform()
        },
        remotes: this.players.remotes,
        applyRemoteKnock: (r, fromX, fromZ, toX, toZ, startAt, endAt) => {
          this.players.applyKnock(r, fromX, fromZ, toX, toZ, startAt, endAt)
        },
        syncRemoteByN: (n, x, z, heading, moving, time) => {
          this.players.syncRemoteByN(n, x, z, heading, moving, time)
        },
      },
      m,
      now,
    )
  }

  private onRemoteAction(m: Extract<ServerMessage, { t: 'action' }>): void {
    if (m.playerId === this.selfId) return
    const r = this.players.remotes.get(m.playerId)
    const def = this.actions.playback(m.id)
    if (!r || !def) return
    const now = performance.now()
    const startedAt = m.startedAt - this.serverOffset
    // 新的動作取代原本的動作片段；不鎖定的動作（例如誦經的「起身」）同時解除原本的鎖定。
    // 已經過期的動作也照樣取代（片段下一幀就結束），延遲很久才到的「起身」仍能讓對方停下來。
    r.lockedUntil = def.locksMovement ? startedAt + def.durationMs : Math.min(r.lockedUntil, startedAt)
    this.anim.play(r.anim, def.animation, now, def.durationMs, startedAt)
    if (now - startedAt > def.durationMs) {
      // 過期的一般動作不再播聲音、不通知玩法；只用來結束其他動作的（hidden）仍要通知，玩法才會停止對應的聲音
      if (def.hidden) this.events.emit('actionPerformed', { playerId: r.id, actionId: m.id, local: false, zone: r.zone, startedAt, x: r.x, z: r.z })
      return
    }
    if (def.sound && r.zone === this.zone && now - startedAt < 1500) {
      const local = this.players.local.mover
      const d = Math.hypot(r.x - local.x, r.z - local.z)
      this.audio.play(def.sound, { gain: Math.max(0, 1 - d / SFX_HEARING_RANGE) * 0.7 })
    }
    this.events.emit('actionPerformed', { playerId: r.id, actionId: m.id, local: false, zone: r.zone, startedAt, x: r.x, z: r.z })
  }

  // ---------- 玩法模組 ----------

  private setStatValue(key: string, label: MessageKey, value: string | number | null): void {
    if (value === null) this.stats.delete(key)
    else this.stats.set(key, { label, value })
    this.pushUi(true)
  }

  private installGameplay(): void {
    const api: GameplayApi = {
      actions: this.actions,
      animations: this.anim,
      audio: this.audio,
      events: this.events,
      toast: (text) => this.opts.onToast(text),
      scene: {
        swingBell: (strength) => {
          this.temple.swingBell(strength)
          this.wake()
        },
        strikeBell: (startedAt) => {
          this.striker.strike(startedAt)
          this.wake()
        },
        offerIncense: (censerId) => {
          if (this.incense.add(censerId, performance.now())) this.wake()
        },
        lightning: (playerId, startedAt) => this.strikeLightning(playerId, startedAt),
      },
      trigger: (actionId) => this.triggerAction(actionId),
      weather: () => ({
        level: this.stormLevel,
        outdoor: !this.zoneViews[this.zone].indoor,
        riding: this.vehicles.riding !== null,
        visible: !this.paused && !document.hidden && !this.fading,
      }),
      sport: {
        current: () => (this.zone === 'arena' ? this.sports.sportKey : null),
        aimDir: () => this.aimDir(),
        holding: () => this.sports.myHold,
        nearRack: () => this.sports.nearRack(this.players.local.mover.x, this.players.local.mover.z),
        nearBall: () => this.sports.nearBall(),
        team: () => this.sports.myTeam,
      },
      setStat: (key, label, value) => this.setStatValue(key, label, value),
      merit: {
        value: () => this.merit.value,
        add: (reason) => void this.merit.add(reason),
        onChange: (cb) => this.merit.onChange(cb),
      },
      clockOffset: () => this.serverOffset,
      localPosition: () => ({ x: this.players.local.mover.x, z: this.players.local.mover.z }),
      playerPosition: (id) => {
        if (id === 'local' || id === this.selfId) return { x: this.players.local.mover.x, z: this.players.local.mover.z, zone: this.zone }
        const r = this.players.remotes.get(id)
        return r ? { x: r.to.x, z: r.to.z, zone: r.zone } : null
      },
      retimeAction: (id, actionId, startedAt) => {
        const host = { actions: this.actions, anim: this.anim, local: this.players.local, remotes: this.players.remotes, selfId: this.selfId, lockedAction: this.lockedAction }
        if (retimePlayerAction(host, id, actionId, startedAt, performance.now())) this.wake()
      },
    }
    for (const mod of gameplayModules) {
      try {
        this.uninstallers.push(mod.install(api))
      } catch (err) {
        console.error(`玩法模組 ${mod.id} 安裝失敗`, err)
      }
    }
  }

  // ---------- UI 橋接 ----------

  private pushUi(force: boolean): void {
    if (this.disposed) return
    // 等待領車結果時斷線：請求或回覆已遺失，結束等待讓玩家重按
    if (this.claimUi.pending && this.net.connectionStatus !== 'online') this.claimUi = { ...this.claimUi, pending: false }
    const now = performance.now()
    const curOnline = this.net.enabled ? this.players.count : 1
    const curStatus = this.net.connectionStatus
    const curNetworkEnabled = this.net.enabled
    const curRoom = this.room
    const curQuality = this.quality
    const curAdaptiveLevel = this.adaptive.level
    const curContextLost = this.contextLost
    const curFading = this.fading
    const curZone = this.zone
    const curOutfit = this.players.local.outfit
    const curAuth = this.auth
    const curChatLen = this.chatLog.length
    const curStatsSize = this.stats.size

    // 檢查冷卻中的動作數量是否有變化（例如冷卻到期）
    let activeCooldowns = 0
    const actionList = this.actions.list()
    for (let i = 0; i < actionList.length; i++) {
      if (this.actions.readyAt(actionList[i]!.id) > now) {
        activeCooldowns++
      }
    }

    const curRide = this.vehicles.ui(this.players.local.mover.x, this.players.local.mover.z)
    // 走離 NPC 就關掉領車視窗（剛抽到車、正在看結果時不關）。
    if (this.claimUi.open && !curRide.booth && this.claimUi.result === null) this.claimUi = { open: false, pending: false, result: null, error: null }
    curRide.claim = this.claimUi
    if (curZone === 'courtyard' && this.net.enabled && this.selfId !== null) {
      const ss = sessionState(now + this.serverOffset)
      curRide.session = this.fairOverride === null ? { open: ss.open, secs: Math.ceil(ss.msToChange / 1000) } : { open: this.fairOverride, secs: 0, manual: true }
    }
    const { x, z } = this.players.local.mover
    const nearShed = this.nearToolShed()
    if (!nearShed) this.shedOpen = false
    const canSweep = this.hasBroom && !this.shedOpen && this.canGarden() && this.temple.leafField.nearest(x, z) !== null
    const stroke = this.sweepStart === null ? 0 : Math.min(3, 1 + Math.floor((now - this.sweepStart) / SWEEP_STROKE_MS))
    const canRelease = this.hasBroom && !nearShed && this.canGarden()
    const recipient = canRelease ? this.broomRecipient() : null
    this.displayedRecipient = recipient?.id ?? null
    const gardening = { canRelease, recipient: recipient?.name ?? null, nearShed, shedOpen: this.shedOpen, hasBroom: this.hasBroom, canSweep, stroke }
    this.gardeningPrompt = canRelease || nearShed || canSweep || stroke > 0
    const gardeningKey = `${canRelease}/${recipient?.id}/${recipient?.name}/${nearShed}/${this.shedOpen}/${this.hasBroom}/${canSweep}/${stroke}`
    const curMatch = this.sports.ui(curZone === 'arena')
    const curMatchKey = this.sports.uiKey(curZone === 'arena')
    const curRideKey = `${curRide.session ? `${curRide.session.open}/${curRide.session.secs}/${curRide.session.manual}` : ''}:${curRide.riding}:${curRide.nearCar}:${curRide.booth ? curRide.booth.left.join(',') : ''}:${this.claimUi.open}:${this.claimUi.pending}:${this.claimUi.result}:${this.claimUi.error}`

    let dirty = force
    if (!dirty) {
      if (
        curStatus !== this.lastUiStatus ||
        curNetworkEnabled !== this.lastUiNetworkEnabled ||
        curRoom !== this.lastUiRoom ||
        curOnline !== this.lastUiOnline ||
        curQuality !== this.lastUiQuality ||
        curAdaptiveLevel !== this.lastUiAdaptiveLevel ||
        curContextLost !== this.lastUiContextLost ||
        curFading !== this.lastUiFading ||
        curZone !== this.lastUiZone ||
        curOutfit !== this.lastUiOutfit ||
        curAuth !== this.lastUiAuth ||
        curChatLen !== this.lastUiChatLen ||
        curStatsSize !== this.lastUiStatsSize ||
        activeCooldowns !== this.lastUiPendingCooldowns ||
        gardeningKey !== this.lastGardeningKey ||
        curRideKey !== this.lastUiRideKey ||
        curMatchKey !== this.lastUiMatchKey
      ) {
        dirty = true
      }
    }

    const showStats = this.settings.showStats
    const curFps = now - this.lastRender > 1500 ? 0 : this.fps
    const r = this.renderer.stats
    const curCalls = r.calls
    const curTriangles = r.triangles
    const curFrameMs = this.frameMs
    const curRtt = this.rtt
    const curPos = this.debugPos()
    const curPosKey = curPos ? `${curPos.zone}:${curPos.x}:${curPos.z}:${curPos.heading}` : ''

    const curCorrectionP95 = this.vehicles.correctionP95

    if (!dirty && showStats) {
      if (
        curFps !== this.lastUiPerfFps ||
        curFrameMs !== this.lastUiPerfFrameMs ||
        curCalls !== this.lastUiPerfCalls ||
        curTriangles !== this.lastUiPerfTriangles ||
        curRtt !== this.lastUiPerfRtt ||
        curPosKey !== this.lastUiPerfPosKey ||
        curCorrectionP95 !== this.lastUiPerfCorrectionP95
      ) {
        dirty = true
      }
    }

    if (!dirty) return

    this.lastUiStatus = curStatus
    this.lastUiNetworkEnabled = curNetworkEnabled
    this.lastUiRoom = curRoom
    this.lastUiOnline = curOnline
    this.lastUiQuality = curQuality
    this.lastUiAdaptiveLevel = curAdaptiveLevel
    this.lastUiContextLost = curContextLost
    this.lastUiFading = curFading
    this.lastUiZone = curZone
    this.lastUiOutfit = curOutfit
    this.lastUiAuth = curAuth
    this.lastUiChatLen = curChatLen
    this.lastUiStatsSize = curStatsSize
    this.lastUiPendingCooldowns = activeCooldowns
    this.lastGardeningKey = gardeningKey
    this.lastUiRideKey = curRideKey
    this.lastUiMatchKey = curMatchKey
    this.lastUiPerfFps = curFps
    this.lastUiPerfFrameMs = curFrameMs
    this.lastUiPerfCalls = curCalls
    this.lastUiPerfTriangles = curTriangles
    this.lastUiPerfRtt = curRtt
    this.lastUiPerfPosKey = curPosKey
    this.lastUiPerfCorrectionP95 = curCorrectionP95

    const state: UiState = {
      unlockedTitles: this.unlockedTitles ?? {},
      selectedTitle: this.players.local.title?.track ?? null,
      status: curStatus,
      networkEnabled: curNetworkEnabled,
      room: curRoom,
      online: curOnline,
      quality: curQuality,
      adaptive: { level: curAdaptiveLevel, max: ADAPTIVE_LEVELS.length - 1 },
      contextLost: curContextLost,
      fading: curFading,
      zone: curZone,
      outfit: curOutfit,
      auth: curAuth,
      actions: actionList.filter((a) => !a.hidden && a.shown?.() !== false).map((a) => {
        const unavailable = a.unavailableReason?.(curZone)
        return {
          id: a.id,
          label: t(a.label),
          glyph: a.glyph,
          cooldownMs: a.cooldownMs,
          readyAt: this.actions.readyAt(a.id),
          ...(unavailable ? { unavailable } : {}),
        }
      }),
      chat: this.chatLog,
      stats: [...this.stats].map(([key, s]) => ({ key, label: t(s.label), value: s.value })),
      gardening,
      ride: curRide,
      arena: curZone === 'arena' ? { layout: this.arenaState.layout, layouts: ARENA_LAYOUTS.map((l) => ({ id: l.id, label: t(l.label) })) } : null,
      match: curMatch,
      perf: {
        fps: curFps,
        frameMs: curFrameMs,
        calls: curCalls,
        triangles: curTriangles,
        rttMs: curRtt,
        pos: curPos,
        carCorrectionP95: curCorrectionP95,
      },
    }

    this.opts.onUi(state)
  }

  /** 以目前語言提示（toast 以發出當下的語言為準，已顯示的不回頭改）。 */
  private toast(key: MessageKey, params?: Record<string, string | number>): void {
    this.opts.onToast(t(key, params))
  }

  /** 效能資訊面板的本機座標；沒開效能資訊時為 null。 */
  private debugPos(): DebugPosition | null {
    if (!this.settings.showStats) return null
    const m = this.players.local.mover
    return debugPosition(this.zone, m.x, m.z, m.heading)
  }

  private volumes() {
    const s = this.settings
    return { master: s.masterVolume, music: s.musicVolume, sfx: s.sfxVolume, muted: s.muted }
  }

  private maxVisibleFor(q: QualityLevel): number {
    return q === 'low' ? 40 : q === 'medium' ? 60 : 120
  }
}

