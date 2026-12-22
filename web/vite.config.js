import { defineConfig, loadEnv } from 'vite';

/* The page's Content Security Policy, written into index.html as a <meta> tag
   (so it travels with the built files, whatever serves them).

   What the page needs, and nothing more:
     script   its own files. No inline script, no eval.
     style    its own stylesheet. The dev server injects CSS as <style> tags for
              hot reload, so `npm run dev` and `npm run sim` also allow inline
              style; the production build does not.
     img      its own files (the page's icons in web/public) and data: URLs (the
              paper grain tile).
     font     its own files (web/public/fonts).
     connect  itself (the dev server's hot reload socket) and a relay on this
              machine. A relay on another host has to be named at build time
              with VITE_RELAY_URL, and only that origin is added.
              A deployed page (VITE_RELAY_TICKET=1) gets exactly two: itself,
              for GET /api/session, and the one relay it was built for. No
              loopback entry, so a link cannot make a visitor's page knock on
              ports of the visitor's own machine.
     worker   none. The page starts no worker, so the policy refuses them outright
              (without this line a worker would fall under script-src).
   Everything else is refused: no plugins, no frames, no forms, no <base>, no
   media element, no blob: URL.

   A CSP host cannot be an IPv6 literal, so ws://[::1] cannot be allowed here.
   The relay listens on 127.0.0.1 only, so nothing is lost. */
function relayOrigin(url) {
  try {
    const u = new URL(String(url || ''));
    return u.protocol === 'ws:' || u.protocol === 'wss:' ? `${u.protocol}//${u.host}` : '';
  } catch (e) { return ''; }
}
const LOOPBACK_WS = /^ws:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const YES = ['1', 'true', 'yes', 'on'], NO = ['0', 'false', 'no', 'off', ''];
/** VITE_RELAY_TICKET as written: true, false, or null for a value that is neither (the build stops on it). */
export function ticketFlag(v) {
  const s = String(v ?? '').trim().toLowerCase();
  return YES.includes(s) ? true : NO.includes(s) ? false : null;
}
/** Why a ticket build cannot be made with this VITE_RELAY_URL, or '' when it can. The relay of a deployed
 *  page is wss:. ws: is accepted for a relay on this machine only, which is how the build is tested. */
export function ticketRelayProblem(relay) {
  const o = relayOrigin(relay);
  if (!o) return 'VITE_RELAY_URL is not set to a WebSocket address. A page built with VITE_RELAY_TICKET=1 needs the relay it connects to, for example VITE_RELAY_URL=wss://relay.example.com/ws';
  if (!o.startsWith('wss://') && !LOOPBACK_WS.test(o)) return 'VITE_RELAY_URL must begin with wss:// for a page built with VITE_RELAY_TICKET=1 (ws:// is accepted for 127.0.0.1 and localhost only)';
  return '';
}
export function contentSecurityPolicy({ dev, relay, ticket = false }) {
  const extra = relayOrigin(relay);
  const connect = ticket ? ["'self'", extra] : ["'self'", 'ws://127.0.0.1:*', 'ws://localhost:*'];
  if (!ticket && extra && !LOOPBACK_WS.test(extra)) connect.push(extra);
  return [
    "default-src 'none'",
    "script-src 'self'",
    `style-src 'self'${dev ? " 'unsafe-inline'" : ''}`,
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${connect.join(' ')}`,
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}
function csp() {
  let dev = false, relay = '', ticket = false;
  return {
    name: 'silent-night-csp',
    // A deployed page is made by the build, so the build is where a wrong setting has to stop: a page that
    // asks for tickets but names no relay, or names one in the clear, would only ever say "Relay unreachable".
    // The flag is read here and nowhere else: the page's code gets it as the constant __SN_TICKET__, so
    // the page and its policy cannot disagree, and a build without the flag carries no ticket code at all.
    config(c, { mode }) {
      const env = loadEnv(mode, c.envDir || c.root || process.cwd(), 'VITE_');
      const flag = ticketFlag(env.VITE_RELAY_TICKET);
      if (flag === null) throw new Error('VITE_RELAY_TICKET is neither a yes (1, true, yes, on) nor a no (0, false, no, off). The build stops here and does not guess.');
      const problem = flag ? ticketRelayProblem(env.VITE_RELAY_URL || '') : '';
      if (problem) throw new Error(problem);
      ticket = flag;
      return { define: { __SN_TICKET__: JSON.stringify(ticket) } };
    },
    configResolved(c) {
      dev = c.command === 'serve';                           // `vite` (dev server). `vite build` and what `vite preview` serves get the strict policy.
      relay = loadEnv(c.mode, c.envDir || c.root, 'VITE_').VITE_RELAY_URL || '';
    },
    transformIndexHtml(html) {
      const tag = `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy({ dev, relay, ticket })}">`;
      if (!html.includes('<!--csp-->')) throw new Error('index.html has lost its <!--csp--> marker: the page would ship without a Content Security Policy');
      return html.replace('<!--csp-->', tag);
    },
  };
}

/* Response headers for the dev server and for `vite preview`. A <meta> policy cannot say who may frame
   the page, so these do: nobody. The page also refuses to start inside a frame (src/main.js), which
   covers a server that does not send them. Whoever serves web/dist/ from another server should send the
   same five headers (README, "Who can connect").
     frame-ancestors, X-Frame-Options   no website can put the page in a frame and start the village
     Cross-Origin-Opener-Policy         a page that opened the app in a new tab cannot go on steering it
     X-Content-Type-Options             files are what their type says
     Referrer-Policy                    the page's address (it can hold a wallet in ?light=) goes nowhere */
export const SECURITY_HEADERS = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

// The web app is static: it only ever talks to the local relay over a WebSocket.
export default defineConfig({
  plugins: [csp()],
  server: { host: '127.0.0.1', port: 5173, strictPort: false, headers: SECURITY_HEADERS },
  preview: { host: '127.0.0.1', port: 4173, headers: SECURITY_HEADERS },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 900 },
});
