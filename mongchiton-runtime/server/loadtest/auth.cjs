// HTTP login flow of one bot: the portal flow real players use (register or login, ticket,
// /api/login) or, for a local OPEN_LOGIN=1 server, name-only login. Then the character.
'use strict';

const TIMEOUT_MS = 20000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class HttpError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

function createApi({ base, loadtestKey, recorder, bot }) {
  // One request, timed under `metric`. Rate limits and gateway errors are retried a few times.
  return async function call(metric, route, body, bearer) {
    for (let attempt = 1; ; attempt++) {
      const headers = { 'content-type': 'application/json' };
      if (bearer) headers.authorization = 'Bearer ' + bearer;
      if (loadtestKey) headers['x-loadtest-key'] = loadtestKey;
      const t0 = performance.now();
      let response, data;
      try {
        response = await fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
        data = await response.json().catch(() => ({}));
      } catch (error) {
        recorder.error(bot, 'http', `${route}: ${error.cause?.code || error.name}`);
        if (attempt >= 3) throw new HttpError(`${route}: ${error.cause?.code || error.name}`, 0);
        await wait(1000 * attempt);
        continue;
      }
      const ms = performance.now() - t0;
      recorder.latency(metric, ms);
      recorder.log(bot, 'http', { route, status: response.status, ms: Math.round(ms) });
      if ([502, 503, 504].includes(response.status) && attempt < 3) {
        recorder.error(bot, 'http', `${route}: ${response.status}`);
        await wait(1500 * attempt);
        continue;
      }
      return { status: response.status, data, retryAfter: Number(response.headers.get('retry-after')) || 0 };
    }
  };
}

function expect(result, what) {
  if (result.status !== 200 || result.data?.ok === false)
    throw new HttpError(`${what}: ${result.status} ${result.data?.error || ''}`.trim(), result.status);
  return result.data;
}

async function portalLogin(call, account, password) {
  // Register first: an existing account answers 409 without counting as a failed login, and a
  // rate-limited register (429) still allows logging in to an account made earlier.
  const registered = await call('login.register', '/lapi/register', { account, password });
  if (![200, 409, 429].includes(registered.status)) expect(registered, 'register');
  const login = await call('login.login', '/lapi/login', { account, password });
  if (login.status !== 200 && registered.status === 429) throw new HttpError('register rate limited and login refused', 429);
  const { session } = expect(login, 'login');
  const { ticket } = expect(await call('login.ticket', '/lapi/ticket', { server: 1000 }, session), 'ticket');
  return expect(await call('login.apiLogin', '/api/login', { ticket }), 'api login');
}

// Female sects (Cổ Mộ 3, Đào Hoa 4) use head set 3. `female` keeps the sect in line with the name.
function characterChoice(rng, female = null) {
  const party = female === null ? rng.int(1, 4) : female ? rng.int(3, 4) : rng.int(1, 2);
  return { party, head: (party <= 2 ? 10 : 30) + rng.int(0, 9) };
}

// Returns { token, role } for the account, creating the character the first time.
async function authenticate({ config, account, rng, recorder }) {
  const call = createApi({ base: config.base, loadtestKey: config.loadtestKey, recorder, bot: account });
  const login = config.auth === 'open'
    ? expect(await call('login.apiLogin', '/api/login', { account }), 'api login')
    : await portalLogin(call, account, config.password);
  const token = login.token;
  let roles = login.roles || [];
  const listed = await call('login.roleList', '/api/role/list', { token });
  if (listed.status === 200 && listed.data.ok) roles = listed.data.roles;
  if (roles.length) return { token, role: roles[0], created: false };
  // Only a new character gets a name: one that exists keeps the name it has.
  const chosen = config.names?.get(account);
  const names = chosen ? chosen.candidates : [account, account + '_b', account + '_' + rng.int(100, 999)];
  let result;
  for (const name of names) {
    result = await call('login.roleCreate', '/api/role/create', { token, name, ...characterChoice(rng, chosen?.female ?? null) });
    if (result.status === 200 && result.data.ok) return { token, role: result.data.role, created: true };
  }
  throw new HttpError('role create: ' + (result.data?.error || result.status), result.status);
}

module.exports = { authenticate, characterChoice, HttpError };
