/**
 * 碰碰車的撞擊音效：撞到車、建築、樹與人各有自己的聲音，全部即時合成（沒有音檔）。
 * 每個聲音由「低頻的撞擊」加上能辨認材質的那一層組成：
 * - 車：橡膠圈相撞的悶響、空心車殼的共鳴、車架金屬的輕響。
 * - 建築（含石燈籠、香爐、圍牆）：又低又乾的一聲，帶砂石的粗糙感，沒有餘韻。
 * - 樹：樹幹的「叩」，接著樹冠被震得沙沙作響。
 * - 人：軟軟的「咚」，飛出去時一聲先升後降的「咻」，落地一聲輕響（配合撞飛的 Q 版演出）。
 * random 可注入，方便產生可重現的結果。
 */

const TAU = 2 * Math.PI

type Sample = (t: number) => number

/** 逐取樣算出波形、頭尾淡化避免爆音、正規化到 0.8。 */
function render(ctx: BaseAudioContext, seconds: number, sample: Sample): AudioBuffer {
  const sr = ctx.sampleRate
  const len = Math.floor(sr * seconds)
  const buffer = ctx.createBuffer(1, len, sr)
  const data = buffer.getChannelData(0)
  const attack = Math.floor(sr * 0.002)
  const fade = Math.floor(sr * 0.02)
  let peak = 0
  for (let i = 0; i < len; i++) {
    const v = sample(i / sr) * Math.min(1, i / attack, (len - i) / fade)
    data[i] = v
    peak = Math.max(peak, Math.abs(v))
  }
  const norm = peak > 0 ? 0.8 / peak : 1
  for (let i = 0; i < len; i++) data[i]! *= norm
  return buffer
}

/** 音高從 from 滑到 to（Hz，時間常數 glide 秒）的正弦波；每個取樣呼叫一次。 */
function sweep(sr: number, from: number, to: number, glide: number): Sample {
  let phase = 0
  return (t) => {
    phase += (TAU * (to + (from - to) * Math.exp(-t / glide))) / sr
    return Math.sin(phase)
  }
}

/** 單極點濾波的雜訊：k 越小越悶。回傳 [低頻, 高頻（白噪音減掉低頻）]，每個取樣呼叫一次。 */
function noise(random: () => number, k: number): () => [low: number, high: number] {
  let low = 0
  return () => {
    const white = random() * 2 - 1
    low += k * (white - low)
    return [low, white - low]
  }
}

/** 車撞車。 */
export function synthesizeBumpCar(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  const thump = sweep(ctx.sampleRate, 150, 62, 0.03)
  const rubber = noise(random, 0.18)
  return render(ctx, 0.5, (t) =>
    thump(t) * Math.exp(-t / 0.09) +
    // 空心車殼的兩個共鳴
    0.35 * Math.sin(TAU * 233 * t) * Math.exp(-t / 0.06) +
    0.22 * Math.sin(TAU * 371 * t) * Math.exp(-t / 0.045) +
    2.5 * rubber()[0] * Math.exp(-t / 0.02) +
    // 車架金屬的輕響
    0.07 * (Math.sin(TAU * 1130 * t) + 0.7 * Math.sin(TAU * 1870 * t)) * Math.exp(-t / 0.07),
  )
}

/** 車撞建築、石燈籠、香爐或圍牆。 */
export function synthesizeBumpWall(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  const thump = sweep(ctx.sampleRate, 110, 48, 0.025)
  const grit = noise(random, 0.35)
  return render(ctx, 0.35, (t) =>
    thump(t) * Math.exp(-t / 0.07) +
    0.3 * Math.sin(TAU * 190 * t) * Math.exp(-t / 0.02) +
    // 砂石：一開始很密，之後零星地落
    grit()[0] * (1.6 * Math.exp(-t / 0.012) + 0.35 * Math.exp(-t / 0.09)),
  )
}

/** 樹冠開始沙沙作響的時間（秒，撞擊傳到樹冠）。 */
const LEAVES_DELAY = 0.04

/** 車撞樹。 */
export function synthesizeBumpTree(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  const leaves = noise(random, 0.25)
  return render(ctx, 1.1, (t) => {
    const trunk =
      Math.sin(TAU * 172 * t) * Math.exp(-t / 0.05) +
      0.5 * Math.sin(TAU * 433 * t) * Math.exp(-t / 0.022) +
      0.25 * Math.sin(TAU * 910 * t) * Math.exp(-t / 0.01)
    const u = t - LEAVES_DELAY
    // 抖動著慢慢停下來
    const shake = u < 0 ? 0 : (1 - Math.exp(-u / 0.05)) * Math.exp(-u / 0.3) * (0.6 + 0.4 * Math.sin(TAU * 11 * t))
    return trunk + 0.35 * leaves()[1] * shake
  })
}

/** 車撞人：flight 是被撞飛到落地的時間（秒），「咻」與落地聲對齊它。 */
export function synthesizeKnock(ctx: BaseAudioContext, flight = 0.9, random: () => number = Math.random): AudioBuffer {
  const sr = ctx.sampleRate
  const bonk = sweep(sr, 330, 150, 0.04)
  const soft = noise(random, 0.12)
  let whistle = 0
  return render(ctx, flight + 0.25, (t) => {
    const pad = soft()[0]
    let v = bonk(t) * Math.exp(-t / 0.07) + 2 * pad * Math.exp(-t / 0.015)
    if (t < flight) {
      const arc = Math.sin((Math.PI * t) / flight)
      whistle += (TAU * (520 + 700 * arc)) / sr
      v += 0.16 * Math.sin(whistle) * arc * arc
    } else {
      const u = t - flight
      v += 0.5 * Math.sin(TAU * 95 * u) * Math.exp(-u / 0.05) + 1.5 * pad * Math.exp(-u / 0.02)
    }
    return v
  })
}

/** 踢足球：皮球的「砰」，短促的悶響加一點皮面的啪聲，沒有餘韻。 */
export function synthesizeKick(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  const thump = sweep(ctx.sampleRate, 210, 85, 0.015)
  const leather = noise(random, 0.4)
  return render(ctx, 0.22, (t) =>
    thump(t) * Math.exp(-t / 0.045) +
    // 皮球裡的空氣：一聲很短的共鳴
    0.3 * Math.sin(TAU * 340 * t) * Math.exp(-t / 0.02) +
    1.2 * leather()[0] * Math.exp(-t / 0.006),
  )
}

/** 進球的大鼓：低沉的「咚」，鼓皮的音高落下、鼓身的嗡聲留一點短餘韻。 */
export function synthesizeDrum(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  const skin = sweep(ctx.sampleRate, 105, 58, 0.06)
  const mallet = noise(random, 0.08)
  return render(ctx, 1.6, (t) =>
    skin(t) * Math.exp(-t / 0.45) +
    0.35 * Math.sin(TAU * 58 * 1.59 * t) * Math.exp(-t / 0.18) +
    0.18 * Math.sin(TAU * 58 * 2.14 * t) * Math.exp(-t / 0.1) +
    // 包布的鼓槌
    2.5 * mallet()[0] * Math.exp(-t / 0.012),
  )
}

/** 羽毛球擊拍：短而高的「啪」，拍線的高頻雜訊為主，加一聲很短的拍框鳴響。 */
export function synthesizeRacket(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  const strings = noise(random, 0.5)
  return render(ctx, 0.12, (t) =>
    1.4 * strings()[1] * Math.exp(-t / 0.004) +
    0.35 * Math.sin(TAU * 1850 * t) * Math.exp(-t / 0.012) +
    0.2 * Math.sin(TAU * 2900 * t) * Math.exp(-t / 0.006),
  )
}

/** 排球擊球：手掌拍在球皮上的清脆「啪」，以中高頻的雜訊為主，加一聲很短的球體空氣共鳴；比踢足球輕而亮、比擊拍低而厚。 */
export function synthesizeSlap(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  const palm = noise(random, 0.3)
  const body = sweep(ctx.sampleRate, 420, 260, 0.01)
  return render(ctx, 0.15, (t) => {
    const [low, high] = palm()
    return 1.1 * high * Math.exp(-t / 0.005) + 0.8 * low * Math.exp(-t / 0.01) + 0.45 * body(t) * Math.exp(-t / 0.025)
  })
}

/** 籃球進網：網子擦過球的「唰」，帶通的雜訊先強後弱、音色由亮轉暗，沒有撞擊。 */
export function synthesizeSwish(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  const net = noise(random, 0.45)
  return render(ctx, 0.4, (t) => {
    const [low, high] = net()
    // 0.02 秒內漲起來，之後慢慢收掉；後段只剩比較悶的低頻
    const env = (1 - Math.exp(-t / 0.02)) * Math.exp(-t / 0.11)
    return env * (high * Math.exp(-t / 0.08) + 0.8 * low)
  })
}

/** 打到籃框：鐵框的「鏘」，幾個不成諧波的金屬泛音，餘韻比撞擊長。 */
export function synthesizeRim(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  const hit = noise(random, 0.6)
  return render(ctx, 0.7, (t) =>
    Math.sin(TAU * 620 * t) * Math.exp(-t / 0.18) +
    0.6 * Math.sin(TAU * 1310 * t) * Math.exp(-t / 0.12) +
    0.35 * Math.sin(TAU * 2270 * t) * Math.exp(-t / 0.07) +
    1.2 * hit()[1] * Math.exp(-t / 0.004),
  )
}

/** 打到籃板：木板的「咚」，低而乾，帶一點板子的共鳴。 */
export function synthesizeBoard(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  const thump = sweep(ctx.sampleRate, 190, 120, 0.02)
  const wood = noise(random, 0.25)
  return render(ctx, 0.3, (t) =>
    thump(t) * Math.exp(-t / 0.05) +
    0.3 * Math.sin(TAU * 410 * t) * Math.exp(-t / 0.03) +
    1.4 * wood()[0] * Math.exp(-t / 0.008),
  )
}

/** 運球觸地：充氣皮球拍在鋪石上的「砰」，比踢足球短、帶一聲球體空氣的共鳴。 */
export function synthesizeDribble(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  const thump = sweep(ctx.sampleRate, 170, 95, 0.012)
  const skin = noise(random, 0.35)
  return render(ctx, 0.18, (t) =>
    thump(t) * Math.exp(-t / 0.035) +
    0.4 * Math.sin(TAU * 290 * t) * Math.exp(-t / 0.03) +
    1.3 * skin()[0] * Math.exp(-t / 0.005),
  )
}

/** 丟躲避球出手：短的「咻」，帶通雜訊的中心頻率由高往下掃，0.03 秒漲起、很快收掉。 */
export function synthesizeWhoosh(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  let low = 0
  let lower = 0
  return render(ctx, 0.25, (t) => {
    // 兩級單極點濾波：一級的截止頻率隨時間下降、減掉更低的一級，得到往下掃的帶通
    const k = 0.05 + 0.3 * Math.exp(-t / 0.08)
    low += k * (random() * 2 - 1 - low)
    lower += 0.03 * (low - lower)
    const env = (1 - Math.exp(-t / 0.03)) * Math.exp(-t / 0.06)
    return env * (low - lower)
  })
}

/** 躲避球打到人：軟球的「噗」，比踢足球更悶、更短，沒有皮面的啪聲。 */
export function synthesizeThud(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  const thump = sweep(ctx.sampleRate, 160, 70, 0.02)
  const soft = noise(random, 0.1)
  return render(ctx, 0.2, (t) => thump(t) * Math.exp(-t / 0.04) + 1.5 * soft()[0] * Math.exp(-t / 0.012))
}
