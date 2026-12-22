// npm run shots
//
// Starts the simulated relay and Vite on spare ports, drives the page in headless Chrome
// and writes captures into web/shots/ (gitignored):
//
//   calm-1920x1080.png        the calm scene
//   liq-0.5s.png, liq-1.5s.png, liq-3s.png   a forced liquidation of a front-row house: the burst, the
//                             ring and the banner together, the ring wide with the house dark, the aftermath
//   laptop-1440x900.png       the laptop layout
//   phone-390x844.png         the phone layout
//   state.json                window.__sn.state() at each capture
//
// Needs Chrome. Set CHROME_PATH if it is not in the usual place.

import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import net from 'node:net'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(join(root, 'web', 'package.json'))
const puppeteer = require('puppeteer-core')

const RELAY_PORT = Number(process.env.SHOTS_RELAY_PORT || 8793)
const WEB_PORT = Number(process.env.SHOTS_WEB_PORT || 5197)
const OUT = join(root, 'web', 'shots')
const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => p && existsSync(p))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log('[shots]', ...a)

function waitPort(port, ms = 20000) {
  const t0 = Date.now()
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const s = net.connect(port, '127.0.0.1')
      s.once('connect', () => { s.destroy(); resolve() })
      s.once('error', () => { s.destroy(); if (Date.now() - t0 > ms) reject(new Error(`nothing listening on ${port}`)); else setTimeout(tryOnce, 150) })
    }
    tryOnce()
  })
}

async function main() {
  if (!CHROME) throw new Error('Chrome not found. Set CHROME_PATH.')
  mkdirSync(OUT, { recursive: true })
  const procs = []
  const stop = () => procs.forEach((p) => { try { p.kill('SIGINT') } catch {} })
  process.on('exit', stop)
  process.on('SIGINT', () => { stop(); process.exit(1) })

  // --bypass-lock: this runs on its own ports, so it may run next to `npm run dev`
  const errs = []
  const start = (name, args, opt) => {
    const p = spawn('node', args, { ...opt, stdio: ['ignore', 'ignore', 'pipe'] })
    p.stderr.on('data', (d) => errs.push(`[${name}] ${String(d).trim()}`))
    procs.push(p)
  }
  start('relay', ['relay.js'], { cwd: join(root, 'server'), env: { ...process.env, SIM: '1', RELAY_PORT: String(RELAY_PORT), WEB_PORT: String(WEB_PORT) } })
  start('vite', [join(root, 'web', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(WEB_PORT), '--strictPort', '--bypass-lock'], { cwd: join(root, 'web') })
  try { await Promise.all([waitPort(RELAY_PORT), waitPort(WEB_PORT)]) } catch (e) { throw new Error(e.message + (errs.length ? '\n' + errs.join('\n').slice(0, 1200) : '')) }
  log(`sim relay on ${RELAY_PORT}, vite on ${WEB_PORT}`)

  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--hide-scrollbars', '--mute-audio', '--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
  const url = `http://127.0.0.1:${WEB_PORT}/?relay=ws://127.0.0.1:${RELAY_PORT}`
  const states = {}
  const open = async (width, height, opt = {}) => {
    const page = await browser.newPage()
    await page.setViewport({ width, height, deviceScaleFactor: opt.dsf || 1, isMobile: !!opt.mobile, hasTouch: !!opt.mobile })
    page.on('pageerror', (e) => log('page error:', e.message))
    page.on('console', (m) => { if (m.type() === 'error') log('console error:', m.text()) })
    await page.goto(url, { waitUntil: 'load' })
    await page.waitForFunction(() => window.__sn && window.__sn.state().net.ready, { timeout: 30000 })
    return page
  }
  const snap = async (page, name) => {
    await page.screenshot({ path: join(OUT, name + '.png') })
    states[name] = await page.evaluate(() => window.__sn.state())
    log(`${name}.png  t=${states[name].t}s  fps avg ${states[name].fps.avg} min ${states[name].fps.min}`)
  }

  // 1. the calm scene at 1920 x 1080
  let page = await open(1920, 1080)
  await sleep(7000)
  await snap(page, 'calm-1920x1080')

  // 2. a forced liquidation of a front-row house, caught at about 0.5 s, 1.5 s and 3 s
  const id = await page.evaluate(() => {
    const hs = window.__sn.stage.houses.filter((h) => h.id < 8 && h.state === 'lit')
    hs.sort((a, b) => Math.abs(a.wallet.x - 900) - Math.abs(b.wallet.x - 900))
    return hs[0].id
  })
  await page.evaluate((i) => { window.__liqAt = null; window.__sn.send({ cmd: 'liquidate', id: i }) }, id)
  await page.waitForFunction((i) => window.__sn.stage.houses[i].phase === 'liquidating' || window.__sn.stage.houses[i].state === 'dark', { timeout: 8000, polling: 16 }, id)
  // timed on the page's own clock, from the first bulb: the banner, the ring and the bell come 0.35 s in
  for (const [name, at] of [['liq-0.5s', 0.5], ['liq-1.5s', 1.5], ['liq-3s', 3]]) {
    await page.waitForFunction((i, s) => { const st = window.__sn.stage; return st.t - st.houses[i].liqT0 >= s - 0.03 }, { timeout: 8000, polling: 'raf' }, id, at)
    await snap(page, name)
  }
  states.liquidated = { id, events: (await page.evaluate(() => window.__sn.state().events)).filter((e) => ['liquidate', 'moment', 'dark', 'slide'].includes(e.type)) }
  await page.close()

  // 3. the laptop layout
  page = await open(1440, 900)
  await sleep(6000)
  await snap(page, 'laptop-1440x900')
  await page.close()

  // 4. the phone layout
  page = await open(390, 844, { dsf: 2, mobile: true })
  await sleep(6000)
  await snap(page, 'phone-390x844')
  await page.close()

  writeFileSync(join(OUT, 'state.json'), JSON.stringify(states, null, 2))
  await browser.close()
  stop()
  log(`done: ${OUT}`)
}

main().then(() => process.exit(0)).catch((e) => { console.error('[shots] failed:', e.message); process.exit(1) })
