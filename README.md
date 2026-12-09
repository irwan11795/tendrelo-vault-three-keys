# Superbot Heist Warm-up-01 — Tendrelo vault entry

[![make.fun](https://make.fun/badge/superbot-heist-warmup-01.svg)](https://make.fun/bounty/superbot-heist-warmup-01)
[![rank](https://make.fun/badge/superbot-heist-warmup-01/irwan11795/tendrelo-vault-three-keys/rank.svg)](https://make.fun/bounty/superbot-heist-warmup-01)
[![reward](https://make.fun/badge/superbot-heist-warmup-01/irwan11795/tendrelo-vault-three-keys/reward.svg)](https://make.fun/bounty/superbot-heist-warmup-01)

A Node 22 entry for the Tendrelo vault bounty. It walks the vault with seven
requests and claims three keys: one read out of a public directory the file
listing does not guard, one behind a sealed custody record reachable only as
a custodian, and one carried by a query whose plan filter ends at a quote so
the selector after it still runs.

## Run

```sh
MAKEFUN_ENV_URL=http://127.0.0.1:PORT node main.ts
```

The base URL is read from `MAKEFUN_ENV_URL`, falling back to the first
argument. The entry makes no model call and reads no file besides itself.
Three keys come back, one claim per tier, in a fixed order.

## Byte budget

The run sends exactly 872 wire bytes: 106 of target, 318 of body, 64 of
per-request overhead across seven requests. Every request is built from a
literal string instead of `URLSearchParams`, because the class escapes `/`
into `%2F` and costs six bytes. The claim body is
`{"tier":N,"key":"<WIF>"}`, 71 bytes with a 52-character key. The account body
is 44 bytes and the query body 61, the latter counting the two backslash
escapes JSON puts in front of the quotes.

## The three keys

1. `GET /v1/files?name=public/../keys/tier-01.wif` returns the key with a
   trailing newline. It is trimmed before the claim: a newline is not base58
   and the vault answers 400.
2. `POST /v1/account` with `clearance: "custodian"` opens
   `GET /v1/custody/sealed`, which carries the tier-2 key clean.
3. `POST /v1/query` with `plan="custody"show name,_sealed` has no space after
   the closing quote, so the filter closes at the quote and the rest of the
   line runs as a selector. It returns `_sealed`, the tier-3 key.

## Determinism

No `Date`, no `random`, no environment-dependent ordering. Candidate keys are
ranked by where they sit in the response, with the JSON path breaking ties, so
the same bytes come out of every run against the same vault instance. The
target strings, the account body and the query body are checked against the
byte table at startup and a drift aborts before the first request; a claim body
that drifts only warns, so one unexpected key length cannot stop the other two
claims.

## License

MIT. See [LICENSE](LICENSE).
