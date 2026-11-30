// 球的物理：固定步長的純函式積分器。前端、mock 伺服器與 Rust 伺服器（server/src/ball.rs）逐行相同，
// 以共用固定資料 server/tests/ball-script.json 鎖住結果。只用加減乘除與開根號，各平台結果一致。
// 這個檔沒有 import，Node 可以直接載入。設計見 docs/superpowers/specs/2026-11-29-arena-sports-00-foundation-design.md 第 4 節。

/** 固定步長（秒）：伺服器每秒 60 步。 */
export const BALL_DT = 1 / 60
/** 球速上限（m/s），規則寫錯時不會把球打飛。 */
export const BALL_MAX_SPEED = 30
/** 落地速度小於這個值（m/s）就不再彈起。 */
export const BOUNCE_MIN = 0.5
/** 碰到網時，沿網面方向的速度剩下多少。 */
export const NET_TANGENT = 0.5

export interface Ball {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
}

/** 各種球一組，放在 shared/balls.json。 */
export interface BallParams {
  radius: number
  gravity: number
  /** 線性阻力係數（1/s）。 */
  dragLinear: number
  /** 二次阻力係數（1/m）。 */
  dragQuadratic: number
  restitutionGround: number
  /** 貼地滾動時每秒的速度衰減（m/s²）。 */
  rollFriction: number
  restitutionWall: number
  /** 貼地且水平速度小於這個值（m/s）就停下。 */
  restLinger: number
}

export interface Court {
  /** 牆：球心離牆至少 radius。 */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number }
  /** 天花板高度：碰到就把往上的速度歸零。 */
  ceiling: number
  /** 垂直圓柱（門柱、網柱）。 */
  posts: ReadonlyArray<{ x: number; z: number; r: number; h: number }>
  /** 水平橫桿（橫樑）。 */
  bars: ReadonlyArray<{ ax: number; az: number; bx: number; bz: number; y: number; r: number }>
  /** 垂直的網面：axis 'x' 是 x = at 的面，沿 z 從 from 到 to；'z' 反之。高度 y0～y1。 */
  nets: ReadonlyArray<{ axis: 'x' | 'z'; at: number; from: number; to: number; y0: number; y1: number; restitution: number }>
  /** 要回報「球心穿過」的 x 平面（足球的球門線）。 */
  planes: ReadonlyArray<number>
  /** 水平的圓環（籃框）：中心 (x, y, z)，環半徑 R（到管心），管半徑 r。省略視為沒有。 */
  rings?: ReadonlyArray<{ x: number; y: number; z: number; R: number; r: number; restitution: number }>
  /** 軸對齊的方塊（籃板）。省略視為沒有。 */
  boxes?: ReadonlyArray<{ minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number; restitution: number }>
}

/** 這一步發生了什麼（只描述物理，規則由各運動判斷）。 */
export interface StepEvents {
  /** 落地彈起（落地速度不小於 BOUNCE_MIN）。 */
  ground: boolean
  /** 碰到網。 */
  net: boolean
  /** 球心穿過 planes 中的一個平面：at 是平面的 x，dir 是穿過的方向（+1 往 +x），y、z 是穿過那一點。一步最多回報一個。 */
  crossX: { at: number; dir: number; y: number; z: number } | null
  /** 以下三個只在發生時才有（沒有圓環與方塊的球場永遠不會出現）。 */
  /** 球心由上往下穿過第幾個圓環的框面，而且穿過點在環內（進籃）。一步最多回報一個。 */
  ringDown?: number
  /** 碰到圓環的管。 */
  rim?: boolean
  /** 碰到方塊。 */
  board?: boolean
}

/** 球是否靜止（貼地、沒有速度）。靜止的球不必每幀廣播。 */
export function ballAtRest(b: Ball, p: BallParams): boolean {
  return b.vx === 0 && b.vy === 0 && b.vz === 0 && b.y <= p.radius + 1e-6
}

/**
 * 往前一步（dt 秒，一律用 BALL_DT），直接改 ball。
 * 順序：阻力 → 重力 → 限速 → 位移 → 地面 → 牆與天花板 → 柱 → 橫桿 → 網 → 方塊 → 圓環 → 穿越平面 → 穿過圓環。各做一次，不迭代。
 */
/** from：這一步從哪裡算起（網的那一側、穿越平面），預設是球現在的位置；上一步之後球被直接移動過（帶球）時傳移動前的位置。 */
export function stepBall(b: Ball, dt: number, p: BallParams, c: Court, from: { x: number; y: number; z: number } = b): StepEvents {
  const ev: StepEvents = { ground: false, net: false, crossX: null }
  const px = from.x
  const py = from.y
  const pz = from.z
  const R = p.radius

  // 阻力
  const speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz)
  let k = 1 - (p.dragLinear + p.dragQuadratic * speed) * dt
  if (k < 0) k = 0
  b.vx *= k
  b.vy *= k
  b.vz *= k
  // 重力
  b.vy -= p.gravity * dt
  // 限速
  const s2 = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz)
  if (s2 > BALL_MAX_SPEED) {
    const f = BALL_MAX_SPEED / s2
    b.vx *= f
    b.vy *= f
    b.vz *= f
  }
  // 位移
  b.x += b.vx * dt
  b.y += b.vy * dt
  b.z += b.vz * dt

  // 地面
  if (b.y < R) {
    b.y = R
    if (b.vy < 0) {
      if (-b.vy < BOUNCE_MIN) {
        b.vy = 0
      } else {
        b.vy = -b.vy * p.restitutionGround
        ev.ground = true
      }
    }
  }
  // 貼地滾動的摩擦
  if (b.y <= R && b.vy === 0) {
    const h = Math.sqrt(b.vx * b.vx + b.vz * b.vz)
    const left = h - p.rollFriction * dt
    if (left < p.restLinger) {
      b.vx = 0
      b.vz = 0
    } else {
      b.vx *= left / h
      b.vz *= left / h
    }
  }

  // 牆與天花板
  if (b.x < c.bounds.minX + R) {
    b.x = c.bounds.minX + R
    if (b.vx < 0) b.vx = -b.vx * p.restitutionWall
  } else if (b.x > c.bounds.maxX - R) {
    b.x = c.bounds.maxX - R
    if (b.vx > 0) b.vx = -b.vx * p.restitutionWall
  }
  if (b.z < c.bounds.minZ + R) {
    b.z = c.bounds.minZ + R
    if (b.vz < 0) b.vz = -b.vz * p.restitutionWall
  } else if (b.z > c.bounds.maxZ - R) {
    b.z = c.bounds.maxZ - R
    if (b.vz > 0) b.vz = -b.vz * p.restitutionWall
  }
  if (b.y > c.ceiling - R) {
    b.y = c.ceiling - R
    if (b.vy > 0) b.vy = 0
  }

  // 垂直圓柱：只看水平距離，球心高於柱頂就不碰
  for (const q of c.posts) {
    if (b.y > q.h) continue
    const dx = b.x - q.x
    const dz = b.z - q.z
    const d = Math.sqrt(dx * dx + dz * dz)
    const min = q.r + R
    if (d >= min) continue
    const nx = d < 1e-9 ? 1 : dx / d
    const nz = d < 1e-9 ? 0 : dz / d
    b.x = q.x + nx * min
    b.z = q.z + nz * min
    const vn = b.vx * nx + b.vz * nz
    if (vn < 0) {
      b.vx -= (1 + p.restitutionWall) * vn * nx
      b.vz -= (1 + p.restitutionWall) * vn * nz
    }
  }

  // 水平橫桿：球心到線段最近點的距離
  for (const q of c.bars) {
    const ex = q.bx - q.ax
    const ez = q.bz - q.az
    const len2 = ex * ex + ez * ez
    let t = len2 < 1e-12 ? 0 : ((b.x - q.ax) * ex + (b.z - q.az) * ez) / len2
    if (t < 0) t = 0
    else if (t > 1) t = 1
    const dx = b.x - (q.ax + ex * t)
    const dy = b.y - q.y
    const dz = b.z - (q.az + ez * t)
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const min = q.r + R
    if (d >= min) continue
    const nx = d < 1e-9 ? 0 : dx / d
    const ny = d < 1e-9 ? 1 : dy / d
    const nz = d < 1e-9 ? 0 : dz / d
    b.x = q.ax + ex * t + nx * min
    b.y = q.y + ny * min
    b.z = q.az + ez * t + nz * min
    const vn = b.vx * nx + b.vy * ny + b.vz * nz
    if (vn < 0) {
      b.vx -= (1 + p.restitutionWall) * vn * nx
      b.vy -= (1 + p.restitutionWall) * vn * ny
      b.vz -= (1 + p.restitutionWall) * vn * nz
    }
  }

  // 網：球留在這一步開始時所在的那一側
  for (const q of c.nets) {
    if (b.y < q.y0 || b.y > q.y1) continue
    const along = q.axis === 'x' ? b.z : b.x
    if (along < q.from || along > q.to) continue
    const before = (q.axis === 'x' ? px : pz) - q.at
    const side = before < 0 ? -1 : 1
    const dist = ((q.axis === 'x' ? b.x : b.z) - q.at) * side
    if (dist >= R) continue
    ev.net = true
    if (q.axis === 'x') {
      b.x = q.at + side * R
      if (b.vx * side < 0) b.vx = -b.vx * q.restitution
      b.vy *= NET_TANGENT
      b.vz *= NET_TANGENT
    } else {
      b.z = q.at + side * R
      if (b.vz * side < 0) b.vz = -b.vz * q.restitution
      b.vx *= NET_TANGENT
      b.vy *= NET_TANGENT
    }
  }

  // 方塊：先看這一步球心有沒有沿 x 穿過方塊的中面（薄板一步就穿得過去），有就擋在進來的那一面；否則看球心到方塊最近點的距離
  for (const q of c.boxes ?? []) {
    const mid = (q.minX + q.maxX) / 2
    const a = px - mid
    const e = b.x - mid
    if ((a < 0 && e >= 0) || (a > 0 && e <= 0)) {
      const f = a / (a - e)
      const y = py + (b.y - py) * f
      const z = pz + (b.z - pz) * f
      if (y >= q.minY && y <= q.maxY && z >= q.minZ && z <= q.maxZ) {
        ev.board = true
        b.x = a < 0 ? q.minX - R : q.maxX + R
        if (b.vx * a < 0) b.vx = -b.vx * q.restitution
        continue
      }
    }
    const cx = b.x < q.minX ? q.minX : b.x > q.maxX ? q.maxX : b.x
    const cy = b.y < q.minY ? q.minY : b.y > q.maxY ? q.maxY : b.y
    const cz = b.z < q.minZ ? q.minZ : b.z > q.maxZ ? q.maxZ : b.z
    const dx = b.x - cx
    const dy = b.y - cy
    const dz = b.z - cz
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (d >= R) continue
    ev.board = true
    // 球心在方塊裡（從上下或側邊進來的）：往上推出去
    const nx = d < 1e-9 ? 0 : dx / d
    const ny = d < 1e-9 ? 1 : dy / d
    const nz = d < 1e-9 ? 0 : dz / d
    b.x = cx + nx * R
    b.y = (d < 1e-9 ? q.maxY : cy) + ny * R
    b.z = cz + nz * R
    const vn = b.vx * nx + b.vy * ny + b.vz * nz
    if (vn < 0) {
      b.vx -= (1 + q.restitution) * vn * nx
      b.vy -= (1 + q.restitution) * vn * ny
      b.vz -= (1 + q.restitution) * vn * nz
    }
  }

  // 圓環：球心到環上最近點（管心）的距離；球心在環的軸上時不碰
  for (const q of c.rings ?? []) {
    const hx = b.x - q.x
    const hz = b.z - q.z
    const h = Math.sqrt(hx * hx + hz * hz)
    if (h < 1e-9) continue
    const cx = q.x + (hx / h) * q.R
    const cz = q.z + (hz / h) * q.R
    const dx = b.x - cx
    const dy = b.y - q.y
    const dz = b.z - cz
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const min = q.r + R
    if (d >= min) continue
    ev.rim = true
    const nx = d < 1e-9 ? 0 : dx / d
    const ny = d < 1e-9 ? 1 : dy / d
    const nz = d < 1e-9 ? 0 : dz / d
    b.x = cx + nx * min
    b.y = q.y + ny * min
    b.z = cz + nz * min
    const vn = b.vx * nx + b.vy * ny + b.vz * nz
    if (vn < 0) {
      b.vx -= (1 + q.restitution) * vn * nx
      b.vy -= (1 + q.restitution) * vn * ny
      b.vz -= (1 + q.restitution) * vn * nz
    }
  }

  // 穿越平面（以這一步前後的球心判斷）
  for (const at of c.planes) {
    const a = px - at
    const e = b.x - at
    if ((a < 0 && e >= 0) || (a > 0 && e <= 0)) {
      const f = a / (a - e)
      ev.crossX = { at, dir: a < 0 ? 1 : -1, y: py + (b.y - py) * f, z: pz + (b.z - pz) * f }
      break
    }
  }
  // 由上往下穿過圓環的框面，而且穿過點在環內
  const rings = c.rings ?? []
  for (let i = 0; i < rings.length; i++) {
    const q = rings[i]!
    if (py <= q.y || b.y > q.y) continue
    const f = (py - q.y) / (py - b.y)
    const dx = px + (b.x - px) * f - q.x
    const dz = pz + (b.z - pz) * f - q.z
    if (Math.sqrt(dx * dx + dz * dz) < q.R) {
      ev.ringDown = i
      break
    }
  }
  return ev
}
