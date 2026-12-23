# Silent Night wire protocol (version 1)

The relay (`server/relay.js`) turns Quicknode's Hyperliquid products into one local
WebSocket. The browser never talks to Quicknode and never sees a credential.

- URL: `ws://127.0.0.1:8790` (`RELAY_PORT`). The socket is bound to 127.0.0.1. The path
  is `/` or `/ws`; on this machine any path is accepted. A relay that other machines can
  reach is a deployed relay and asks for more: see "A deployed relay" below.
- Frames: UTF-8 JSON text, one object per frame. `t` is the message type.
- One relay holds two rooms: `live` (Quicknode) and `sim` (a simulated market). Each room
  is a village of its own, with its own session id, counters, limits and idle stop. A
  connection is in exactly one room at a time. Both rooms send exactly the same messages:
  `hello.mode` is the only way to tell them apart. See "Rooms" below.
- Every example below was captured from a running relay: `risk`, `fill`, `tape`, `stop`,
  `stats`, `sources` and the untracked `liq` from mainnet, the rest (the `hello`
  messages, the `mode` answers and everything marked `synthetic` included) from the
  simulator or from a relay whose live room was rehearsed on the simulator
  (`LIVE_REHEARSAL=1`): the same code path, and nothing spent.
- Origins: the relay lets in a page whose `Origin` is on its list, and nothing else that
  sends one. With `ALLOWED_ORIGINS` unset the list is the app's own page: `http://127.0.0.1`
  and `http://localhost` on the web port (`WEB_PORT`, which `npm run dev` passes; 5173 and
  4173 when the relay is started by itself). Everything else gets HTTP 401: a page on any
  other port of this machine, the literal origin `null` (a sandboxed frame, a `file://`
  page), `https://` loopback pages, and a handshake that carries two origins. If you set
  `ALLOWED_ORIGINS`, it replaces the list: write out every origin you need. Entries are
  compared the way a browser writes an `Origin` header (lower case, no trailing slash, no
  default port) and are tidied to that form; an entry that could never match (no scheme, a
  path, a wildcard, `*` included) is ignored with a warning at start.
- A handshake with no `Origin` header is not a browser. It is accepted into the sim room
  only (`hello.refused.reason` is `"no_origin"` if it asked for, or would have started in,
  the live room). If `RELAY_KEY` is set in the relay's environment (16 characters or
  more), a client with no `Origin` that connects with `?key=` and that value may use the
  live room as well. The key is never logged and never sent.
- An `Origin` is not authentication: a program can send any value. The relay is meant to
  be reachable from this machine only, unless it is deployed ("A deployed relay" below),
  and then a WebSocket needs a ticket as well.
- A connection that sends no command for 75 s (`CLIENT_SILENCE_MS`) is closed with code
  4408. A client that wants to stay sends `{"cmd":"ping"}` at least that often; the page
  does so every 20 s while it is awake, and not at all while it rests or its tab has been
  hidden for more than 10 minutes. Only a command the relay knows counts: `ping`, `mode`,
  `watch`, and a debug command in a room where they are on. Anything else (bytes that are
  not JSON, an unknown command, a debug command where they are off) is answered where it
  has an answer, and does not keep the connection.
- A connection whose far end has stopped reading is cut once 1 MiB is waiting to be sent
  to it (`CLIENT_BUFFER_MAX`), checked every 5 s. A page that reads never gets near it.
- `SIGTERM` or `SIGINT` to the relay: every connection is closed with code 1001 ("relay
  stopping") and the process exits with code 0.
- At most 16 connections at a time (`MAX_CLIENTS`); a handshake beyond that gets HTTP 401.
  Half of them are held back for pages with an allowed `Origin`: clients with no `Origin`
  header, with the key or without, share the other half (8).
- A page refused for its `Origin` cannot tell that from a relay that is not running: a
  browser reports both as a failed connection. The relay says which it was in its log, one
  line per origin and at most once a minute, naming the origin and the setting to change.
- The page refuses to run inside a frame on another page: framed, it opens no socket at
  all (see "Who can connect" in the README).
- Neither end trusts the other: the relay coerces every field before it sends it, and the
  page validates every message again (`web/src/protocol.js`) and drops what does not fit.
  That includes a number outside the range a real relay could send (a price of 1e296, a
  negative count, a time in the year 9000): the whole message is dropped.
- Text that comes from other people (a display name, a coin, a status line) is cleaned at
  both ends: control and invisible characters (the blank look-alikes U+2800, U+3164 and
  their kind included), line separators and direction marks and overrides are removed,
  and a name is cut at 40 whole characters, so an emoji is never split.
- A `village` or `risk` message is checked one house, far light or row at a time: one that
  does not fit is dropped by itself and the rest stands.

## Conventions

| Thing | Convention |
|---|---|
| Time | Milliseconds since the Unix epoch (`now`, `time`, `since`, `lastLiq`). |
| Money | US dollars. `notional`, `accountValue`, `uPnl` are rounded to whole dollars. |
| `dist` | Distance to liquidation of the wallet's riskiest position: `abs(markPx - liqPx) / markPx`. `0.05` means the mark is 5% away. `0` means at or through the liquidation price. Can exceed 1 for lightly leveraged shorts; the relay caps it at 999, and a position whose liquidation price is more than 1,000 times the mark counts as having none. `null` means unknown. |
| Position side | `"long"` or `"short"` (in `risk`, `positions`, far lights). |
| Trade side | `"B"` (buy) or `"A"` (sell), as Hyperliquid sends it (in `fill`, `liq`, `tape`). |
| `addr` | Full wallet address, lower case. Public on-chain data. |
| `coin` | Hyperliquid perp symbol (`BTC`, `kPEPE`). Perps on builder-deployed markets carry a prefix (`xyz:GOLD`) and appear in `liq` and `tape` only: houses and far lights hold native perps. |
| House `id` | Slot number, `0` to `houses - 1`. A slot keeps its id for the whole session, whichever wallet lives in it. Slot 0 held the largest position when the village was built. |
| Far `idx` | Slot number in the far-light array. Stable for the session. New slots can be appended up to `config.farMax`. |
| `synthetic` | Present and `true` only on what a debug command forced in the live room: on `fill`, `liq` and `tape` events, on a `house` message that moves a wallet in because of a debug command, on the House object of a house that a debug command liquidated, put to sleep or pushed to the edge, for as long as it shows that, and on a far light that a debug command put out. Never present on real data, and never in the sim room, where everything is simulated. The relay leaves such events out of its own figures (`liq24hUsd`, `liq24hCount`, `tradeRate`, `buyRatio`). A front end must label such an event as a test and leave it out of anything it counts. |

## Order of messages

1. `hello` is always first, on every connection and again each time the connection moves
   to the other room. A client should ignore anything that reaches it before a `hello`.
2. If the village is not built yet: one or more `status` messages, then `village`, `stats`.
   If it is already built (a second tab): `village`, `stats`, `sources` straight away.
   If Quicknode cannot be reached, `status` messages with phase `retrying` follow, and in
   the end either `village` or one `status` with phase `unreachable` (see `status`).
3. After `village`: `risk` about once a second, `stats` every 2 s, `sources` every second,
   and `house`, `fill`, `liq`, `tape`, `stop`, `far` as things happen.

A client that reconnects must throw away its state and rebuild from the next `village`.
It may keep showing the old village until the new one arrives only if the new `hello`
carries the same `session` and the same `mode` as the one that village arrived under. If
either differs (the relay was restarted, or this is the other room) everything on screen
belonged to another village: clear it at once, the totals and the ticker included.

When the last client leaves a room, the relay stops every poll and stream of that room
after `IDLE_GRACE_MS` (60 s). The next client to join it starts it again. The two rooms
do this independently, and the sim room costs nothing either way. If the wallets were verified less than
`POOL_REUSE_MS` (30 minutes) ago this is a resume: the relay fetches the houses and far
lights it already had in one batch call, rebuilds the village from them and restarts the
streams, without verifying the whole seed list again. The client sees the same sequence
either way (`hello` with phase `seeding`, `status`, `village`), only sooner. Slot ids and
far `idx` values are assigned afresh, so nothing may be carried over from before.

In the live room the verified wallets are also kept on disk (`server/cache/pool.json`,
`POOL_PERSIST`), so a relay that is restarted inside `POOL_REUSE_MS` resumes the same way
instead of cold starting.

## Rooms

| Relay started with | Rooms | A new connection starts in |
|---|---|---|
| Quicknode credentials in `server/.env` | `live` and `sim` | `live` |
| No credentials | `sim` only (`hello.liveOff` is `"no_credentials"`) | `sim` |
| `SIM=1` | `sim` only (`hello.liveOff` is `"sim_only"`) | `sim` |

- A room's village starts when its first client joins and stops `IDLE_GRACE_MS` after its
  last client leaves. Leaving the live room for the simulator therefore starts the live
  room's grace: coming back inside it finds the village still running and costs nothing
  extra.
- Joining a live room that has stopped is a resume or a cold start, and is paid for. The
  relay allows at most `LIVE_STARTS_PER_HOUR` (6) of them in any hour and never two inside
  `LIVE_START_GAP_MS` (60 s), across all connections. A join beyond that is refused with
  `start_cap`: the connection stays where it is, or, if it is new, is placed in the sim
  room with `hello.refused` saying why. `cap` says which of the two rules refused,
  `"hour"` or `"gap"`, and `retryMs` is the wait that really applies (when both refuse,
  the hour's). The times of the starts are kept in the cache directory, so the cap holds
  across a restart of the relay. Retries of a start that failed are not counted again:
  they have their own ladder (see `status`).
- A client may name the room it wants as it connects: `ws://127.0.0.1:8790/?mode=sim`
  (or `?mode=live`). An unknown value is ignored. A visitor who chose the simulator last
  time should connect this way, so that the paid room is not started only to be left.
- Everything that is metered belongs to the live room: the lookup limits of `watch`, the
  retry ladders and the TP/SL snapshot budget. A `watch` in the sim room never calls out.
- Debug commands act on the room the connection is in and can never reach the other one.
  A relay on this machine always accepts them in the sim room, and in the live room only
  with `DEBUG=1`. A deployed relay accepts them in neither room without `DEBUG=1`: there
  every visitor shares a room.
- No message stops the relay. A value of the wrong kind is refused or ignored, and a message
  that makes the relay's own code throw closes that connection with code 1011 while the
  relay runs on. It logs what was thrown, at most one line a minute, never what was sent.
- `session` is the room's id for the life of the relay process. It does not change when
  the room's village stops and starts again; it does change when the relay is restarted.

## A deployed relay

Everything above describes a relay on your own machine. With `SILENTNIGHT_PROXY_SECRET` set
the relay is deployed: it may listen on another address (`RELAY_HOST`), it sits behind a
reverse proxy that anyone can reach, and it answers two HTTP routes besides the WebSocket.
With the secret unset none of this exists, except `GET /api/health`.

```
page  --GET /api/session-->  the site's own proxy  --adds the secret-->  relay
page  <-----{ ticket }-----
page  --wss://relay.example.com/ws?ticket=...-------------------------->  relay
```

The site's proxy is the only caller that knows the secret. It passes `/api/session` on with two
headers of its own, after dropping whatever the visitor sent under those names:

| Header | Value |
|---|---|
| `x-silentnight-proxy` | the secret, exactly as `SILENTNIGHT_PROXY_SECRET` holds it (compared whole, in constant time) |
| `x-silentnight-client-ip` | the visitor's IP address |

The relay believes `x-silentnight-client-ip` only on a request whose `x-silentnight-proxy`
is right, and only when it is an IP address; otherwise the visitor is the socket's own
address. It never reads `X-Forwarded-For` or any other header for this. A visitor is
counted by an IPv4 address, or by the /64 of an IPv6 address.

### The settings that stop it

The relay exits with code 2, and a line that names the setting, when

- `RELAY_HOST` is not an IP address (a name such as `localhost` is refused);
- `RELAY_HOST` is not a loopback address and `SILENTNIGHT_PROXY_SECRET` is not set;
- `SILENTNIGHT_PROXY_SECRET` is shorter than 32 characters;
- `SILENTNIGHT_PROXY_SECRET` is set and `ALLOWED_ORIGINS` is not, or has no entry that
  could match a page. The default list is this machine's own page, which a deployed page
  can never be.

No value is printed. Exit code 1 is a port that is taken or an error nothing caught; 0 is
a stop that was asked for.

### HTTP

`GET` only. Every answer is JSON with `cache-control: no-store`,
`x-content-type-options: nosniff` and `connection: close`. No request body is read. A
request that does not arrive whole in 10 s is dropped.

| Request | Answer |
|---|---|
| `GET /api/health` | 200 while the relay serves, 503 once it has been told to stop. Deployed: answered to a request from the relay's own machine (a container's health check) or to one with the proxy header, and then at most 60 times a minute per visitor (429); 403 otherwise. Not deployed: answered to whoever can reach the port |
| `GET /api/session` | Deployed only. 200 `{ticket, ttlMs}` to a request with the proxy header; 403 without it or with a wrong one; 429 with `retry-after` (seconds) when the visitor has had `SESSION_PER_MIN` (20) of them in the minute that began with its first |
| another method on those two | 405, `allow: GET` |
| anything else | 404. On a relay that is not deployed, `/api/session` too |

`/api/health`, from a relay with one page connected:

```json
{"ok":true,"uptimeS":0,"deployed":true,"clients":1,"maxClients":16,"rooms":{"sim":{"clients":1,"phase":"ready","retrying":false,"failedStarts":0}}}
```

`rooms` has one entry per room the relay has (`live`, `sim`). `phase` is the village's
(`idle` when nobody is in the room). `retrying` and `failedStarts` are what the relay
knows about its upstream: the last start of that room failed and another try is waiting.
They do not make the answer a 503: restarting the relay does not repair Quicknode, and
each restart of a live room counts against `LIVE_STARTS_PER_HOUR`. There is no address,
no session id and no credential in it.

`/api/session`:

```json
{"ticket":"eyJlIjoxNzk3OTc0MDU3MTc0LCJuIjoiWnVTWlI1V29WM1lyZzVYZTRHQ3hiQSIsImEiOiIxOTguNTEuMTAwLjcifQ.DHZcNBAgtWToAra-uGi8APf70MHBM0loiWdBcUfx1KM","ttlMs":60000}
```

The refusals, as sent:

```json
{"error":"forbidden"}
{"error":"too_many_requests","retryMs":59990}
{"error":"not_found"}
{"error":"method_not_allowed"}
```

### The ticket

`base64url(payload) + "." + base64url(HMAC-SHA256(first part))`. The payload of the ticket
above:

```json
{"e":1797974057174,"n":"ZuSZR5WoV3Yrg5Xe4GCxbA","a":"198.51.100.7"}
```

`e` is when it expires (ms), 60 s after it was made. `n` is a random number that makes it
good once. `a` is who it was made for, as the relay counts visitors. The key is 32 random
bytes made when the relay starts, so a restart ends every ticket. A client treats a ticket
as an opaque string and uses it at once.

### The WebSocket

`wss://relay.example.com/ws?ticket=...`, with `&mode=` as before (`/` works too). The
handshake is refused, in this order:

| Status | When |
|---|---|
| 404 | the path is neither `/ws` nor `/` |
| 401 | no ticket; a ticket that is not one, was signed by another relay, has expired, or was used before. A ticket is used up by the first handshake that presents it, whether or not that handshake goes on to get a socket |
| 401 | the `Origin` is not on `ALLOWED_ORIGINS`, exactly as on a relay that is not deployed. A client with no `Origin` gets the sim room only, unless it also presents `RELAY_KEY` |
| 401 | every socket is taken (`MAX_CLIENTS`) |
| 429 | the visitor the ticket was made for already has `CONNS_PER_VISITOR` (3) sockets open |

The socket's own address is not compared with the ticket's: a visitor may reach the site
over IPv6 and the relay over IPv4. After the handshake nothing differs from a relay on
your own machine. A refused handshake is answered with `cache-control: no-store` and
`x-content-type-options: nosniff`, and its body says nothing about why.

A page cannot tell these refusals apart, or from a relay that is down. It asks for a new
ticket before every attempt and takes the same backoff after each failure, whether the
ticket or the socket was refused (1.3, 2, 3.3, 5.2, then 8 s); after a 429 that names a
longer `retry-after` it waits that long, up to a minute.

### What a deployed relay logs

One line when it starts says that it is deployed and what one visitor may have. After
that, refusals are counted and printed once a minute (and once more as the relay stops),
by kind, and nobody is named. This one is from a relay that was stopped a second after
it started:

```
[relay] deployed (SILENTNIGHT_PROXY_SECRET is set): a WebSocket needs a ticket from GET /api/session, which answers only the site's proxy. One visitor gets at most 20 tickets a minute and 3 connections at a time. Refusals are counted and printed once a minute; nobody is named
[relay] SIGTERM: stopping. 1 connection to close
[relay] refused in the last 1 s: requests for a path that does not exist: 2; session requests without the proxy header: 1; requests with a method other than GET: 1; session requests over the limit for one visitor: 1; upgrades without a ticket: 1; upgrades with a ticket that was used before: 1
```

The one refusal that is written out is a handshake that came with a good ticket from a
page whose `Origin` is not on the list, because that is the mistake an operator makes: the
line names the `Origin` (cut and cleaned), at most once a minute per origin and for at
most 8 origins a minute. No line holds the secret, a ticket, a URL with its query string,
or a visitor's address.

## Server to client

### hello

First message on every connection, and again after every change of room. `config` holds
the knobs a front end may need. `config.credits` (live room only) is the relay's estimate
of Quicknode API credits: `perHour` while a client is connected, `oneOff` for a cold
start, `resume` for a client returning after the idle stop, `creditsPerState`, the price
it assumes for one address in a batch states call, and `worstCase`, six bounded costs
that are not in the total: a TP/SL stream that keeps dropping, a TP/SL coin change, a
cold start that keeps failing, the top-up after a thin seed (`thinSeedTopUp`, per start),
the house refresh after a trades stream reconnects (`gapRefreshPerHour`) and the most
that starts of the live room can cost in an hour (`startsPerHour`). See the README.
`config.simSeed` is present in the sim room only.

A new connection to a relay with both rooms (here the live room is a rehearsal, so it
carries `config.rehearsal` where a real live room carries `config.credits`):

```json
{"t":"hello","mode":"live","modes":["live","sim"],"session":"97492c67-d2a2-4570-a9c7-7b9a710e372c","now":1797965674280,"phase":"seeding","config":{"version":1,"houses":32,"farMax":400,"riskMs":1000,"darkMs":180000,"asleepMs":120000,"farDarkMs":120000,"tapeUsd":100000,"flakeUsd":50000,"megaUsd":1000000,"houseRefreshMs":60000,"farRefreshMs":1200000,"statsMs":2000,"minNotional":10000,"fillMaxPerSec":3,"bboMaxCoins":0,"tpslMaxCoins":4,"debug":true,"backstoryYear":2026,"awakeMin":30,"rehearsal":true}}
```

The same connection after `{"cmd":"mode","mode":"sim"}`:

```json
{"t":"hello","mode":"sim","modes":["live","sim"],"session":"52c5dd3b-eb9a-4ccf-b34e-87fb39b395dd","now":1797965676506,"phase":"seeding","config":{"version":1,"houses":32,"farMax":400,"riskMs":1000,"darkMs":180000,"asleepMs":120000,"farDarkMs":120000,"tapeUsd":100000,"flakeUsd":50000,"megaUsd":1000000,"houseRefreshMs":60000,"farRefreshMs":1200000,"statsMs":2000,"minNotional":10000,"fillMaxPerSec":3,"bboMaxCoins":0,"tpslMaxCoins":4,"debug":true,"backstoryYear":2026,"awakeMin":30,"simSeed":1225}}
```

A relay with no credentials:

```json
{"t":"hello","mode":"sim","modes":["sim"],"liveOff":"no_credentials","session":"351f3a45-85be-4104-9432-3506c582ae5d","now":1797965685672,"phase":"seeding","config":{"version":1,"houses":32,"farMax":400,"riskMs":1000,"darkMs":180000,"asleepMs":120000,"farDarkMs":120000,"tapeUsd":100000,"flakeUsd":50000,"megaUsd":1000000,"houseRefreshMs":60000,"farRefreshMs":1200000,"statsMs":2000,"minNotional":10000,"fillMaxPerSec":3,"bboMaxCoins":0,"tpslMaxCoins":4,"debug":true,"backstoryYear":2026,"awakeMin":30,"simSeed":1225}}
```

A new connection that asked for the live room while the cap on its starts held (captured
with `LIVE_START_GAP_MS=90000`, hence the 90 s in the sentence):

```json
{"t":"hello","mode":"sim","modes":["live","sim"],"refused":{"mode":"live","reason":"start_cap","cap":"gap","error":"the live village was started less than 90 s ago","retryMs":83709},"session":"52c5dd3b-eb9a-4ccf-b34e-87fb39b395dd","now":1797965680571,"phase":"ready","config":{"version":1,"houses":32,"farMax":400,"riskMs":1000,"darkMs":180000,"asleepMs":120000,"farDarkMs":120000,"tapeUsd":100000,"flakeUsd":50000,"megaUsd":1000000,"houseRefreshMs":60000,"farRefreshMs":1200000,"statsMs":2000,"minNotional":10000,"fillMaxPerSec":3,"bboMaxCoins":0,"tpslMaxCoins":4,"debug":true,"backstoryYear":2026,"awakeMin":30,"simSeed":1225}}
```

The same, refused by the hourly cap (captured with `LIVE_STARTS_PER_HOUR=1`):

```json
{"t":"hello","mode":"sim","modes":["live","sim"],"refused":{"mode":"live","reason":"start_cap","cap":"hour","error":"at most 1 start of the live village an hour","retryMs":3595903},"session":"83c04dc0-b34e-4277-950e-4d1b6eb95c1c","now":1797965685169,"phase":"ready","config":{"version":1,"houses":32,"farMax":400,"riskMs":1000,"darkMs":180000,"asleepMs":120000,"farDarkMs":120000,"tapeUsd":100000,"flakeUsd":50000,"megaUsd":1000000,"houseRefreshMs":60000,"farRefreshMs":1200000,"statsMs":2000,"minNotional":10000,"fillMaxPerSec":3,"bboMaxCoins":0,"tpslMaxCoins":4,"debug":true,"backstoryYear":2026,"awakeMin":30,"simSeed":1225}}
```

A client that sent no `Origin` header and no key, on a relay with both rooms:

```json
{"t":"hello","mode":"sim","modes":["live","sim"],"refused":{"mode":"live","reason":"no_origin","error":"a client that sends no Origin header may use the simulator only","retryMs":0},"session":"52c5dd3b-eb9a-4ccf-b34e-87fb39b395dd","now":1797965674342,"phase":"seeding","config":{"version":1,"houses":32,"farMax":400,"riskMs":1000,"darkMs":180000,"asleepMs":120000,"farDarkMs":120000,"tapeUsd":100000,"flakeUsd":50000,"megaUsd":1000000,"houseRefreshMs":60000,"farRefreshMs":1200000,"statsMs":2000,"minNotional":10000,"fillMaxPerSec":3,"bboMaxCoins":0,"tpslMaxCoins":4,"debug":true,"backstoryYear":2026,"awakeMin":30,"simSeed":1225}}
```

- `mode`: `"live"` or `"sim"`: the room this connection is in. This, and nothing the
  client asked for, decides whether the page may call what it shows live.
- `modes`: the rooms this relay has, `["live","sim"]` or `["sim"]`.
- `liveOff`: present when there is no live room, and why: `"no_credentials"` or
  `"sim_only"`.
- `refused`: present when the relay did not give a new connection the room it asked for
  (or, with nothing asked, the live room it would have started in): `mode` (that room),
  `reason` (`"start_cap"` or `"no_origin"`), `error` (a sentence fit to show) and
  `retryMs`. With `start_cap` there is also `cap`: `"hour"` (`LIVE_STARTS_PER_HOUR`) or
  `"gap"` (`LIVE_START_GAP_MS`), the rule whose wait `retryMs` gives.
- `session`: the id of this room for the life of the relay process (a UUID). A front end
  that receives a `hello` with no `session`, or with a `mode` it does not know, must not
  present anything from that relay as live.
- `phase`: `"seeding"`, `"discovering"` or `"ready"`.
- `config.debug`: `true` when debug commands are accepted in this room (in sim on a relay
  that is not deployed, and in either room with `DEBUG=1`). A front end in the live room must then say that what is on screen
  may have been forced.
- `config.rehearsal`: `true` when the live room is running on the simulator
  (`LIVE_REHEARSAL=1`, a test setting). A front end must say so and must not call it
  live data.
- `config.backstoryYear`: the calendar year that `liqsYear`, `liqUsdYear` and `lastLiq`
  count in. The current UTC year, or the previous one before 1 February (`BACKSTORY_YEAR`).
- `config.awakeMin`: minutes without pointer, key or touch input after which the page
  should close its connection (`AWAKE_MIN`, 30). `0` means never. A number: the page
  ignores anything else and uses 30.
- `config.tapeUsd`: the page's threshold for the breeze (`TAPE_USD`, 100,000). The relay
  sends `tape` from `config.flakeUsd` up, so a front end compares `tape.notional` with
  `config.tapeUsd` itself before it makes a breeze. The page's gust and its ticker line
  start at $250,000 of market orders, a figure of the page's own (or at `tapeUsd`, if
  that is set higher).
- `config.flakeUsd`: the size from which a market order is sent as `tape` (`FLAKE_USD`,
  50,000). Captured from a relay: `"tapeUsd":100000,"flakeUsd":50000,"megaUsd":1000000`.
- `config.credits.perHour.fillRefreshCap` and `lookupsCap` are hard caps, not forecasts.

### status

Progress while the village is being built. Not sent once it is ready: `village` is the
ready signal.

```json
{"t":"status","phase":"seeding","detail":"finding the most active perp wallets of the last 24 hours"}
```

`phase` is one of:

| `phase` | Meaning |
|---|---|
| `"seeding"` | SQL Explorer seed, then one batch call. |
| `"discovering"` | SQL Explorer was unavailable: wallets are being collected from the live trades stream, which takes 20 s or more. |
| `"retrying"` | The start failed (Quicknode did not answer). The relay is waiting to try again and `detail` says in how many seconds. The pauses grow from 10 s to 5 minutes, and nothing is streamed or polled during them. |
| `"unreachable"` | The relay gave up: six attempts of the seed batch, or six failed starts. It makes no further calls until a client connects again (reloading the page does it). |

`detail` is a sentence fit to show on a loading screen.

```json
{"t":"status","phase":"unreachable","detail":"Quicknode did not answer. Reload the page to try again."}
```

### village

The full picture. Sent once when the village is built and to every client that joins later.

```json
{"t":"village","now":1797918036826,"seed":"sim","houses":[{"id":0,"addr":"0xb058441fe3278f852a772794aa2027703069d881","name":null,"accountValue":6976355,"notional":137071893,"uPnl":-7756091,"risk":{"dist":0.0399,"coin":"SOL","side":"short","liqPx":59.689341,"markPx":57.4,"lev":20,"notional":98691763},"positions":[{"coin":"SOL","side":"short","szi":-1719368.7,"notional":98691763,"entryPx":54.133372,"liqPx":59.689341,"lev":20,"uPnl":-5616538},{"coin":"BTC","side":"long","szi":855.74426,"notional":38380130,"entryPx":47350.225,"liqPx":40394.789,"lev":10,"uPnl":-2139553}],"nPositions":2,"hasStop":null,"stopPx":null,"liqsYear":0,"liqUsdYear":0,"lastLiq":null,"liquidated":null,"state":"lit","since":1797918036825}],"far":[{"idx":0,"addr":"0x44a5a92dfe2f672a22406445c288d7e78b769329","notional":4679793,"dist":0.035,"coin":"SUI","side":"short","state":"lit"},{"idx":1,"addr":"0xbccee8771cce531b82958f8d096dc5c1252ef7b8","notional":4633857,"dist":0.289,"coin":"ETH","side":"short","state":"lit"}]}
```

(The example is cut to one house and two far lights. A real one has `config.houses`
houses and up to `config.farMax` far lights, about 78 KB before compression.)

- `seed`: where the wallets came from. `"sql"` (SQL Explorer), `"cache"` (a SQL Explorer
  result less than 30 minutes old), `"trades"` (discovered from the live stream) or `"sim"`.

**House object**

| Field | Meaning |
|---|---|
| `id` | Slot number. |
| `addr` | Wallet address, or `null` when `state` is `"empty"`. |
| `name` | Hyperliquid display name, or `null`. Arrives later with the backstory. |
| `accountValue` | Account value in dollars at the last refresh. `0` when `state` is `"dark"` or `"asleep"`. |
| `notional` | Sum of open position notionals at live marks. For a dark or asleep house: the last value before it went out. |
| `uPnl` | Unrealised PnL at live marks. `0` when dark or asleep. |
| `risk` | The riskiest position: `dist`, `coin`, `side`, `liqPx`, `markPx`, `lev`, and `notional` (the value of that one position). `null` if no position has a liquidation price. For a dark or asleep house: as it last was. |
| `positions` | The three largest positions: `coin`, `side`, `szi` (signed size), `notional`, `entryPx`, `liqPx` (may be `null`), `lev`, `uPnl`. Empty when dark or asleep. |
| `nPositions` | How many positions the wallet has in total. `0` when dark or asleep. |
| `hasStop` | `true`: the wallet has a stop order on the riskiest position that triggers before its liquidation price (between the mark and `liqPx`). `false`: none. `null`: not known (see `stop`). |
| `stopPx` | Trigger price of that stop (the one nearest to the mark), or `null`. |
| `liqsYear` | Times this wallet was liquidated in `config.backstoryYear` (distinct blocks). `null` until the backstory arrives, or if it could not be fetched. |
| `liqUsdYear` | Dollars liquidated in that year. `null` as above. |
| `lastLiq` | Time of the wallet's last liquidation in that year, or `null`. |
| `liquidated` | Set while the house is dark: `time`, `coin`, `side` (`"long"` or `"short"`, the position that was taken) and `notional` of the liquidation that put it out. `null` otherwise. |
| `state` | `"lit"`: has open positions. `"dark"`: liquidated. `"asleep"`: closed everything. `"empty"`: nobody available to move in (rare). |
| `since` | When the house entered this state. |
| `synthetic` | Present and `true` only in live mode with `DEBUG=1`, on a house whose state a debug command forced. See Conventions. |

**Far light object**: `idx`, `addr`, `notional`, `dist` (3 decimals), `coin` and `side` of
the riskiest position, `state` (`"lit"`, `"dark"` or `"off"`). `"off"` is an empty slot.
`watched: true` is present when a visitor asked for this wallet with `watch`. Watched
lights may sit in slots past `config.farMax`.

### risk

Sent about once a second (`config.riskMs`), and only for what changed. An empty tick is
not sent.

```json
{"t":"risk","now":1797905562225,"houses":[[2,1.5492,428285,1487.45],[3,0.4338,-253165,1487.45],[7,0.6597,1644076,64.577]],"far":[[7,0.227],[23,3.189],[55,6.002],[78,0.36]],"active":[289,68,290,13,249]}
```

- `houses`: `[id, dist, uPnl, markPx]` for every lit house whose `dist` (4 decimals) or
  PnL moved. `markPx` is the mark of the riskiest position's coin.
- `far`: `[idx, dist]` for every far light whose `dist` (3 decimals) moved.
- `active`: `idx` of far lights that traded during the last second. Use it for a twinkle.
- `carry`: present only when there is one. `[id, closedPnl]`, or `[id, closedPnl, 1]` when
  part of the amount came from a forced fill (live room with `DEBUG=1`; see Conventions),
  for every house whose closed profit the relay saw but did not forward as a `fill` and
  that no `fill` has taken along since (see `fill.carry`). It is sent on the first risk
  tick after the fill was held back, once, and always belongs to the wallet the house holds
  at that moment: when a new wallet moves in, an undelivered carry is thrown away. Add it
  to that wallet's closed profit.

```json
{"t":"risk","now":1797953001735,"houses":[[0,0.0639,-7156223,56.779344],[1,0.2431,1402970,64.56005]],"far":[[0,0.159],[1,0.123]],"active":[293,195,132],"carry":[[18,-2695144.2]]}
```

(Captured from a simulator relay, with `houses`, `far` and `active` cut to a few entries.
The row is the closed loss of a liquidation that had just put house 18 out.)

### house

The complete House object again, whenever something changed that `risk` does not carry.

```json
{"t":"house","reason":"arrival","prev":"0x2967526adc0318f0e18fdcf7c526cb1f1437ce96","house":{"id":4,"addr":"0x44a5a92dfe2f672a22406445c288d7e78b769329","name":null,"accountValue":218190,"notional":4680375,"uPnl":97619,"risk":{"dist":0.0351,"coin":"SUI","side":"short","liqPx":0.57346623,"markPx":0.554,"lev":10,"notional":3369451},"positions":[{"coin":"SUI","side":"short","szi":-6082041.9,"notional":3369451,"entryPx":0.57756014,"liqPx":0.57346623,"lev":10,"uPnl":143294},{"coin":"XRP","side":"long","szi":1747122.8,"notional":1310924,"entryPx":0.77647589,"liqPx":0.67051007,"lev":5,"uPnl":-45675}],"nPositions":2,"hasStop":null,"stopPx":null,"liqsYear":9,"liqUsdYear":2585700,"lastLiq":1773100800000,"liquidated":null,"state":"lit","since":1797918037870}}
```

| `reason` | When | `house.state` |
|---|---|---|
| `"refresh"` | A poll found a change: positions, leverage, liquidation price, account value. Also sent, between polls, the moment a move in the marks makes another position the riskiest one: `risk.coin`, `side`, `lev`, `liqPx` and `notional` then describe the new position. | `lit` |
| `"liquidated"` | The wallet was liquidated. The lights go out. | `dark` |
| `"closed"` | The wallet closed every position. | `asleep` |
| `"arrival"` | A new wallet moved into the slot. `prev` is the address that left (or `null`). Sent `config.darkMs` after `liquidated`, or `config.asleepMs` after `closed`. | `lit` |
| `"backstory"` | `name`, `liqsYear`, `liqUsdYear`, `lastLiq` arrived from SQL Explorer. | unchanged |

In the live room an arrival that a debug command caused says so on the message itself
(the wallet that moves in is real, the move is not):

```json
{"t":"house","reason":"arrival","prev":"0x9cbcf6465cec43d448a934ec69b21b4f05d2876e","synthetic":true,"house":{"id":4,"addr":"0x478bcc8f92042d4f58a8bb26f9017ac41902810c","name":null,"accountValue":198386,"notional":5319758,"uPnl":27122,"risk":{"dist":0.026,"coin":"HYPE","side":"long","liqPx":62.704741,"markPx":64.377569,"lev":10,"notional":3831102},"positions":[{"coin":"HYPE","side":"long","szi":59509.888,"notional":3831102,"entryPx":64.610917,"liqPx":62.704741,"lev":10,"uPnl":-13887},{"coin":"BTC","side":"long","szi":33.178992,"notional":1488656,"entryPx":43631.436,"liqPx":42740.024,"lev":10,"uPnl":41009}],"nPositions":2,"hasStop":false,"stopPx":null,"liqsYear":27,"liqUsdYear":1827900,"lastLiq":1790294400000,"liquidated":null,"state":"lit","since":1797942754148}}
```

A liquidated house, as sent (no live numbers, the liquidation in `liquidated`):

```json
{"t":"house","reason":"liquidated","house":{"id":4,"addr":"0x2967526adc0318f0e18fdcf7c526cb1f1437ce96","name":null,"accountValue":0,"notional":31766742,"uPnl":0,"risk":{"dist":0.6515,"coin":"ETH","side":"short","liqPx":2444.7796,"markPx":1480.3474,"lev":3,"notional":31766742},"positions":[],"nPositions":0,"hasStop":null,"stopPx":null,"liqsYear":0,"liqUsdYear":0,"lastLiq":null,"liquidated":{"time":1797918037850,"coin":"ETH","side":"short","notional":31737828},"state":"dark","since":1797918037850}}
```

### fill

A trade by a house wallet. Fills of one wallet, coin and direction inside one block are
merged into one message (`n` is how many). At most `config.fillMaxPerSec` per house per
second. There is no size floor: a market maker's house sends many small fills, so pick a
`notional` threshold for anything louder than a flicker.

```json
{"t":"fill","id":2,"addr":"0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00","coin":"TIA","side":"B","dir":"Close Short","px":0.22899,"sz":437.5,"notional":100,"closedPnl":8.91,"time":1797905560886,"n":1}
```

- `dir`: Hyperliquid's own label, for example `"Open Long"`, `"Close Short"`, `"Long > Short"`.
- `closedPnl`: realised PnL in dollars. `0` when the fill opens or adds. Positive is a
  profit, negative a loss.
- `liq: true` is added when the fill is a partial liquidation of the wallet (the house
  stays lit). A liquidation that puts the house out sends no `fill`: it arrives as `liq`
  and `house` `liquidated`, and its closed loss arrives as `risk.carry`.
- `carry`: present only when it is not zero. The closedPnl of this house's fills that the
  relay saw but did not forward (over `config.fillMaxPerSec` in a second, or after the
  house went out), added up since the last `fill` or `risk.carry` for this house. A
  front end that adds `closedPnl + carry` of every `fill`, plus every `risk.carry` row,
  has the exact closed profit of every fill of the wallet the relay saw.
- `carrySynthetic: true` is added when part of `carry` came from a forced fill (live room
  with `DEBUG=1`).

```json
{"t":"fill","id":0,"addr":"0xb058441fe3278f852a772794aa2027703069d881","coin":"SOL","side":"B","dir":"Close Short","px":54.34294,"sz":172800.17974736003,"notional":9390470,"closedPnl":7.77,"time":1797953360007,"n":1,"carry":103}
```

### liq

A liquidation anywhere on Hyperliquid. Fills of one liquidated wallet and coin inside
one block are merged into one message.

```json
{"t":"liq","addr":"0x2967526adc0318f0e18fdcf7c526cb1f1437ce96","coin":"ETH","side":"B","dir":"Close Short","notional":31737828,"px":1478.9154,"time":1797905243601,"method":"market","tracked":true,"id":4,"fatal":true}
```

- `addr`: the liquidated wallet. `side` and `dir` are from its point of view (`"A"` and
  `"Close Long"` for a liquidated long).
- `method`: `"market"` or `"backstop"`.
- `tracked`: `true` if the wallet is a house (`id` is set) or a far light (`farIdx` is set).
  An untracked liquidation carries neither:

```json
{"t":"liq","addr":"0x8eac5ae271432f4444edfea4d5343c32d1f7fb00","coin":"xyz:KORU","side":"A","dir":"Close Long","notional":111,"px":6.471610526315789,"time":1797905821689,"method":"market","tracked":false}
```

- `fatal` (tracked only): `true` when the liquidation took at least 20% of the wallet's
  notional within a minute. For a house a fatal `liq` is followed at once by
  `house` with reason `liquidated`. A non-fatal one is a partial liquidation: the house
  stays lit and a `house` `refresh` usually follows within about two seconds. If that refresh
  finds nothing left, `house` `liquidated` follows then. For a far light a fatal `liq`
  is followed by `far` with state `dark`.

### tape

A large taker order: every fill of one order inside one block, added up. Sent when the
total is at least `config.flakeUsd` ($50,000). The breeze starts at `config.tapeUsd`
($100,000): the front end compares `notional` with it. The gust and the ticker line
start at $250,000, a figure of the page's own (or at `tapeUsd`, if that is set higher).
On mainnet,
prints of $50,000 or more came 6 to 20 times a minute in a normal hour and up to 47 in a
busy one; $100,000 or more 2 to 5 times.

```json
{"t":"tape","coin":"BTC","side":"B","notional":2020577,"px":45127.33634587686,"time":1797905815986,"mega":true,"addr":"0x2408ce75d217e3a70d6ca370c78c1b34d706f5a0","farIdx":178}
```

- `mega`: `true` at `config.megaUsd` or more.
- `addr`: the taker. `id` or `farIdx` is added if the taker is a house or a far light.
- `liq: true` is added when the print is a liquidation. The same event also arrives as
  `liq`, so do not report such a print as a market buy or sell.

### stop

A house's protection changed.

```json
{"t":"stop","id":19,"hasStop":true,"stopPx":46444}
```

`hasStop` is `null` when the relay cannot know: the riskiest position's coin is not one
of the coins the TP/SL stream covers (the top `config.tpslMaxCoins` risk coins across
the village when it was built, `0` switches the stream off), the wallet moved in after
the stream's snapshot, or the stream is off because it had to be reopened more than
`TPSL_SNAPSHOT_MAX` times in `TPSL_SNAPSHOT_WINDOW_MS` (every house then gets a `stop`
with `null` until it is back). Draw `null` as "unknown", not as "no stop".

### far

One far light changed state or owner. The payload is a Far light object.

```json
{"t":"far","idx":12,"addr":"0xd810679daf13beb615bf2ed65ab89eb932742427","notional":3750717,"dist":0,"coin":"ZEC","side":"short","state":"dark"}
```

- `"dark"`: liquidated, or closed out. After `config.farDarkMs` the slot is given to a new
  wallet (`"lit"` with a new `addr`) or switched `"off"`.
- An `idx` equal to the current array length appends a new far light.
- A far light that is promoted to a house is replaced in its slot the same way.

### stats

Village and market totals, every `config.statsMs`.

```json
{"t":"stats","now":1797953150789,"lit":30,"dark":2,"asleep":0,"farLit":395,"farDark":5,"notional":1042627578,"liq24hUsd":55908101,"liq24hCount":14129,"liq24hSource":"sql+live","liq24hSince":1797866750789,"tradeRate":31.5,"trades1s":39,"buyRatio":0.198,"btc":{"r60":-0.1059,"r2":0.0007},"top":[["BTC",0.4632],["SOL",0.1792],["ETH",0.1078],["TAO",0.087],["HYPE",0.0525]],"pool":{"houses":32,"far":400,"reserve":59,"candidates":12,"withTriggers":164}}
```

(Captured from a simulator relay.)

- `notional`: open notional of all lit houses and far lights.
- `liq24hUsd`, `liq24hCount`: liquidations on all of Hyperliquid (dollars, and number of
  liquidated fills). What window they cover depends on `liq24hSource`:
  `"sql+live"` is a rolling 24 hours: a SQL Explorer baseline in ten-minute buckets, which
  the relay ages between its half-hourly refreshes, plus what the stream has shown since.
  `"live"` is only what the stream has shown since the relay started: label it "since
  start", not "24h". A front end that meets any other word should name no window at all.
- `liq24hSince`: the start of the window those two numbers cover. If SQL Explorer refuses
  the bucketed query the relay falls back to one plain 24 hour total, which it cannot age:
  the window then runs up to half an hour over 24 hours, until the next refresh, and
  `liq24hSince` says so.
- `tradeRate`: fills per second on all of Hyperliquid, 10 s average. `null` in the
  relay's first two seconds, before there is anything to average: show no rate then.
- `trades1s`: fills on all of Hyperliquid in the last whole second alone (a whole number).
  `null` in the relay's first two seconds, like `tradeRate`.
- `buyRatio`: taker buy share of dollar volume over the last 60 s, `0` to `1`. `null` until
  there is data. Above 0.5 means buyers are lifting.
- `btc`: `{ r60, r2 }`, the change of the BTC perp's last trade price in percent over the
  last 60 s and the last 2 s (`0.1` is 0.1%), measured to the end of the last whole second.
  Taken from the trades the relay already receives; a price only counts if a BTC trade
  happened at most 5 s before the moment it stands for. Either value is `null` when there
  is no such trade, never a guess: in the first 60 s of a start `r60` is `null`.
- `top`: up to five `[coin, share]` pairs, the markets with the most taker dollar volume
  on all of Hyperliquid over the last 60 s, largest first. `share` is the market's part of
  all that volume, `0` to `1`, rounded down to 4 decimals, so the shares add up to at most
  1. `null` when nothing traded in the window. HIP-3 markets (`"xyz:NVDA"`) are included.
- Forced fills (debug commands in the live room) are left out of `tradeRate`, `trades1s`,
  `buyRatio`, `btc` and `top`.
- `pool`: wallets tracked. `reserve` are verified wallets waiting for a slot, `candidates`
  are not verified yet, `withTriggers` is how many tracked wallets have TP/SL orders.

### sources

Proof of life per Quicknode product, once a second. For a "powered by" panel.

```json
{"t":"sources","now":1797926046047,"s":{"grpcTrades":{"n":4618,"t":1797926046023,"bytes":11421426,"liqStream":1},"grpcTpsl":{"n":420,"t":1797926045504,"bytes":7984199},"grpcBbo":{"n":0,"t":0,"bytes":0},"batchStates":{"n":56,"t":1797926043294,"bytes":6456494},"sql":{"n":4,"t":1797925708616,"bytes":83447,"cachedAt":1797925704879},"info":{"n":34,"t":1797926044453,"bytes":897732}},"credits":{"api":18481,"sql":2147}}
```

| Key | Quicknode product | `n` counts |
|---|---|---|
| `grpcTrades` | gRPC `StreamData`, TRADES | blocks received. `liqStream` counts blocks on the second, liquidation-only subscription. |
| `grpcTpsl` | gRPC `StreamTpslUpdates` | snapshot chunks and diffs |
| `grpcBbo` | gRPC `StreamBboBook` | best bid/offer updates. Off by default (`config.bboMaxCoins` is `0`), so `n` stays `0`. |
| `batchStates` | JSON-RPC `hl_batchClearinghouseStates` | calls |
| `sql` | SQL Explorer | queries |
| `info` | Info API `allMids` | polls |

`t` is the time of the last message (`0` if none yet), `bytes` the payload bytes received.
`sql.cachedAt` is when the wallet list in use was read from SQL Explorer: just now, or
earlier, when the relay reused its 30 minute cache or the pool it kept from the last
start. It is absent when SQL Explorer was not the source of the list. A front end can
then say "cached 12 min ago" while `sql.n` is still `0` in this session, and never has
to call the product idle.
`credits` is the relay's running estimate since the relay process started: `api` (endpoint
credits, failed attempts included) and `sql` (SQL Explorer credits, as reported by the
API). It carries on across the idle stop. Both are `0` in sim mode.

### pong

Reply to `{"cmd":"ping"}`. Use `now` to measure clock offset and latency. The ping is
also the sign of life the relay waits for: a connection that sends no command it knows
for 75 s (`CLIENT_SILENCE_MS`) is closed.

```json
{"t":"pong","now":1797965674312}
```

### ack

Reply to a command, to the sender only: `watch`, `mode` and the debug commands each get
one. `cmd` echoes the command's name (its first 24 characters). A command the relay does
not know gets an `ack` too; a frame with no `cmd` gets nothing.

```json
{"t":"ack","cmd":"liquidate","ok":true,"id":4,"addr":"0x2967526adc0318f0e18fdcf7c526cb1f1437ce96"}
```

```json
{"t":"ack","cmd":"setRisk","ok":false,"error":"no lit house with that id"}
```

```json
{"t":"ack","cmd":"nonsense","ok":false,"error":"unknown cmd. Try liquidate, bigBuy, bigSell, profitFill, lossFill, setRisk, sleep, arrive"}
```

## Client to server

One JSON object per frame with a `cmd` field. Anything else is ignored. Frames over
4 KB close the connection, and so do more than 30 frames in any one second (close code
1008): the second is a sliding window, not the clock's.

| Command | Effect |
|---|---|
| `{"cmd":"ping"}` | `pong`. Always available. Send one at least every 75 s to keep the connection (the page: every 20 s while awake). |
| `{"cmd":"mode","mode":"sim"}` | Move this connection to the other room. Always available. See below. |
| `{"cmd":"watch","addr":"0x..."}` | Find a wallet, adding it to the village if it is not there. Always available. See below. |

### mode

Moves the connection to the room named, `"live"` or `"sim"`. At most one switch every
2 seconds per connection. The answer is an `ack`; on success it is followed by a new
`hello` for the other room and then that room's `status`, `village` and the rest, exactly
as on a new connection. Nothing from the room that was left arrives after the `ack`.

```json
{"t":"ack","cmd":"mode","ok":true,"mode":"sim"}
```

Asking for the room the connection is already in changes nothing and sends no `hello`:

```json
{"t":"ack","cmd":"mode","ok":true,"mode":"sim","same":true}
```

A refusal leaves the connection where it is. `mode` is the room it is still in, and no
`hello` follows:

```json
{"t":"ack","cmd":"mode","ok":false,"mode":"sim","reason":"rate_limited","error":"one switch every 2 seconds","retryMs":1969}
```

```json
{"t":"ack","cmd":"mode","mode":"sim","ok":false,"reason":"start_cap","cap":"gap","error":"the live village was started less than 90 s ago","retryMs":83742}
```

```json
{"t":"ack","cmd":"mode","mode":"sim","ok":false,"reason":"start_cap","cap":"hour","error":"at most 1 start of the live village an hour","retryMs":3595936}
```

```json
{"t":"ack","cmd":"mode","mode":"sim","ok":false,"reason":"no_origin","error":"a client that sends no Origin header may use the simulator only","retryMs":0}
```

```json
{"t":"ack","cmd":"mode","ok":false,"mode":"sim","reason":"no_credentials","error":"this relay has no Quicknode credentials"}
```

| `reason` | Meaning |
|---|---|
| `bad_mode` | `mode` was neither `"live"` nor `"sim"`. |
| `rate_limited` | Less than 2 seconds since this connection's last switch. `retryMs` says how long to wait. |
| `start_cap` | The live room is stopped and starting it now would pass `LIVE_STARTS_PER_HOUR` (`cap` is `"hour"`) or `LIVE_START_GAP_MS` (`cap` is `"gap"`). `retryMs` says when a start is allowed again: when both rules refuse, it is the hour's wait. |
| `no_origin` | The connection sent no `Origin` header and no valid `?key=`: it may use the sim room only. |
| `no_credentials` | The relay has no live room: no Quicknode credentials. |
| `sim_only` | The relay has no live room: it was started with `SIM=1`. |

A front end shows the room that `hello.mode` names, not the one it asked for: after a
refusal its control goes back.

### watch

Lets a visitor find their own wallet. `addr` must be `0x` followed by 40 hex characters
(any case). The reply is an `ack` to the sender only.

- If the wallet is already a house or a far light, the reply says where. No upstream
  call is made and no limit applies.
- Otherwise the relay makes one `hl_batchClearinghouseStates` lookup (`CREDITS_PER_STATE`, 10 credits by default). If the
  wallet has an open perp position of at least `config.minNotional` with a liquidation
  price, it becomes a far light flagged `watched`. Every client receives the `far`
  message; the sender also gets the `ack`.
- A wallet that was looked up in the last 5 minutes (`WATCH_CACHE_MS`) is answered from
  memory with `cached: true`, whatever the answer was. That costs nothing and counts
  against no limit.
- If the watch list is full (`WATCH_MAX` wallets added by visitors are still lit) the
  reply is `watch_full` at once. No upstream call is made, so it uses no limit below.
- Limits per connection: one lookup every 3 seconds, five lookups in total in each room.
- Limits for a room as a whole, across every connection in it: one lookup every 3 seconds
  and `WATCH_PER_HOUR` (40) an hour. Opening new connections, or switching rooms and
  back, does not get around them. A lookup that fails upstream still counts: the call
  may have been billed.
- Each room keeps its own counts and its own 5 minute memory. A lookup in the sim room
  is answered by the simulator and never calls Quicknode; its answer is never used for
  the live room, nor the other way round. An answer that arrives after the connection
  has changed room is dropped.

```json
{"t":"ack","cmd":"watch","addr":"0x5a175a175a175a175a175a175a175a175a17c0d7","ok":true,"kind":"far","idx":400,"far":{"idx":400,"addr":"0x5a175a175a175a175a175a175a175a175a17c0d7","notional":584800,"dist":0.262,"coin":"ETH","side":"long","state":"lit","watched":true}}
```

```json
{"t":"ack","cmd":"watch","addr":"0x5a175a175a175a175a175a175a175a175a17c0d0","ok":false,"reason":"no_position","error":"this wallet has no open perp position"}
```

| Field | Meaning |
|---|---|
| `ok` | `true`: the wallet is in the village. |
| `kind` | `"house"` (then `id` is the slot) or `"far"` (then `idx` and the Far light object `far`). |
| `reason` | When `ok` is `false`: `bad_address`, `not_ready`, `rate_limited` (with `retryMs`; this connection or the relay as a whole), `limit_reached` (this connection's five), `hourly_limit` (the relay's `WATCH_PER_HOUR`, with `retryMs`), `no_position`, `too_small` (with `notional`), `no_liquidation_price`, `watch_full`, `lookup_failed`. |
| `error` | A sentence fit to show. |
| `cached` | `true` when the answer came from the 5 minute memory instead of a lookup. |

In sim mode every well-formed address exists: one ending in `0` has no position, one
ending in `1` has a position under the floor, any other gets a position sized from its
last hex digits.

### Debug commands

Debug commands work in the sim room, and in the live room only with `DEBUG=1`. Otherwise
the reply is `ack` with `ok: false`. A command acts on the village of the room its
connection is in, never on the other one. Each one pushes a fabricated Hyperliquid fill
through the same code path as real data, so the front end sees ordinary messages. `id`
and `far` must be whole numbers in range: anything else is refused.

In the live room those messages carry `synthetic: true`, are left out of the relay's
totals (`liq24hUsd`, `liq24hCount`, `tradeRate`, `buyRatio`), and the real wallet is
untouched. The
village is not: a `setRisk` override ends after `secs` and a fabricated fill changes
nothing lasting, but a debug `liquidate` or `sleep` does take the wallet out of the
village. The house goes dark or asleep and a new wallet moves in after `darkMs` or
`asleepMs`, exactly as if it had happened.

| Command | Effect |
|---|---|
| `{"cmd":"liquidate","id":4}` | Liquidate house 4: one `liq` per open position, each with that position's own coin and value (the last one fatal), `tape` for those of `flakeUsd` or more, `house` `liquidated`, then `arrival` after `darkMs`. |
| `{"cmd":"liquidate","far":12}` | Liquidate far light 12: `liq` with `farIdx`, `far` `dark`, later a new `far`. |
| `{"cmd":"bigBuy"}` / `{"cmd":"bigSell"}` | A large print: `tape`. Optional `coin` (default `"BTC"`), `usd` (cut to 100 million; anything that is no positive finite number gets the usual size), `mega: true`. |
| `{"cmd":"profitFill","id":4}` / `{"cmd":"lossFill","id":4}` | House 4 closes a tenth of its largest position: `fill` with positive or negative `closedPnl`. Optional `usd` sets the PnL. |
| `{"cmd":"setRisk","id":4,"dist":0.02}` | Put house 4 at 2% from liquidation: `risk` and `house`. `dist` is a number from 0 to 10, or the command is refused. In live mode the override lasts `secs` (default 30, at most 3600). In sim the wallet's liquidation price really moves, so it may then be liquidated for real. Sim only: `"pos":1` makes the wallet's second position the riskiest one (a test for the `refresh` that follows). |
| `{"cmd":"sleep","id":4}` | House 4 closes everything: `house` `closed`, then `arrival` after `asleepMs`. |
| `{"cmd":"arrive","id":4}` | Replace a dark, asleep or empty house now, without waiting. |

## What a front end should not assume

- The room it asked for is not always the room it is in. Only `hello.mode` says, and a
  `hello` can arrive at any time (a switch that was asked for, a reconnect, a relay that
  was restarted).
- A liquidation does not always turn a house dark. Large accounts get small partial
  liquidations. Trust `house.state`, and use `liq.fatal` for the dramatic moment.
- `dist` is computed from live marks every second, but the liquidation price itself is
  only as fresh as the last poll (60 s for houses, 20 min for far lights). A house that
  trades is refreshed within about two seconds of its fill.
- `hasStop`, `name`, `liqsYear`, `liqUsdYear` and `lastLiq` can all be `null`. Design for it.
- A dark or asleep house has no live numbers. `accountValue`, `uPnl` and `positions` are
  blanked; `notional` and `risk` are what they last were. Show the state, `since`, and for
  a dark house `liquidated`. Do not show the old numbers as if they were current.
- The year in "liquidated N times in ..." is `config.backstoryYear`. Do not hard-code it.
- Message rates measured on mainnet in a quiet hour (22 Dec 2026, 338 s, `TAPE_USD` at
  100,000): 1 `risk`, 1 `sources` and 0.5 `stats` per second, about 3 `fill` per second
  (half of them under $500, from 16 of the 32 houses), 17 `tape` (three a minute), 30
  `stop`, and 2 `liq`, both untracked and under $5,000.
  `house` `refresh` comes as a burst of 20 to 30 every `config.houseRefreshMs`: apply it
  quietly. Liquidations are bursty: nothing for minutes,
  then dozens within one minute. Busy hours multiply `fill`, `tape` and `liq`, not the others.
