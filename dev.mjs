// One command to run everything: `npm run dev`.
//
// A browser cannot speak gRPC and must never hold a credential, so there are
// two processes: the relay (Node, server/) and the web app (Vite, web/). This
// starts both and stops both.
//
//   npm run dev    both rooms if server/.env has credentials (the page opens on the live one and can
//                  switch to the simulator), otherwise the simulated market only
//   npm run sim    always the simulated market only (no credentials, no credits)
//
// Other ports: RELAY_PORT (default 8790; also read from server/.env) and WEB_PORT (default 5173). The
// web server uses exactly that port or fails: the relay accepts this page and no other, so the port
// has to be known before either starts. The page is told where the relay is (VITE_RELAY_URL) and the
// relay which page may connect (WEB_PORT), so the two always find each other:
//   RELAY_PORT=8795 WEB_PORT=5185 npm run sim

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(fileURLToPath(import.meta.url))
const sim = process.argv.includes('--sim')
const port = (v) => (/^\d{1,5}$/.test(String(v ?? '').trim()) && Number(v) >= 1 && Number(v) <= 65535 ? Number(v) : null)
// The relay reads its port from the environment first, then from server/.env. Only that one line of the
// file is looked at here, and nothing from the file is printed.
function relayPortFromEnvFile() {
  try {
    const m = readFileSync(join(root, 'server', '.env'), 'utf8').match(/^\s*RELAY_PORT\s*=\s*["']?(\d{1,5})["']?\s*(?:#.*)?$/m)
    return m ? port(m[1]) : null
  } catch {
    return null
  }
}
for (const k of ['RELAY_PORT', 'WEB_PORT']) {
  if (process.env[k] !== undefined && process.env[k] !== '' && port(process.env[k]) === null) {
    console.error(`[dev] ${k} must be a port number from 1 to 65535`)
    process.exit(1)
  }
}
const relayPort = port(process.env.RELAY_PORT) ?? relayPortFromEnvFile() ?? 8790
const webPort = port(process.env.WEB_PORT) ?? 5173
// WEB_PORT: with ALLOWED_ORIGINS unset the relay lets in http://127.0.0.1 and http://localhost on this port only
const env = { ...process.env, RELAY_PORT: String(relayPort), WEB_PORT: String(webPort), ...(sim ? { SIM: '1' } : {}) }
// A relay URL given by hand wins; otherwise the page is pointed at the relay this command starts.
const webEnv = { ...process.env, VITE_RELAY_URL: process.env.VITE_RELAY_URL || `ws://127.0.0.1:${relayPort}` }
const webArgs = ['run', 'dev', '--', '--port', String(webPort), '--strictPort']
console.log(`[dev] relay on ws://127.0.0.1:${relayPort}, web on http://127.0.0.1:${webPort} (if that port is taken, choose another: WEB_PORT=5174 npm run dev)`)
const procs = [
  ['relay', spawn('node', ['relay.js'], { cwd: join(root, 'server'), stdio: 'inherit', env })],
  ['web', spawn('npm', webArgs, { cwd: join(root, 'web'), stdio: 'inherit', env: webEnv })],
]

let closing = false
const shutdown = (code) => {
  if (closing) return
  closing = true
  for (const [, p] of procs) { try { p.kill('SIGINT') } catch {} }
  setTimeout(() => process.exit(code ?? 0), 300)
}
process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
for (const [name, p] of procs) p.on('exit', (code) => { if (!closing) { console.log(`[dev] ${name} exited (${code})`); shutdown(code ?? 1) } })
