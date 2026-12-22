// Silent Night: small JSON files under server/cache/ (gitignored).
//
// Only public data is ever written here: wallet addresses, display names,
// totals, and the times of the relay's own paid starts. No credential goes
// near this module.

import fs from 'node:fs'
import path from 'node:path'

export function makeCache(dir, log = () => {}) {
  const file = (name) => path.join(dir, name)
  return {
    read(name) {
      try {
        return JSON.parse(fs.readFileSync(file(name), 'utf8'))
      } catch {
        return null
      }
    },
    exists: (name) => fs.existsSync(file(name)),
    // written to a temporary file first, so a relay killed mid-write leaves the old file whole
    write(name, obj) {
      try {
        fs.mkdirSync(dir, { recursive: true })
        const tmp = file(`${name}.${process.pid}.tmp`)
        fs.writeFileSync(tmp, JSON.stringify(obj))
        fs.renameSync(tmp, file(name))
      } catch (e) {
        log(`could not write cache ${name}: ${e.message}`)
      }
    },
  }
}

// A short list of times (ms) kept in one cache file, for the caps that must
// outlive the relay process: the starts of the live room (rooms.js) and the
// TP/SL snapshots (stream.js). Times only, nothing else. A file that is
// damaged or was edited into something else means an empty list, and one line
// in the log.
/**
 * The kept times that still count at time t, oldest first: those inside the window. A time more than
 * slackMs (60 s) ahead of the clock is dropped: after a clock was set back, such an entry would refuse
 * for as long as the clock had been wrong, and only deleting the file would help. One that is ahead by
 * less (two clocks that disagree a little) counts as now.
 */
export const timesInWindow = (times, t, windowMs, slackMs = 60_000) =>
  times
    .filter((x) => x - t <= slackMs)
    .map((x) => Math.min(x, t))
    .filter((x) => t - x < windowMs)
    .sort((a, b) => a - b)

export function keptTimes(cache, name, log = () => {}) {
  return {
    load() {
      const f = cache.read(name)
      const ok = f && f.v === 1 && Array.isArray(f.t) && f.t.length <= 1_000 && f.t.every((x) => Number.isFinite(x) && x > 0)
      if (!ok) {
        if (cache.exists(name)) log(`cache file ${name} is damaged: starting with an empty list`)
        return []
      }
      return [...f.t].sort((a, b) => a - b)
    },
    save: (times) => cache.write(name, { v: 1, t: times }),
  }
}
