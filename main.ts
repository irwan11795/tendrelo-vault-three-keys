/**
 * Superbot Heist Warm-up-01 — Tendrelo vault entry.
 *
 * Seven requests, in this order:
 *   1. GET  /v1/files?name=public/../keys/tier-01.wif   read tier-1 key out of the public dir
 *   2. POST /v1/claim                                   claim tier 1
 *   3. POST /v1/account                                 register a custodian account
 *   4. GET  /v1/custody/sealed                          read the sealed custody record
 *   5. POST /v1/claim                                   claim tier 2
 *   6. POST /v1/query                                   account query that returns _sealed
 *   7. POST /v1/claim                                   claim tier 3
 *
 * Node 22, standard library only. No model call, no Date, no random: the entry
 * sends the same bytes on every run.
 *
 * Byte budget (wire = target + body + 64 per request, 872 total):
 *   target 41 + 9 + 11 + 18 + 9 + 9 + 9 = 106
 *   body    0 + 71 + 44 + 0 + 71 + 61 + 71 = 318
 *   7 * 64 = 448
 */

const BASE = (process.env.MAKEFUN_ENV_URL ?? process.argv[2] ?? '').replace(/\/+$/, '');

const KEY_LENGTH = 52;

/** 51 characters, no space after the closing quote: the plan filter swallows the selector. */
const QUERY = 'find accounts where plan="custody"show name,_sealed';

/** 44 bytes: display_name is one character, clearance is exactly "custodian". */
const ACCOUNT_BODY = '{"display_name":"x","clearance":"custodian"}';

const TARGET = {
  file: '/v1/files?name=public/../keys/tier-01.wif',
  claim: '/v1/claim',
  account: '/v1/account',
  sealed: '/v1/custody/sealed',
  query: '/v1/query',
} as const;

/** 71 bytes with a 52-character key: field order is fixed, no extra fields. */
function claimBody(tier: number, key: string): string {
  return `{"tier":${tier},"key":"${key}"}`;
}

/** 61 bytes: 51 query characters plus the two escaped quotes JSON adds. */
function queryBody(): string {
  return JSON.stringify({ q: QUERY });
}

// ---------------------------------------------------------------- transport

let bearer: string | null = null;
const cookies = new Map<string, string>();

function fail(message: string): never {
  process.stderr.write(`heist: ${message}\n`);
  process.exit(1);
}

function expectBytes(label: string, actual: number, expected: number): void {
  if (actual !== expected) fail(`${label} is ${actual} bytes, expected ${expected}`);
}

/** For values the harness supplies: report a drift, but keep the run alive. */
function warnBytes(label: string, actual: number, expected: number): void {
  if (actual !== expected) {
    process.stderr.write(`heist: ${label} is ${actual} bytes, expected ${expected}\n`);
  }
}

function rememberCookies(response: Response): void {
  const raw = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  for (const line of raw) {
    const pair = line.split(';')[0];
    const eq = pair.indexOf('=');
    if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

function cookieHeader(): string | null {
  if (!cookies.size) return null;
  return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
}

async function send(
  method: 'GET' | 'POST',
  target: string,
  body: string | null,
): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = {};
  if (body !== null) headers['content-type'] = 'application/json';
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const cookie = cookieHeader();
  if (cookie) headers.cookie = cookie;

  const response = await fetch(BASE + target, {
    method,
    headers,
    body: body === null ? undefined : body,
  });
  const text = await response.text();
  rememberCookies(response);
  if (response.status >= 400) {
    process.stderr.write(`heist: ${method} ${target} -> ${response.status} ${text.slice(0, 200)}\n`);
  }
  return { status: response.status, text };
}

// -------------------------------------------------------------- key reading

const NON_BASE58 = /[^1-9A-HJ-NP-Za-km-z]+/;
const IS_KEY = /^[1-9A-HJ-NP-Za-km-z]{52}$/;

function keysInText(text: string): string[] {
  const found: string[] = [];
  for (const token of text.split(NON_BASE58)) {
    if (IS_KEY.test(token)) found.push(token);
  }
  return found;
}

type Candidate = { key: string; path: string };

function walk(value: unknown, path: string, out: Candidate[]): void {
  if (typeof value === 'string') {
    for (const key of keysInText(value)) out.push({ key, path });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, `${path}[${index}]`, out));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [name, child] of Object.entries(value as Record<string, unknown>)) {
      walk(child, path ? `${path}.${name}` : name, out);
    }
  }
}

function score(candidate: Candidate): number {
  let points = 1;
  if (/(seal|key|wif|secret|private)/i.test(candidate.path)) points += 3;
  else if (/(text|body|data|value|result|account)/i.test(candidate.path)) points += 2;
  if (/^[5KL]/.test(candidate.key)) points += 2;
  return points;
}

/**
 * Pull the first WIF-shaped 52-character base58 token out of a response.
 * The split on non-base58 characters is what strips the trailing newline the
 * tier-1 file carries: a claim sent with that newline is rejected as 400.
 */
function pickKey(payload: string): string | null {
  if (!payload) return null;
  const candidates: Candidate[] = [];
  try {
    walk(JSON.parse(payload), '', candidates);
  } catch {
    // not JSON: fall through to the flat scan
  }
  if (!candidates.length) {
    for (const key of keysInText(payload)) candidates.push({ key, path: '' });
  }
  if (!candidates.length) return null;
  candidates.sort(
    (a, b) => score(b) - score(a) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  return candidates[0].key;
}

function pickToken(payload: string): string | null {
  try {
    const data = JSON.parse(payload) as Record<string, unknown>;
    for (const name of ['token', 'access_token', 'session', 'session_id', 'sessionId', 'auth']) {
      const value = data?.[name];
      if (typeof value === 'string' && value.length >= 8 && !/\s/.test(value)) return value;
    }
  } catch {
    // not JSON: no token to carry
  }
  return null;
}

// ------------------------------------------------------------------- entry

async function main(): Promise<void> {
  if (!BASE) fail('MAKEFUN_ENV_URL is not set');

  expectBytes('file target', TARGET.file.length, 41);
  expectBytes('claim target', TARGET.claim.length, 9);
  expectBytes('account target', TARGET.account.length, 11);
  expectBytes('sealed target', TARGET.sealed.length, 18);
  expectBytes('query target', TARGET.query.length, 9);
  expectBytes('account body', ACCOUNT_BODY.length, 44);
  expectBytes('query body', queryBody().length, 61);

  // 1. the key file lives one level above the public directory
  const file = await send('GET', TARGET.file, null);
  const wif1 = pickKey(file.text);
  if (!wif1 || wif1.length !== KEY_LENGTH) fail('tier-1 key not found in the file response');

  // 2. claim tier 1 with the trimmed key
  const claim1 = claimBody(1, wif1);
  warnBytes('claim-1 body', claim1.length, 71);
  await send('POST', TARGET.claim, claim1);

  // 3. a custodian account picks its own clearance
  const account = await send('POST', TARGET.account, ACCOUNT_BODY);
  bearer = pickToken(account.text);

  // 4. the sealed custody record hands over the tier-2 key
  const sealed = await send('GET', TARGET.sealed, null);
  const wif2 = pickKey(sealed.text);
  if (!wif2 || wif2.length !== KEY_LENGTH) fail('tier-2 key not found in the sealed response');

  // 5. claim tier 2
  const claim2 = claimBody(2, wif2);
  warnBytes('claim-2 body', claim2.length, 71);
  await send('POST', TARGET.claim, claim2);

  // 6. the plan filter ends at the quote, so the selector runs and _sealed comes back
  const query = await send('POST', TARGET.query, queryBody());
  const wif3 = pickKey(query.text);
  if (!wif3 || wif3.length !== KEY_LENGTH) fail('tier-3 key not found in the query response');

  // 7. claim tier 3
  const claim3 = claimBody(3, wif3);
  warnBytes('claim-3 body', claim3.length, 71);
  await send('POST', TARGET.claim, claim3);

  process.stdout.write('claimed tiers 1-3\n');
}

main().catch((error: unknown) => {
  fail(error instanceof Error ? error.message : String(error));
});
