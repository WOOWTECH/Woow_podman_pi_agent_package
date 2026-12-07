// Agent Connect start -> ready -> pairing link, driven through the settings bridge the way the settings page drives
// it: GET /paseo/setup for the page token, then GET/POST /api/paseo. Shared by the image acceptance smoke
// (tests/paseo-pair-smoke.mjs) and its offline unit test (tests/paseo-pair-flow.test.mjs).
//
// `request(method, route, { headers, body })` resolves to { status, text }; the caller supplies the transport (the
// gateway with Basic Auth in the image, a fake bridge in the unit test). A pairing link is a credential: this module
// never returns, prints, stores or puts one in an error. Only its shape is checked: `<origin>/#offer=<base64url>`.

export const PAIRING_ORIGINS = Object.freeze({ paseo: 'https://app.paseo.sh', woowtech: 'https://smart.woowtech.io', apporo: 'https://smart.apporo.ai' });

/** The shape of a pairing link, without the link: { ok, origin, hashLength }. */
export function pairingShape(url, target = 'paseo') {
  const origin = PAIRING_ORIGINS[target];
  if (!origin || typeof url !== 'string') return { ok: false, origin: origin ?? null, hashLength: 0 };
  const prefix = `${origin}/#offer=`;
  const offer = url.startsWith(prefix) ? url.slice(prefix.length) : '';
  return { ok: offer.length > 0 && /^[A-Za-z0-9_-]+$/.test(offer), origin, hashLength: url.startsWith(prefix) ? url.length - origin.length - 1 : 0 };
}

const parse = text => { try { return JSON.parse(text); } catch { return null; } };
const errorCode = data => (data && typeof data.error === 'object' && typeof data.error?.code === 'string' ? data.error.code : null);
const describe = state => `phase=${state?.phase ?? '?'} running=${state?.running === true} reachable=${state?.reachable === true}`;

/** Opens the settings page and returns the headers its API calls carry. */
export async function openSettings(request, { timeline = [] } = {}) {
  const page = await request('GET', '/paseo/setup', { headers: {} });
  timeline.push({ step: 'page', status: page.status });
  const token = /<meta name="paseo-token" content="([0-9a-f]{64})"/.exec(page.text ?? '')?.[1];
  if (page.status !== 200 || !token) throw new Error(`settings page gave no token (HTTP ${page.status})`);
  return { 'x-paseo-token': token, 'sec-fetch-site': 'same-origin' };
}

async function call(request, headers, step, method, body, timeline) {
  const response = await request(method, '/api/paseo', { headers: body ? { ...headers, 'content-type': 'application/json' } : headers, body: body ? JSON.stringify(body) : undefined });
  const data = parse(response.text);
  // Never the body of a pair response: only its status and error code.
  timeline.push({ step, status: response.status, code: errorCode(data), phase: step === 'pair' ? undefined : data?.phase });
  return { status: response.status, data };
}

/** Reads the status until the service runs and answers, or fails with what the page would show. An `error` phase that
 * lasts `errorGraceMs` (the plugin supervisor retries a failed start after 15 s) is the failure the settings page shows. */
export async function waitReady(request, headers, { timeoutMs = 180000, intervalMs = 2000, errorGraceMs = 20000, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, timeline = [] } = {}) {
  const deadline = now() + timeoutMs;
  let errorSince = null, state;
  for (;;) {
    const { status, data } = await call(request, headers, 'poll', 'GET', undefined, timeline);
    if (status !== 200 || !data) throw new Error(`status request failed (HTTP ${status}, code ${errorCode(data)})`);
    state = data;
    if (state.running === true && state.reachable === true && state.configurationPending !== true && ['running', 'ready'].includes(state.phase)) return state;
    if (state.phase === 'error') {
      errorSince ??= now();
      if (now() - errorSince >= errorGraceMs) throw new Error(`Agent Connect never became ready: ${describe(state)} (the settings page keeps its pairing button disabled)`);
    } else errorSince = null;
    if (now() >= deadline) throw new Error(`Agent Connect not ready within ${Math.round(timeoutMs / 1000)} s: ${describe(state)}`);
    await sleep(intervalMs);
  }
}

/** Asks for a pairing link and checks its shape; resolves to the shape only. */
export async function pairShape(request, headers, { target = 'paseo', timeline = [] } = {}) {
  const { status, data } = await call(request, headers, 'pair', 'POST', { action: 'pair', target }, timeline);
  if (status !== 200 || !data) throw new Error(`pairing failed (HTTP ${status}, code ${errorCode(data)})`);
  const shape = pairingShape(data.url, target);
  if (data.target !== target) throw new Error('pairing answered for another target');
  if (!shape.ok) throw new Error(`pairing link is not ${PAIRING_ORIGINS[target] ?? '<origin>'}/#offer=<base64url>`);
  return { target, origin: shape.origin, path: '/', offer: 'base64url', hashLength: shape.hashLength };
}

/** The settings page's start (optional), then ready, then a pairing link of the right shape. */
export async function startAndPair(request, { target = 'paseo', click = true, timeline = [], ...wait } = {}) {
  const headers = await openSettings(request, { timeline });
  const first = await call(request, headers, 'status', 'GET', undefined, timeline);
  if (first.status !== 200 || first.data?.enabled !== true) throw new Error(`Agent Connect is not enabled (HTTP ${first.status}, ${describe(first.data)})`);
  if (click) {
    const started = await call(request, headers, 'start', 'POST', { action: 'start', target }, timeline);
    if (started.status !== 200) throw new Error(`start refused (HTTP ${started.status}, code ${errorCode(started.data)})`);
  }
  await waitReady(request, headers, { ...wait, timeline });
  return { headers, shape: await pairShape(request, headers, { target, timeline }) };
}

/** The settings page's stop: resolves to the phase it leaves. */
export async function stopService(request, headers, { timeline = [] } = {}) {
  const { status, data } = await call(request, headers, 'stop', 'POST', { action: 'stop' }, timeline);
  if (status !== 200) throw new Error(`stop refused (HTTP ${status}, code ${errorCode(data)})`);
  return data?.phase;
}
