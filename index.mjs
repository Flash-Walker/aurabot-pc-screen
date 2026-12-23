/**
 * pc-screen（Aurabot V2 · API 3 移植版）
 *
 * 只读地看主人 Windows 电脑的屏幕（多显示器）。
 * 从 V1 版（api:1）移植：工具/口令/定时读屏/缓存行为不变，调用层换成 V2 ctx。
 */
import { Schema, h } from 'aurabot'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'

const INTERVALS = [
  ['10', '10 秒'],
  ['30', '30 秒'],
  ['60', '1 分钟'],
  ['300', '5 分钟'],
  ['600', '10 分钟'],
  ['1800', '30 分钟'],
  ['3600', '1 小时'],
  ['10800', '3 小时'],
  ['21600', '6 小时'],
  ['32400', '9 小时'],
]
const INTERVAL_SECONDS = new Set(INTERVALS.map(([v]) => Number(v)))
const REUSE_MS = 180_000

const START_RE = /(允许你?读我的?屏幕|允许你?看我的?屏幕|授权你?读屏|授权读屏|给你权限.{0,12}(读|看).{0,6}屏幕)/
const STOP_RE = /(收回读屏权限|收回权限|停止读屏|停止看屏幕|不要读我屏幕|不要看我的屏幕|别读我屏幕|别看我屏幕|关掉读屏|别读屏了|肥鱼.{0,6}别看了)/

function normalizeText(s) {
  return String(s || '').replace(/\s+/g, '').replace(/[，。！？,.!?、:：;；"'“”‘’（）()【】\[\]]/g, '')
}

function intervalLabel(sec) {
  const hit = INTERVALS.find(([v]) => Number(v) === Number(sec))
  return hit ? hit[1] : `${sec} 秒`
}

function intervalMs(v) {
  const n = Math.trunc(Number(v))
  const sec = INTERVAL_SECONDS.has(n) ? n : 300
  return sec * 1000
}

function parseIntervalSeconds(text) {
  const m = /每(?:隔)?(\d{1,4})(秒钟|秒|s|分钟|分|m|小时|钟头|h)/i.exec(text)
  if (!m) return null
  const n = Number(m[1])
  if (!Number.isFinite(n) || n <= 0) return null
  const unit = String(m[2]).toLowerCase()
  if (/^(秒钟|秒|s)$/.test(unit)) return n
  if (/^(分钟|分|m)$/.test(unit)) return n * 60
  return n * 3600
}

function clipChars(s, n) {
  const str = String(s || '').replace(/[\r\n]+/g, ' ').trim()
  const chars = Array.from(str)
  if (chars.length <= n) return str
  const cut = chars.slice(0, n - 1).join('')
  const m = cut.match(/.*[。！？!?；;，,]/s)
  if (m && Array.from(m[0]).length >= Math.floor(n * 0.6)) return m[0]
  return cut + '…'
}

export const name = '电脑屏幕'
export const version = '0.2.0'
export const description = '只读地看主人 Windows 电脑的屏幕（多显示器）：按间隔自动看一眼并主动说一句，也可以被她随时调用看图'
export const usage = '主人私聊说「肥鱼，现在给你权限，允许你读我的屏幕」开启定时读屏（默认每 5 分钟）；说「肥鱼，收回读屏权限」关闭；/读屏幕 手动看一次；工具 pc_screen_look 可随时看图（detail=true 精读文字，recent=1~3 回看最近缓存的截图）。'

export const config = Schema.object({
  enabled: Schema.boolean().default(false).title('读屏开关').description('打开后按间隔定时看屏幕并主动发一句；也可以在主人在 QQ 私聊里说「肥鱼，现在给你权限，允许你读我的屏幕」开启'),
  interval: Schema.union(INTERVALS.map(([v, l]) => Schema.const(v).title(l))).default('300').title('读屏间隔'),
  keep: Schema.number().min(1).max(20).step(1).default(3).title('保留最近几张截图').description('默认 3；越大她记得越具体，token 也越贵'),
})

export function apply(ctx) {
  const dataRoot = ctx.dataDir()
  const shotsRoot = path.join(dataRoot, 'shots')
  const manifestPath = path.join(dataRoot, 'shots.json')

  let nextDue = 0
  let wasEnabled = false
  let busy = false
  const startedAt = Date.now()

  const log = ctx.logger

  function config() { return ctx.config }
  function keepCount() {
    const n = Math.trunc(Number(ctx.config.keep) || 3)
    return Math.max(1, Math.min(20, n))
  }

  async function ensureDirs() { await fs.mkdir(shotsRoot, { recursive: true }) }

  async function readManifest() {
    try {
      const j = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
      return j && Array.isArray(j.entries) ? j : { entries: [] }
    } catch { return { entries: [] } }
  }
  async function writeManifest(m) { await fs.writeFile(manifestPath, JSON.stringify(m, null, 2), 'utf8') }
  async function exists(p) { try { await fs.stat(p); return true } catch { return false } }

  async function addEntry(entry) {
    await ensureDirs()
    const m = await readManifest()
    m.entries.push(entry)
    const keep = keepCount()
    while (m.entries.length > keep) {
      const old = m.entries.shift()
      const oldDir = path.resolve(String(old?.dir || ''))
      const base = path.resolve(shotsRoot) + path.sep
      if (oldDir.startsWith(base)) await fs.rm(oldDir, { recursive: true, force: true }).catch(() => {})
    }
    await writeManifest(m)
  }

  async function latestFreshEntry() {
    const m = await readManifest()
    const e = m.entries[m.entries.length - 1]
    if (!e || Date.now() - Number(e.at || 0) > REUSE_MS) return null
    for (const mon of e.monitors || []) if (!(await exists(mon.detail))) return null
    return e
  }

  function runCapture(outDir) {
    return new Promise((resolve) => {
      const script = path.join(ctx.pluginDir, 'capture.ps1')
      execFile(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', script, '-OutDir', outDir, '-MaxSmall', '1280', '-MaxDetail', '2000'],
        { windowsHide: true, timeout: 60_000, maxBuffer: 30 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) { resolve({ ok: false, error: String(stderr || err.message || err).trim() }); return }
          const text = String(stdout || '').replace(/^\uFEFF/, '').trim()
          const i = text.indexOf('{')
          if (i < 0) { resolve({ ok: false, error: '无法解析截图输出' }); return }
          try { resolve(JSON.parse(text.slice(i))) } catch (e) {
            resolve({ ok: false, error: '无法解析截图输出：' + String(e?.message || e) })
          }
        },
      )
    })
  }

  async function captureFresh() {
    await ensureDirs()
    const dir = path.join(shotsRoot, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    await fs.mkdir(dir, { recursive: true })
    const r = await runCapture(dir)
    if (!r || !r.ok) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
      return { ok: false, error: (r && r.error) || '截图失败' }
    }
    if (r.locked || !Array.isArray(r.monitors) || !r.monitors.length) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
      return { ok: true, locked: true }
    }
    const entry = {
      at: Date.now(),
      dir,
      monitors: r.monitors.map((m) => ({
        name: String(m.name || ''),
        primary: !!m.primary,
        width: Number(m.width) || 0,
        height: Number(m.height) || 0,
        small: String(m.small || ''),
        detail: String(m.detail || ''),
      })),
    }
    await addEntry(entry)
    return { ok: true, locked: false, entry }
  }

  async function cachedEntries(n, detail) {
    const m = await readManifest()
    const out = []
    for (const e of m.entries.slice(-n)) {
      const mons = []
      for (const mon of e.monitors || []) {
        const file = detail ? mon.detail : mon.small
        if (await exists(file)) mons.push(mon)
      }
      if (mons.length) out.push({ ...e, monitors: mons })
    }
    return out
  }

  function clockOf(ts) {
    const d = new Date(Number(ts) || Date.now())
    const p = (x) => String(x).padStart(2, '0')
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  }

  async function describe(entryOrList, { detail = false, question = '' } = {}) {
    const entries = Array.isArray(entryOrList) ? entryOrList : [entryOrList]
    const images = []
    const labels = []
    let imgNo = 0
    for (let ei = 0; ei < entries.length; ei++) {
      const entry = entries[ei]
      for (let i = 0; i < (entry.monitors || []).length; i++) {
        const mon = entry.monitors[i]
        const file = detail ? mon.detail : mon.small
        const buf = await fs.readFile(file)
        imgNo++
        images.push({ data: buf.toString('base64'), mediaType: 'image/jpeg' })
        labels.push(`图${imgNo}（${clockOf(entry.at)}）：${mon.name}${mon.primary ? '（主显示器）' : ''} ${mon.width}x${mon.height}`)
      }
    }
    const system = '你是只读的电脑屏幕观察员。只说你在截图里真正看到的内容，看不清就说看不清，不要猜测、不要编造。'
    const base = entries.length > 1
      ? `下面是主人 Windows 电脑最近 ${entries.length} 次截屏（按时间从旧到新）的 ${images.length} 张图：${labels.join('；')}。`
      : `这是主人 Windows 电脑的屏幕，一共 ${images.length} 张截图：${labels.join('；')}。`
    const q = String(question || '').trim()
    const text = detail
      ? `${base}\n${q ? `主人的问题：${q}\n` : ''}请先用一句话概述整体，再尽量完整地读出与问题相关的屏幕文字（代码、日志、文档、报错原文、窗口标题、按钮/菜单文字等）；可以分屏、分时间说明；这一档不受 50 字限制。`
      : `${base}\n${q ? `主人的问题：${q}\n` : ''}请用一句不超过 50 字的话概括${entries.length > 1 ? '主人最近' : '主人现在'}在做什么（在用什么软件、看什么内容${entries.length > 1 ? '，必要时点出变化' : ''}）。只输出这一句。`
    const out = await ctx.ask({ system, text, images, maxTokens: detail ? 2000 : 800 })
    return String(out || '').trim()
  }

  /** 主人私聊目标（V2：owners 里带 platform / userId / botId） */
  function ownerEndpoint() {
    const owners = Array.isArray(ctx.root.config.owners) ? ctx.root.config.owners : []
    const o = owners.find((x) => x && x.role === 5) || owners[0]
    if (!o) return null
    let bot = o.botId ? ctx.bots.get(o.botId, o.platform) : undefined
    if (!bot) bot = ctx.bots.find((b) => b.platform === o.platform && b.status === 'online')
    if (!bot) return null
    return { owner: o, bot }
  }

  async function makeComment(desc) {
    const ep = ownerEndpoint()
    if (!ep) return clipChars(desc, 50)
    try {
      const raw = await ctx.think(
        ep.bot,
        { type: 'private', id: String(ep.owner.userId) },
        `【电脑屏幕·定时观察】你刚刚看了一眼主人的电脑屏幕，看到的情况是：${desc}\n` +
        '像平时一样在 QQ 私聊里主动跟主人搭一句话：口语、自然、不超过 50 字，可以说你在看主人做什么。不要说你"截了图"，不要编造没看到的内容。只输出这一句话。',
        { title: '电脑屏幕', timeoutMs: 60_000, noTools: true },
      )
      const text = clipChars(String(raw || '').trim(), 50)
      if (text) return text
    } catch (e) {
      log.warn('[pc-screen] 生成评论失败：' + String(e?.message || e))
    }
    return clipChars(desc, 50)
  }

  async function lookAndSpeak() {
    if (busy) return
    busy = true
    try {
      if (ctx.root.config.enabled === false) return
      const ep = ownerEndpoint()
      if (!ep) { log.warn('[pc-screen] 没有绑定在线的主人 QQ 机器人，跳过自动读屏'); return }
      const cap = await captureFresh()
      if (!cap.ok) { log.warn('[pc-screen] 截图失败：' + cap.error); return }
      if (cap.locked) { log.info('[pc-screen] 屏幕锁定/全黑，跳过'); return }
      const desc = await describe(cap.entry, { detail: false })
      if (!desc) return
      const comment = await makeComment(desc)
      if (comment) {
        await ep.bot.sendPrivateMessage(String(ep.owner.userId), h.text(comment), { proactive: true })
      }
    } catch (e) {
      log.warn('[pc-screen] 自动读屏失败：' + String(e?.message || e))
    } finally {
      busy = false
    }
  }

  function quietNow() {
    let q = ctx.root.config.group?.quietHours || ctx.root.config.chat?.group?.quietHours
    const s = Array.isArray(q) && q.length === 2 ? Number(q[0]) : 1
    const e = Array.isArray(q) && q.length === 2 ? Number(q[1]) : 8
    const hr = new Date().getHours()
    return s < e ? (hr >= s && hr < e) : (hr >= s || hr < e)
  }

  async function tick() {
    const s = ctx.config
    const on = !!s.enabled
    if (!on) { wasEnabled = false; nextDue = 0; return }
    if (!wasEnabled) {
      wasEnabled = true
      nextDue = Date.now() + intervalMs(s.interval)
      // 面板里刚手动打开（不是模块启动时就带着 enabled）：立刻看一次
      if (Date.now() - startedAt > 5000) {
        ctx.setTimeout(() => { lookAndSpeak().catch((e) => log.warn('[pc-screen] 面板开启后读屏失败：' + String(e?.message || e))) }, 300)
      }
      return
    }
    if (busy || Date.now() < nextDue) return
    nextDue = Date.now() + intervalMs(s.interval)
    if (ctx.root.config.enabled === false) return
    if (quietNow()) { log.debug('[pc-screen] 跳过自动读屏：安静时段'); return }
    await lookAndSpeak()
  }

  ctx.setInterval(() => { tick().catch((e) => log.warn('[pc-screen] tick 失败：' + String(e?.message || e))) }, 1000)

  // 主人私聊里的授权 / 收回口令（middleware：处理完就不让她的普通对话再回一遍）
  ctx.middleware(async (session, next) => {
    try {
      if (session.type !== 'private' || (session.authority ?? 0) < 5) return next()
      const norm = normalizeText(session.content)
      if (START_RE.test(norm)) {
        const parsed = parseIntervalSeconds(norm)
        const patch = { enabled: true }
        if (parsed && INTERVAL_SECONDS.has(parsed)) patch.interval = String(parsed)
        ctx.updateConfig(patch)
        const iv = intervalMs(patch.interval || ctx.config.interval)
        nextDue = Date.now() + iv
        wasEnabled = true
        if (parsed && !INTERVAL_SECONDS.has(parsed)) {
          await session.send(`好，我这就看。间隔只支持 10秒/30秒/1分钟/5分钟/10分钟/30分钟/1小时/3小时/6小时/9小时，先按每 ${intervalLabel(iv / 1000)} 看一次。`)
        } else {
          await session.send(`好，我这就看。以后每 ${intervalLabel(iv / 1000)} 看一次。`)
        }
        ctx.setTimeout(() => { lookAndSpeak().catch((e) => log.warn('[pc-screen] 授权后读屏失败：' + String(e?.message || e))) }, 400)
        return
      }
      if (STOP_RE.test(norm)) {
        ctx.updateConfig({ enabled: false })
        nextDue = 0
        wasEnabled = false
        await session.send('好，不看了。')
        return
      }
      return next()
    } catch (e) {
      log.warn('[pc-screen] 处理口令失败：' + String(e?.message || e))
      return next()
    }
  })

  // 主人私聊命令：/读屏幕
  ctx.command('读屏幕')
    .description('读一次电脑屏幕（主人私聊）')
    .authority(5)
    .action(async ({ session }) => {
      try {
        if (session.type !== 'private' || (session.authority ?? 0) < 5) {
          await session.send('读屏幕只能在主人私聊里用。')
          return
        }
        const s = ctx.config
        if (s.enabled) nextDue = Date.now() + intervalMs(s.interval)
        const cap = await captureFresh()
        if (!cap.ok) { await session.send('看屏幕失败：' + cap.error); return }
        if (cap.locked) { await session.send('现在看不到屏幕（可能锁屏了）。'); return }
        const desc = await describe(cap.entry, { detail: false })
        await session.send(desc || '屏幕上看不出什么内容。')
      } catch (e) {
        log.warn('[pc-screen] /读屏幕失败：' + String(e?.message || e))
        await session.send('看屏幕失败：' + String(e?.message || e))
      }
    })

  // 工具：只给主人私聊
  ctx.tool((where) => {
    const allowed = () => where.target?.type === 'private' && (where.session?.authority ?? 0) >= 5
    if (!allowed()) return []
    return [{
      name: 'pc_screen_look',
      description: '看主人 Windows 电脑的屏幕（只读）。默认返回一句不超过 50 字的整体描述；想读屏幕上的文字（代码、文档、报错原文）时传 detail: true（会复用刚看过的画面不重复截图）；想回看最近缓存的几屏（主人问“刚才/之前”时）传 recent: 1~3；可带 question 聚焦问题。只在主人私聊里可用。',
      properties: {
        question: { type: 'string', description: '想重点看什么（可选）' },
        detail: { type: 'boolean', description: '是否精读屏幕文字（默认 false）' },
        recent: { type: 'integer', description: '回看最近缓存的几张截图（1~保留数量，默认 3；不重新截屏）' },
      },
      required: [],
      execute: async ({ question, detail, recent }) => {
        try {
          if (!allowed()) return { ok: false, message: '只能在主人私聊里看电脑屏幕。' }
          const s = ctx.config
          if (s.enabled) nextDue = Date.now() + intervalMs(s.interval)
          const wantDetail = !!detail
          const wantRecent = Math.max(0, Math.trunc(Number(recent) || 0))
          if (wantRecent > 0) {
            const list = await cachedEntries(Math.min(wantRecent, keepCount()), wantDetail)
            if (list.length) {
              const text = await describe(list, { detail: wantDetail, question })
              return { ok: true, message: text || '屏幕上看不出什么内容。' }
            }
          }
          let entry = null
          if (wantDetail) entry = await latestFreshEntry()
          if (!entry) {
            const cap = await captureFresh()
            if (!cap.ok) return { ok: false, message: '看屏幕失败：' + cap.error }
            if (cap.locked) return { ok: false, message: '现在看不到屏幕（可能锁屏了）。' }
            entry = cap.entry
          }
          const text = await describe(entry, { detail: wantDetail, question })
          return { ok: true, message: text || '屏幕上看不出什么内容。' }
        } catch (e) {
          log.warn('[pc-screen] pc_screen_look 失败：' + String(e?.message || e))
          return { ok: false, message: '看屏幕失败：' + String(e?.message || e) }
        }
      },
    }]
  }, ['pc_screen_look'])

  ctx.prompt.section('pc-screen-rules', ({ target }) => target?.type === 'private'
    ? [
      '你能只读地看主人 Windows 电脑的屏幕：用 pc_screen_look（只在主人私聊里用）。',
      '看屏幕默认先用一句不超过 50 字概括整体；如果要读代码、文档、报错原文，再调用 pc_screen_look 并传 detail: true——它会复用刚看过的画面，不用重截；这一档可以超过 50 字。',
      '主人问“刚才/之前屏幕上是什么”时，用 pc_screen_look 的 recent 参数（1~3）回看最近缓存的几张截图，不用重截。',
      '你只能看，不能操作电脑，也不要返回坐标。定时读屏由模块自动完成，你不需要自己调用工具。',
    ].join('\n')
    : '')

  log.info('电脑屏幕模块已加载（V2 API 3）（' + (process.platform === 'win32' ? 'Windows' : process.platform) + '）')
}
