# Silent Night

A snowy paper-cut village at night. Every lit house is a real Hyperliquid wallet with an open leveraged perp position. As a wallet nears its liquidation price its windows dim and flicker. When it is liquidated the bulbs on its light string pop one by one, the string snaps, the bell in the tower tolls, and the house goes dark.

![The village on the simulated market, with Santa crossing the moon](docs/screenshots/village.jpg)

All of the data comes from [Quicknode](https://www.quicknode.com/) Hyperliquid products. Nothing on screen is decorative warm light: each window, each bulb and each of the few hundred pinpricks on the far hills is a wallet.

- 32 houses for the largest positions being watched, shaped and coloured by a hash of the address, so a wallet always gets the same house.
- Up to 400 far lights on the hills for the next wallets in line.
- A physical scene: light strings are ropes you can drag, snow piles on roofs and slides off, presents and coal tumble down the roof as a wallet takes profits and losses, the bell is a pendulum, and the wind is the market's order flow.
- More of the market, each piece cut from paper: an aurora behind the moon that follows Bitcoin's last minute, a large snowflake for every large trade, a toy train whose wagons are the five busiest markets, strings of lights that shiver when a price moves, and, every few minutes, Santa, who leaves a silver gift at the house whose wallet closed the most profit since his last visit.
- On mainnet a tag under the title says so, with the exchange's trades per second, and a line gives how often the wallets in the houses were liquidated this year.
- An "i" button at the top right explains everything on screen, and once the sound is turned on a music box plays three carols while the market adds the bells, chimes and pops.

It also runs with no Quicknode account at all, on a simulated market, and with an account the page can switch between mainnet and the simulator.

## How each Quicknode product is used

| Footlight on the stage | Quicknode product | What it drives |
|---|---|---|
| gRPC trades | Hyperliquid gRPC `StreamData` (TRADES) | Every fill on the exchange. Any fill by a house's wallet is a chimney puff (a tower house puffs from its spire), at most one every 1.5 seconds per house and from at most twelve houses at once. Its realised profit or loss is banked, and each time the bank reaches about $150 one present (profit) or lump of coal (loss) drops for the whole sum, sized by the amount. Liquidation fills put a light out; a liquidation of $10,000 or more somewhere else on the exchange makes a paper star fall. A market order of $50,000 or more (`FLAKE_USD`) is one large paper snowflake falling in front of the houses, larger for a larger order. Market orders from $100,000 (`TAPE_USD`) are also a breeze, from $250,000 a gust, and trades over $1M a comet or a storm cloud. Snow falls harder when more trades go through, and the wind leans with the buyers or the sellers. The same stream gives Bitcoin's change over the last minute (the aurora: green when it rose, violet when it fell, taller for a larger move), the five busiest markets of the last minute (the wagons of the toy train, each as long as its share of the volume), the trades of the last second (the small bars in the live tag) and every wallet's closed profit, which Santa adds up between his visits. |
| gRPC TP/SL | Hyperliquid gRPC `StreamTpslUpdates` | Resting stop orders. A wallet with a stop loss between the mark and its liquidation price gets a wreath on its door; the wreath falls when the stop is cancelled or filled. |
| Batch states | JSON-RPC `hl_batchClearinghouseStates` | Positions, margin and liquidation prices for many wallets in one call. This is how the village is built and refreshed, and how "find a light" looks up a wallet. |
| SQL Explorer | Quicknode SQL Explorer for Hyperliquid | The seed list of wallets worth watching, how often each wallet was liquidated this year (shown in the hover card and added up under the title), and the 24 hour liquidation total. Its results are reused for 30 minutes, so this footlight often reads "cached 12 min ago": that is the product in use, not idle. |
| Info API | Hyperliquid Info `allMids` | Mark prices for every market, so each wallet's distance to liquidation moves between position refreshes. A house's string of lights shivers each time the price of its riskiest market moves: it leans a pixel or two, further for a larger move, to the right when the price rose and to the left when it fell, and settles again within a second and a half. |

A footlight glints green only when that product's request or message count really went up. Under its name each one says how fresh it is; the gRPC trades footlight counts in blocks a second, because that stream delivers one message per block.

A browser cannot speak gRPC and must never hold a credential, so a small Node relay (`server/`) talks to Quicknode and re-publishes everything as one local WebSocket (`ws://127.0.0.1:8790`). The page (`web/`) only ever talks to the relay. The wire format is documented in [PROTOCOL.md](PROTOCOL.md).

## Setup

Requires Node 22 or newer.

```bash
npm run setup      # installs server/ and web/
npm run sim        # simulated market, no account needed
```

Open `http://127.0.0.1:5173`. The web app uses exactly that port, and the run stops if the port is taken: the relay lets in this page and no other, so it has to know the page's port before either starts. To use another port, see "Using other ports".

To run on live mainnet data:

1. Create a Hyperliquid mainnet endpoint in the Quicknode dashboard. gRPC streaming needs a plan that includes it.
2. Copy `server/.env.example` to `server/.env` and fill it in. From an HTTP Provider URL such as `https://your-endpoint.hype-mainnet.quiknode.pro/your-token/` the values are:

   ```bash
   HL_GRPC_ENDPOINT=your-endpoint.hype-mainnet.quiknode.pro:10000
   HL_GRPC_TOKEN=your-token
   QN_SQL_API_KEY=your-sql-explorer-api-key   # optional
   ```

3. Start it:

   ```bash
   npm run dev
   ```

`npm run dev` starts the relay and the web app together and stops them together. With credentials the relay offers two rooms, mainnet and the simulator (see "Mainnet and simulator" below). Without `HL_GRPC_ENDPOINT` and `HL_GRPC_TOKEN` it offers the simulator only, and the page shows a "Simulated market" tag. Without `QN_SQL_API_KEY` wallets are discovered from the live trades stream and the liquidation history fields stay empty.

`server/.env` is in `.gitignore`. The relay never sends a credential or an endpoint name to a client.

### Using other ports

The relay listens on 8790 and the web app on 5173. To run a second copy beside the first, give both another port:

```bash
RELAY_PORT=8795 WEB_PORT=5185 npm run sim
```

| Variable | Used by | Default | What it sets |
|---|---|---|---|
| `RELAY_PORT` | the relay, `npm run dev`, `npm run sim` | 8790 (or the `RELAY_PORT` line of `server/.env`) | The relay's port. `npm run dev` and `npm run sim` also point the page at it |
| `WEB_PORT` | `npm run dev`, `npm run sim`, the relay | 5173 | The web app's port. The run stops if it is taken, instead of moving to the next free one. `npm run dev` and `npm run sim` pass it to the relay, which then lets in the page on that port only (see "Who can connect") |
| `VITE_RELAY_URL` | the web app, when it is built or served | `ws://127.0.0.1:8790` | The relay the page connects to. Set it yourself only for a relay on another host; `npm run dev` and `npm run sim` set it from `RELAY_PORT` |
| `SMOKE_PORT` | `npm run smoke`, `smoke:sim`, `smoke:lifecycle` | 8799 | The port of the relay under test. The test stops at once if something is already listening there |
| `SMOKE_SECS` | `npm run smoke`, `smoke:sim` | 25 | How long the test listens |
| `SMOKE_LIVE` | `npm run smoke` | unset | `SMOKE_LIVE=1` allows the smoke test to start the live room. Without it the test stops before it starts anything when `server/.env` or the environment holds credentials |
| `SHOTS_RELAY_PORT`, `SHOTS_WEB_PORT` | `npm run shots` | 8793, 5197 | The relay and web ports the capture run uses |

A page can also be pointed at another relay on the same machine with `?relay=ws://127.0.0.1:8795`. That relay still has to let the page in: it accepts the page on its own web port only (see "Who can connect").

## Who can connect

The relay binds to 127.0.0.1 and lets in two kinds of client:

- **The app's own page.** With `ALLOWED_ORIGINS` unset that is a page served from `http://127.0.0.1` or `http://localhost` on the web port: the one `npm run dev` or `npm run sim` uses (`WEB_PORT`), or 5173 and 4173, Vite's dev and preview ports, when the relay is started by itself. A page on any other port of this machine is refused like a public website, and so are the origin `null` and `file://` pages. Setting `ALLOWED_ORIGINS` to a comma-separated list of origins replaces that list. Entries are tidied to the form a browser sends (lower case, no trailing slash, no default port), and one that could never match, such as a host with no scheme, a path or a wildcard, is ignored and named in a warning when the relay starts. There is no "any origin" setting: `*` is such an entry.
- **A program that sends no `Origin` header**, such as the smoke test or a script of your own (a browser always sends one). It gets the simulator only. To let a program use the live room, set `RELAY_KEY` (16 characters or more) in the relay's environment and have the program connect to `ws://127.0.0.1:8790/?key=` followed by that value. The relay never logs the key.

An `Origin` header is not authentication. A browser writes it and a page cannot change it, which is what keeps other websites out. A program that is not a browser can send any `Origin` it likes. The relay is safe to run because nothing outside this machine can reach it: do not put it behind a reverse proxy or a tunnel as it stands, or anyone who can reach that address can spend your credits. To put it on the internet, deploy it as "Deploying" describes: the relay then asks every connection for a ticket that only your own site can hand out.

A connection that sends no command for 75 seconds is closed (`CLIENT_SILENCE_MS`). The page sends a small ping every 20 seconds while it is awake, so this ends only the connections of pages that no longer run: frozen by the browser, kept in its back and forward cache, or stuck. Only a command the relay knows counts, so a program that sends stray bytes keeps nothing open.

The relay takes 16 connections at a time (`MAX_CLIENTS`) and holds half of them back for the app's page: programs that send no `Origin` header share the other 8, so scripts cannot fill the relay and lock the page out.

### If the page says "Relay unreachable"

The page shows "Relay unreachable" and "retrying" in two different cases, and it cannot tell them apart: a browser reports a refused connection and a missing relay the same way.

- **The relay is not running**, or it listens on another port than the page expects. Start it, or see "Using other ports" above.
- **The relay is running and refused the page**, because the page is not served from an address on its list. The relay's log then has a line that begins `refused a page from`, names the page's origin and says which setting to change. It is written once a minute per origin at most. Open the page on the port the relay expects (the web port of `npm run dev`, or 5173 or 4173 when the relay runs by itself), or add the page's origin to `ALLOWED_ORIGINS` in `server/.env` and start the relay again. `http://localhost:5173` and `http://127.0.0.1:5173` are two different origins, and both are on the default list.

The page refuses to run inside a frame. A page that could be framed by any website would let that website start the village, reload it and drive paid lookups from a visitor's browser, so a framed copy opens no connection at all and shows one line with a link that opens Silent Night in its own tab. The dev server and Vite's preview server (`npm --prefix web run preview`) also send `Content-Security-Policy: frame-ancestors 'none'`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. If you serve the built files from another server, send the same five headers: a `<meta>` policy cannot carry `frame-ancestors`, and without the opener header a page that opened Silent Night in a new tab can still navigate that tab.

The page ships with a Content Security Policy: scripts, styles and fonts from its own origin only, no workers, no inline script and no `eval`, images from its own origin or `data:` URLs (the paper grain), and network connections only to itself and to a relay on this machine (`ws://127.0.0.1` or `ws://localhost`, any port). The production build (`npm run build`) carries exactly that. The dev server (`npm run dev`, `npm run sim`) also allows inline styles, because Vite injects CSS that way for hot reload. To point the page at a relay on another host, set `VITE_RELAY_URL=wss://your-relay.example.com` when you build: that one origin is added to the policy. That changes only what the page may reach. The relay as it stands is for this machine (see above).

Every message from the relay is validated before the page uses it: a number outside any sane range drops its message, names are cleaned of control and direction characters and cut at 40 whole characters, and nothing from the relay or the address bar is ever inserted as markup.

## What it costs to run

With the default settings the relay prints this estimate at startup: about **71,800 API credits per viewing hour** as an upper bound, about 14,050 for a cold start and about 9,370 each time it resumes after going idle.

| Part | Credits per hour | Knob |
|---|---|---|
| House refresh (32 wallets every 60 s, 10 credits per address) | 19,200 | `HOUSES`, `HOUSE_REFRESH_MS` |
| gRPC trades stream (10 credits per 0.1 MB, measured on a quiet hour, scales with market activity) | about 16,300 | none: it is the heart of the scene |
| Far light refresh (420 wallets every 20 min) | 12,600 | `FAR_MAX`, `FAR_REFRESH_MS`, `RESERVE_REFRESH` |
| Refreshing a house right after it trades. A hard cap of 20 addresses a minute, plus 6 a minute kept for urgent ones (a partial liquidation, a new arrival). A quiet five minutes on mainnet used about half of it | up to 15,600 | `FILL_REFRESH_PER_MIN`, `FILL_REFRESH_URGENT_PER_MIN` |
| Info `allMids` every 10 s (20 credits per request) | 7,200 | `MIDS_POLL_MS` |
| gRPC TP/SL diffs | about 500 | `TPSL_MAX_COINS` (0 turns wreaths off) |
| "Find a light" lookups of wallets that are not on screen. A hard cap of 40 an hour for the whole relay, however many pages are open; nothing when nobody searches. A lookup refused because the watch list is full makes no call and uses none of the 40 | up to 400 | `WATCH_PER_HOUR` |
| gRPC best bid and offer | 0 (off) | `BBO_MAX_COINS`, about 10,500 per major coin if switched on |

The slow polls cost little in freshness: distances to liquidation move every second from mark prices against each wallet's cached liquidation price, and a fill by a house refreshes that house straight away.

A note on the batch call. The pricing page lists `hl_batchClearinghouseStates` at 5 credits per address. Billed usage measured on 22 Dec 2026 was 10 per address (one call with exactly 10 addresses was billed exactly 100 credits), so the relay's arithmetic uses 10. If your account is billed differently, set `CREDITS_PER_STATE`.

Starting and stopping:

- **Cold start**, about 14,050 credits: verifying the seed list (`SEED_LIMIT` x 10 = 9,000) and the TP/SL snapshot for the four busiest coins (about 5,050 at 10 credits per 0.0165 MB).
- **Idle**, 0 credits: the relay stops every poll and stream 60 seconds after the last page disconnects (`IDLE_GRACE_MS`).
- **Resume**, about 9,370 credits: when a page connects again within 30 minutes of the village stopping (`POOL_REUSE_MS`), the relay does not verify the seed list again. It fetches the houses and far lights it already had (432 x 10 = 4,320), and the streams restart, which replays the TP/SL snapshot. More than 30 minutes after the stop, the next connection is a cold start.
- A relay that is restarted within those 30 minutes also resumes: the verified wallet list is kept in `server/cache/pool.json` (`POOL_PERSIST`).
- `server/cache/` holds public data only: wallet addresses, display names, totals, and the times of the relay's own starts. It is not in git, but it travels with a copy of the folder. Delete it before you hand the folder on if that should not go along.

The page lets go of the relay when nobody is looking, so a forgotten tab cannot run all night:

- A tab that is opened in the background does not connect until you first look at it.
- A resume costs about as much as eight minutes of streaming, so the page keeps its connection while its tab is hidden for up to 10 minutes and only then disconnects. It reconnects when you come back.
- A page that is left (another address in the same tab, a closed tab) or frozen by the browser disconnects at once, and connects again only when it is shown again. A page that stops running without any warning cannot hold the village either: the relay closes a connection it has heard nothing from for 75 seconds, and the idle stop follows 60 seconds later.
- After 30 minutes without any pointer, key or touch input (`AWAKE_MIN`) the page closes its connection, stops drawing, dims everything that showed live figures and shows "The village is resting". Move the mouse, press a key or tap, and it reconnects; so does coming back to the tab. The click or tap that wakes it does nothing else. One unattended page therefore costs at most about half an hour of streaming, roughly 36,000 credits, plus a start when you return: a resume within 30 minutes of the village stopping, a cold start after that. The clock of the last input is kept for the tab, so loading the page again does not start a new half hour: a page that was already past its time comes back resting and does not connect. For a recording or a kiosk, add `?awake=1` to the page address to switch the pause off, and budget for it. The link alone does nothing, and neither does an ordinary click: the page shows a note that says what the link asks, and the rest goes off only when somebody presses "Stay awake" on that note. The note then says that the rest is off, and its "Turn off" button turns it back on. `AWAKE_MIN=0` on the relay switches the pause off for every page.

Worst cases. Each of these is bounded, and none is in the hourly figure above:

- **TP/SL snapshots.** Every time the TP/SL stream is opened it replays its snapshot (about 5,050 credits). The coins it covers are chosen when the village is built and kept; they change only when fewer than half of the lit houses are covered and at least 30 minutes have passed (`TPSL_RESUB_MIN_MS`), so at most about 10,100 an hour. A stream that keeps dropping is reopened at most 3 times in 15 minutes (`TPSL_SNAPSHOT_MAX`, `TPSL_SNAPSHOT_WINDOW_MS`), coin changes included: about 60,600 an hour at the very worst. Beyond that the stream stays off and wreaths show as unknown until the window passes.
- **A cold start that fails.** If Quicknode does not answer, the seed batch is tried 6 times with pauses growing from 10 seconds to 5 minutes, then the relay stops and the page says so. Nothing more is tried until a page connects again. If failed calls were billed, that would be 6 x 9,000 = 54,000 credits.
- **A thin seed.** If the seed list leaves the hills thin (no SQL Explorer key, or few of the listed wallets still hold a position), the relay tops up from the wallets it sees trading: at most 12 batches of 100 addresses per start, so up to 12,000 credits.
- **Starts of the live room.** Every start of the live room is a cold start or a resume, and visitors can cause one by loading the page or by switching rooms. The relay allows at most 6 an hour and never two within 60 seconds (`LIVE_STARTS_PER_HOUR`, `LIVE_START_GAP_MS`), for all visitors together: 6 x 14,050 = 84,300 credits an hour if every one were a cold start, which they cannot all be (a start within 30 minutes of the village stopping is a resume, 9,370). A visitor beyond the cap is put in the simulator and told why and for how long. The times of the starts are kept in `server/cache/live-starts.json`, and those of the TP/SL snapshots in `tpsl-opens.json`, so restarting the relay does not hand out a fresh allowance of either.
- **Reconnecting streams.** A gRPC stream that drops is reopened after a pause that doubles each time, up to 30 seconds. The pause goes back to 1 second only after a stream has stayed up for a minute. When the trades stream comes back after an error the houses are refreshed at once, because fills may have been missed, but at most once per `HOUSE_REFRESH_MS`: up to 19,200 credits an hour if the stream never stops dropping.

SQL Explorer is billed from its own pool and is in none of the figures above. A cold cache cost 7,453 credits, measured on mainnet. While the live room runs it can be billed again: the backstory query (about 4,000 credits) runs at a start, when a house is replaced and after a successful lookup, but only when a wallet it wants has no fresh entry in the disk cache, and at most once every 10 minutes (`BACKSTORY_MIN_INTERVAL_MS`); the 24 hour liquidation total (about 450) is read every 30 minutes (`LIQ_BASELINE_MS`). That is at most about 24,900 an hour, and the relay prints this ceiling at startup. The seed query (about 380) runs once per cold start and is kept for 30 minutes. Each "find a light" lookup of a wallet that is not on screen costs 10 credits; the same wallet asked again within 5 minutes costs nothing.

Every knob is listed with its default in `server/.env.example`.

## Deploying

As it comes, Silent Night runs on one machine and the relay answers nobody else. To put it on the internet, deploy it in two halves, the same shape as [Pink Sheet](https://github.com/quicknode/Pink-Sheet) and [Styx](https://github.com/quicknode/Styx): the relay in one container on a host that stays on, the web on Vercel, and a shared secret so that only your Vercel site can let a visitor in.

**The cost comes first.** A public page is a page that somebody always has open, so the mainnet room runs around the clock: about 71,800 API credits an hour by the relay's own estimate, roughly 1.7 million a day, with SQL Explorer on top (see "What it costs to run"). The relay has no daily budget of its own. For a public demo that spends nothing, set `SIM=1` in the relay's `.env`: every visitor gets the simulated market. For a public page on mainnet, decide the spend before you open it, and put a rate limit on the endpoint in the Quicknode dashboard as the ceiling.

**How a visitor gets in.** Vercel does not carry a WebSocket through to another server, so the socket goes from the browser straight to the relay, and a ticket stands in for the proxy secret:

1. The page asks its own site for `/api/session`. The Vercel middleware forwards that to the relay with the proxy secret and the visitor's address.
2. The relay answers only requests that carry the secret, limits them per visitor (`SESSION_PER_MIN`, 20 a minute) and returns a ticket that lasts 60 seconds and works once.
3. The page opens `wss://relay.example.com/ws` with the ticket. The relay refuses a WebSocket without a good one, then applies every rule under "Who can connect", and takes at most 3 sockets from one visitor at a time (`CONNS_PER_VISITOR`).

A visitor is counted by IPv4 address, or by the /64 of an IPv6 address, so people behind one address (an office, a phone network) share both limits. A visitor refused by a limit sees "Relay unreachable" and the page tries again with its usual pauses. The relay counts refusals in its log once a minute and names nobody.

The secret is in the Vercel project and on the box, never in the page and never in this repository. A ticket is given to anyone who loads the site, so it is not a password: what it buys is a limit per visitor, and a relay that cannot be reached except through the site. The relay's address is in the built page, so treat it as public.

**The relay.** One container from the `Dockerfile`, the relay only, running as the unprivileged `node` user on a read-only filesystem with every capability dropped. The cache volume is the only writable path; it holds the times of the paid starts, so the hourly cap survives a restart.

```sh
cp server/.env.example server/.env   # the Quicknode endpoint and the settings below
chmod 600 server/.env
docker compose up -d --build         # listens on 127.0.0.1:8791, cache on the silentnight-cache volume
docker exec silentnight wget -qO- http://127.0.0.1:8790/api/health
```

| Setting in `server/.env` | Value | What it does |
|---|---|---|
| `SILENTNIGHT_PROXY_SECRET` | `openssl rand -hex 32` | Turns deployed mode on: `/api` answers only requests that carry it, and every WebSocket needs a ticket. 32 characters or more, or the relay does not start |
| `ALLOWED_ORIGINS` | `https://your-site.vercel.app` | The page that may connect. Required in deployed mode: the relay does not start without it |
| `MAX_CLIENTS` | for example `200` | How many connections the relay takes at once. The default of 16 suits one desk, not a public page. A connection costs about 0.5 MB of memory and a little CPU, never credits: a room costs the same with one page as with 200, and 200 fit the 512 MB the compose file allows |

The compose file sets `RELAY_HOST=0.0.0.0` inside the container and publishes the port on the host's loopback only. The relay refuses to listen on anything but loopback unless `SILENTNIGHT_PROXY_SECRET` is set. A deployed relay accepts no debug commands, in the simulator's room either: leave `DEBUG` unset.

Put a reverse proxy that terminates TLS in front of it. Route only `/api/*` and `/ws`: `/api/*` only when the request carries the proxy secret, so that nothing but the Vercel middleware reaches it, and `/ws` for anyone, since the relay asks for the ticket itself. With Caddy, which fetches the certificate by itself:

```
relay.example.com {
        handle /api/* {
                @proxy header X-Silentnight-Proxy <SILENTNIGHT_PROXY_SECRET>
                handle @proxy {
                        reverse_proxy 127.0.0.1:8791
                }
                handle {
                        respond 403
                }
        }
        handle /ws {
                reverse_proxy 127.0.0.1:8791
        }
        handle {
                respond 404
        }
}
```

The nested `handle` blocks matter: Caddy evaluates a bare `respond 403` before `reverse_proxy` whatever order they are written in. Keep the Caddyfile readable by root and the Caddy user only, validate it, then reload. The relay checks the same secret again itself, so a mistake in the proxy does not open it. Close every other port on the host: 8791 is bound to loopback and must stay unreachable from outside. A ticket travels in the query string of `/ws`, so leave access logging off for that path, or log it without its query.

**The web on Vercel.** `vercel.json` builds `web/` and sends the page's security headers, and `middleware.ts` proxies `/api/session`, and nothing else, to the relay. Set four variables in the Vercel project:

| Variable | Value | Used |
|---|---|---|
| `SILENTNIGHT_API_ORIGIN` | `https://relay.example.com` | By the middleware, at run time. It must begin with `https://`: the middleware sends the secret nowhere else and answers 503 |
| `SILENTNIGHT_PROXY_SECRET` | The same value as on the box, marked sensitive | By the middleware, at run time |
| `VITE_RELAY_URL` | `wss://relay.example.com/ws` | At build time: where the page opens its WebSocket, and the one outside address its Content Security Policy allows |
| `VITE_RELAY_TICKET` | `1` | At build time: the page asks `/api/session` for a ticket before each connection |

Redeploy after changing a build-time variable. The build stops if `VITE_RELAY_TICKET` is set and `VITE_RELAY_URL` is missing or does not begin with `wss://`. A preview deployment has an address of its own: the relay refuses it, and names it in its log, unless that address is in `ALLOWED_ORIGINS` too.

**Checks.** `docker exec silentnight id -u` is not 0. From outside, `https://relay.example.com/api/health` without the header answers 403 and with it 200, a WebSocket to `/ws` without a ticket is refused with 401, and port 8791 is filtered. `docker stop silentnight` ends with exit code 0. The Vercel site loads, the village lights, and the relay's log counts one client. Leave the page, and a minute later the log says the relay stopped its polls and streams.

**Without Docker.** `npm --prefix server ci --omit=dev --ignore-scripts`, then `node server/relay.js` under a process manager with the same `server/.env`. Leave `RELAY_HOST` at its default when the reverse proxy runs on the same host. The proxy's requests then come from this machine, so `/api/health` is guarded by the proxy's rule alone.

## Mainnet and simulator

One relay holds two rooms: mainnet (the Quicknode products above) and the simulator. Each room is a village of its own, and a page is in one of them at a time.

- A relay with credentials offers both, and a new visitor starts on mainnet. A relay without credentials, or one started with `SIM=1` (`npm run sim`), offers the simulator only.
- The page has one switch for it under the title, Mainnet or Simulator. It remembers the visitor's last choice in the browser and asks for that room as it connects, so somebody who chose the simulator does not start the paid room first. A room the relay does not offer is struck through, and pressing it says why. While the page rests, choosing a room wakes it straight into that room.
- `/?room=simulator` opens the page in the simulator whatever was remembered. `?room=mainnet` is ignored: a link can make the page cheaper to open, never dearer. Once the switch has been used on a page, it outranks the link.
- The tag beside the switch always says which room the relay put the page in ("Simulated market", or the live tag), never which one was asked for. While a switch is under way it reads "Joining mainnet" or "Starting the simulator". Between two rooms the stage is empty: the village fades out in 0.4 seconds with no pops and no bell, and houses, far lights, the ticker, the board and the four totals, which all belong to one village, are cleared before the next one's lights come on. The same happens if the relay is restarted while a page is open. If the relay does not answer a switch within 20 seconds the page says so and the switch goes back.
- The simulator room costs nothing. Leaving mainnet starts its usual idle grace (`IDLE_GRACE_MS`, 60 seconds), so switching to the simulator and back inside a minute starts nothing new. Joining mainnet after it has stopped is a resume or a cold start, and those are capped for the relay as a whole (see "Worst cases"). If the cap refuses a switch the page stays where it is and says when to try again. One switch every 2 seconds at most.
- Wallet lookups, retry ladders and snapshot budgets are counted per room. Nothing done in the simulator calls Quicknode.

## Simulated market

The simulator runs a seeded synthetic market through exactly the same relay code and wire protocol. It costs nothing and is repeatable: the same `SIM_SEED` builds the same village. Its pace is set against a short sample of a quiet mainnet morning: chimney puffs, presents and coal, and the wind from large orders come between one and one and a half times as often as they did there, so a recording made on it does not promise a much busier scene than a visitor will find. The rare events (a gust, an order of $1M or more, a falling star) are staged a little more often than a quiet market offers, so that they can be seen at all.

Liquidations are staged, because a light going out is what the scene is about and a quiet market may not show one for an hour: the first house goes dark 26 to 36 seconds after the simulator starts and another every 60 to 120 seconds after that. Each one is led up to, about 12 seconds in danger and 6 seconds at the edge, so it can be seen coming, and the front row is never chosen twice running. `SIM_DIRECTOR=0` switches the staging off; houses then go dark only when the simulated price reaches them.

The page shows a "Simulated market" tag. In the simulator a relay on this machine also accepts debug commands, which is how the scene is tested:

```js
// in the browser console
await __sn.send({ cmd: 'liquidate', id: 3 })            // put house 3 out
await __sn.send({ cmd: 'profitFill', id: 5, usd: 8000 }) // a present
await __sn.send({ cmd: 'lossFill', id: 5, usd: 8000 })   // coal
await __sn.send({ cmd: 'bigSell', usd: 5e6, mega: true }) // gust from the east and a storm cloud
await __sn.send({ cmd: 'setRisk', id: 2, dist: 0.02 })   // push house 2 to the edge
await __sn.send({ cmd: 'arrive', id: 3 })                // a new wallet moves in
__sn.state()                                             // what the scene is doing right now
```

`__sn.state()` reports houses by state, string nodes, flakes, rigid bodies awake and asleep, snow depth, frames per second over the last 5 seconds and recent events. `__sn.room('simulator')` and `__sn.room('mainnet')` ask for a room the way the page's own switch does, and `__sn.santa.pass()` sends Santa on his next pass now (who gets the gift is still decided by the closed profit).

Set `DEBUG=1` to allow the same commands on mainnet. A command only ever acts on the room its page is in. A deployed relay accepts them in neither room unless `DEBUG=1` is set, because there every visitor shares a room and any of them could put the lights out for all. What a command may ask for is held to a range: `usd` up to 100 million, `dist` from 0 to 10, `secs` up to an hour. While `DEBUG=1` is set the tag under the title reads "Test mode: forced events possible" instead of the live tag. Whatever a command forces is marked `synthetic` by the relay: its banner is headed "Test event", its ticker line starts "Test event:", and it is left out of every total ("Gone dark tonight", the 24 hour liquidation figure, trades a second and the buyers' share of them). Nothing that looks like a real liquidation can come from a command.

## Controls

| Do this | And this happens |
|---|---|
| Hover a house or a far light | Its card: distance to liquidation, account value, positions, stop loss, and how often the wallet was liquidated this year. A dark house shows when it was liquidated and what was taken; an asleep one shows that it has no open position |
| Click a house or a far light | Pins the card. Click empty snow or press Esc to let it go |
| Drag a light string | It stretches, slips out of your fingers and swings back |
| Click empty snow or sky | Throws a snowball. It knocks snow off roofs and nudges strings. With a card open, the first click only closes the card |
| Type in "Find a light" | Searches houses and far lights by address or name, and hangs a silver star over the one it finds. Paste a full address that is not on screen and the relay looks the wallet up and, if it has an open position, adds it as a far light |
| Open `/?light=0x...` | Fills the search field on load, so a wallet's light can be shared as a link. A wallet that is already on the page is found at once. One that the relay has to look up is looked up by itself in the simulator only: on mainnet a lookup costs credits, so the page waits for you to press Enter |
| Click a row in "Closest to dark" | Opens that wallet's card |
| Tab | Moves through the Mainnet and Simulator switch (the arrow keys change room), the "Closest to dark" rows, the five footlights (each shows what its feed does), search, sound and the "i" button. Enter or Space activates, Esc closes |
| The bell | Sound is off until you turn it on. The bell button is the whole control: "Hear the carol" when it is off, "Sound on" when it is on (on a narrow window the bell alone, crossed out while off). A music box then plays three carols in turn without stopping, and the market plays over it: the tower bell for a liquidation, a pop for each bulb, wind chimes for a gust, a knock for a present or coal (the next phrase of the carol is brighter after a present and softer after coal), and sleigh bells while Santa is in the sky. Nothing plays while the page rests or the tab is hidden |
| The Mainnet and Simulator switch | Changes room where the relay offers both (see "Mainnet and simulator") |
| The "i" button, top right | Opens a panel that explains what each thing on screen means, with a small picture of each, what to try, whether it is real, and how it is made. Esc or the Close button shuts it. Using the panel does not wake a resting page |

Only the market can put out a light or break a string. You can drag and throw, but you cannot cause a dark house.

Other URL flags:

- `?relay=ws://127.0.0.1:8791` points the page at another relay on this machine. Only `ws://127.0.0.1` and `ws://localhost` are accepted; anything else is ignored with a warning in the console. Use `VITE_RELAY_URL` at build time for a relay on another host.
- `?motion=less` behaves as if "reduce motion" were set in the operating system.
- `?awake=1` asks for the inactivity pause to be switched off. The page shows a note, and the pause goes off only when somebody presses "Stay awake" on it (see "What it costs to run").
- `?room=simulator` opens the page in the simulator (see "Mainnet and simulator").
- `?santa=8` is for testing and recording: Santa's first pass comes 8 seconds after the lights instead of 50 to 75, and then every 30 seconds. It changes when he comes, never who gets the gift.

### On a phone

The layout follows the window, not the device: a window at least 1.2 times as tall as it is wide gets the upright layout, and any other window under 560 pixels high gets the layout for a phone on its side. So a narrow or a low desktop window shows the same thing. Turning a phone lays the page out again without a reload, and a pinned house stays pinned.

- **Upright.** The title, the two tags and the moon stand over the village. "Closest to dark" is one bar above the bottom rows; tap it for the list. The ticker is a single line that replaces itself, and it starts with a chip that says which room this is: Live, Simulated or Test. The five footlights carry their names, and the whole strip is one button that opens the "i" panel at "Where the data comes from". The bottom row holds the mark and the word Quicknode, the Mainnet and Simulator switch, search and the bell.
- **On its side.** The sky is squeezed so the village fills the screen. The two tags hang from the top edge with "Closest to dark" as one row under them, the ticker and its chip stand above the bottom row, and that row holds the mark, the footlights, the switch, search and the bell. In a window on its side that is narrower than about 640 pixels (no current phone is) the word beside the mark gives way first, then the footlights narrow, and under about 560 pixels they leave the row, so the switch, search and the bell are never cut off.
- **A name tag** points at one lit house at a time and moves on every few seconds; it goes to a house when something happens there. Tap it for that wallet's card.
- **Touch.** A tap within 22 pixels of a house or a far light picks it. A drag starts after 10 pixels, a long press is not a tap, and with search, the list or a card's sheet open, the first tap on the scene only closes it. The switch, search, the bell and the "i" button each take a tap 44 pixels high.
- **The card** opens as a sheet at the bottom, collapsed to the wallet, its distance and its two figures; the grip opens the rest, and the scene moves up so the house you tapped stays in view. On its side the card docks at the left (at the right when its house is on the left) and has a Close button.
- **Search**, once open, stands at the top of what the keyboard leaves visible.
- The controls keep clear of a notch and of the home indicator.
- Lighter than the desktop: no toy train, at most six large snowflakes at a time, two aurora ribbons, and a pixel budget (see "Accessibility notes").

A tablet held upright gets the upright composition between two mats, and a very wide window gets the stage between two mats instead of a stretched one.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Relay and web app together, the web app on exactly port 5173 (or `WEB_PORT`). Mainnet and the simulator if `server/.env` has credentials, otherwise the simulator only |
| `npm run sim` | The same, the simulator only |
| `npm run build` | Production build of the web app into `web/dist` (static files, no credentials) |
| `npm run shots` | Starts a simulated relay and the web app on spare ports, drives headless Chrome, and writes captures of the calm scene, a forced liquidation at 0.5, 1.5 and 3 seconds and the laptop and phone layouts into `web/shots/` |
| `npm run check` | Unit checks of the relay's credit limits and village logic with a stub in place of Quicknode: retry and give-up, stream backoff, snapshot budget, refresh caps, the watch list, the cleaning of names and addresses, forced events, the simulator's schedule, the two rooms (joining, switching, the idle grace, the cap on starts, separate counters and lookups), and the spend and secrets rules: yes and no in the environment, who may connect, the log line for a refused page, the sockets held back for pages, the silent connection, the caps across a restart, credentials kept out of log lines, and the live smoke test that has to be asked for. About 25 seconds, no network |
| `SMOKE_LIVE=1 npm run smoke` | Relay smoke test against live data. It spends credits: a cold start and a minute or so of streaming. That is why it has to be asked for: without `SMOKE_LIVE=1`, `npm run smoke` stops before it starts anything when it finds credentials (with none it runs the simulator). Its start counts against `LIVE_STARTS_PER_HOUR` like any other, and it fails with the reason if that cap refuses it |
| `npm run smoke:sim`, `npm run smoke:lifecycle` | Relay smoke tests on the simulated market. The lifecycle one also covers who may connect and who may enter the live room, the lookup limits, idle stop and resume, restart, a start that fails, the simulator's schedule, the rooms (switching there and back with no extra start, the cap on starts and that it survives a restart, debug commands staying in their room), the sockets held back for pages, and the connection that sends nothing or only junk |

## Layout

```
server/   the relay: relay.js (socket, budget), guard.js (who may connect, yes and no in the environment,
          keeping secrets out of log lines), gate.js (a deployed relay: the proxy secret, tickets, limits
          per visitor, the two HTTP routes), rooms.js (the two rooms, who is in which, the cap on starts),
          live.js (Quicknode), sim.js (simulated market), village.js (who gets a house), stream.js (reconnects
          and their limits), cache.js, check.js, smoke.js
web/      the page: Canvas 2D scene (src/stage.js, draw.js, scene.js, houses.js, paper.js, physics.js), its
          extras, one file each (src/santa.js with santa-sprites.js, aurora.js, flakes.js, train.js), a DOM HUD
          (src/hud.js, hud.css, the room switch in roomswitch.js, the moving numbers in numbers.js, the "i" panel
          in info.js), sound (src/sound.js), and the connection (src/net.js, with src/protocol.js validating
          every message)
scripts/  shots.mjs
design/   the design spec and the style frame the page was built from
docs/screenshots/
PROTOCOL.md  the relay's WebSocket messages
Dockerfile, docker-compose.yml   the relay as one hardened container (see "Deploying")
vercel.json, middleware.ts       the web on Vercel and its proxy to the relay
```

## Accessibility notes

- Large-area light changes never happen faster than three times a second. A wallet close to liquidation flickers on a slow clock, and when several far lights are liquidated at once only one ring a second is drawn.
- With "reduce motion" set, or with `?motion=less`, the flicker, camera drift, shiver, hanging-tag sway and the HUD's own transitions are off and risk is shown by steady brightness and colour. The lights are simply on when the page opens, the star over a found light hangs still, and a falling star leaves its thread without the fall. A chimney puff is a still plume that fades, a present or a lump of coal appears where it would have landed, a shockwave is one still ring, and the bell button does not swing. The strings do not shiver, no large snowflakes fall, the train stands parked at the right end of the bank, the aurora stands still and changes by a slow cross-fade every ten seconds, Santa is a still picture beside the moon for a few seconds while his gift fades in on the doorstep, the digits on the tags change without rolling, and a change of room is a cut instead of a fade.
- A liquidation is announced to a screen reader at most once every five seconds, and at most three banners are on screen at a time.
- The picture is drawn at up to 1.5 times the CSS pixel size, and on a phone (the upright layout, or the on-its-side layout under a touch pointer) at up to 2.5 times as long as that stays under 2.4 million pixels; the HUD is real text and stays sharp.
- None of the additions is a light: the aurora, the snowflakes, the train and Santa are paper that moves, and nothing about them flashes. If frames get slow the page drops the aurora's ripples, the train's steam, the snowflakes' spin and Santa's glitter, in that order, and brings them back when it has room.
- The four totals are exposed as plain text to a screen reader (the rolling digits are decoration). Santa's visit is announced with the same sentence the ticker shows. The "Closest to dark" rows and the footlights can be reached and used from the keyboard, a footlight's tooltip opens on focus, and a card that is opened on purpose is announced.
- Every control is at least 24 by 24 CSS pixels, and none is cut off or off screen at any window from 320 to 3440 pixels wide, upright or on its side.
- The live tag changes every two seconds and is not announced; the resting notice says that a key wakes the page as well as the mouse or a tap.
- The scene itself is a picture with a text description. From the keyboard a wallet's card opens from a "Closest to dark" row or by searching for its address or name; picking any other house straight from the scene needs a pointer.

## Credits

- Data: [Quicknode](https://www.quicknode.com/) Hyperliquid gRPC, JSON-RPC, Info API and SQL Explorer.
- Fonts, self-hosted, all under the SIL Open Font License 1.1: Fraunces (Undercase Type), Jost (Owen Earl, indestructible type) and DM Mono (Colophon Foundry). The license texts sit beside the font files in `web/public/fonts/`.
- HUD motion (number pop-in, toast, text reveal, tooltip, badge) is adapted from the free recipes at [transitions.dev](https://transitions.dev) by Jakub Antalik and retuned for paper. Each use is marked in `web/src/hud.css`.
- Libraries: [anime.js](https://animejs.com) 5.1.0 (MIT) for sequenced choreography, [Matter.js](https://brm.io/matter-js/) 0.20.0 (MIT) for presents, coal and falling wreaths, [ws](https://github.com/websockets/ws) (MIT), [@grpc/grpc-js](https://github.com/grpc/grpc-node) and [@grpc/proto-loader](https://github.com/grpc/grpc-node) (Apache 2.0), [dotenv](https://github.com/motdotla/dotenv) (BSD 2-Clause). Build and capture tooling: [Vite](https://vite.dev) (MIT) and [puppeteer-core](https://pptr.dev) (Apache 2.0).
- The carols, all public domain: "Silent Night" (Stille Nacht), melody by Franz Xaver Gruber, 1818; "Deck the Halls", a traditional Welsh melody; "Jingle Bells", James Lord Pierpont, 1857. They are played by a music box synthesised in the browser; there are no sound files.
- Everything in the scene is drawn in code. The only image files are the page's icons in `web/public/`.

This is an unofficial demo. It is not financial advice, and the wallets shown are public on-chain addresses.

## License

[MIT](LICENSE), copyright Quiknode Inc. The fonts keep their own license (SIL Open Font License 1.1), and the HUD motion adapted from transitions.dev stays under the transitions.dev license.
