// Forge waitlist compliance, PR-2 (plan r3.4, 145e3842...88db). node --test; no network, no database:
// the RPC and the email transport are fakes. Test keys are random per run and never printed.
// Written 2026-12-13 (UTC+3) by Valentina Cruz.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { spawnSync } from "node:child_process";

import { handleWaitlistJoin, handleConfirmPost, handleUnsubscribePost, handleRetentionCron } from "./waitlist-join.ts";
import { waitlistAllowedOrigin } from "./waitlist-post.ts";
import { validateSignup } from "./validation.ts";
import { decodeKey, emailHash, normalizeEmail, signUnsubscribe, tokenKeys, verifyUnsubscribe, bearerMatches } from "./waitlist-crypto.ts";
import { fromAddressProblem, mailingAddress } from "./waitlist-config.ts";
import { resendTransport, SENDER_NAME } from "./waitlist-email.ts";
import { RELEASED_NOTICES, CURRENT_NOTICE_VERSION, CURRENT_NOTICE_SHA256 } from "../content/notices/index.ts";
import { site } from "../content/site.ts";

const ORIGIN = waitlistAllowedOrigin();
const key = () => crypto.randomBytes(32).toString("base64");
const ENV = { WAITLIST_TOKEN_KEY: key(), WAITLIST_SUPPRESSION_PEPPER: key() };
const KEYS = tokenKeys(ENV);
const PEPPER = decodeKey(ENV.WAITLIST_SUPPRESSION_PEPPER);
const ROW = crypto.randomUUID();
const ADDRESS = "Fake Test Mailbox 123, Test City";
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");

function harness(over = {}) {
  const calls = []; const sent = []; const tasks = []; const logs = [];
  const rpcResult = over.rpcResult ?? { data: [{ send_now: true, row_id: ROW }], error: null };
  const deps = {
    rateLimited: () => false, isConfigured: true, secret: "fake-route-secret", validateSignup,
    pepper: PEPPER, tokenKeys: KEYS, mailingAddress: ADDRESS,
    transport: { send: async (m) => { sent.push(m); return { ok: over.sendOk ?? true }; } },
    siteUrl: site.seo.url, notice: { version: CURRENT_NOTICE_VERSION, sha256: CURRENT_NOTICE_SHA256 },
    rpc: async (fn, args) => { calls.push({ fn, args }); return fn === "join_waitlist_v2" ? rpcResult : { data: true, error: null }; },
    after: (t) => tasks.push(t), log: (e, i) => logs.push(JSON.stringify([e, i ?? {}])), ...over.deps,
  };
  return { deps, calls, sent, tasks, logs, run: async () => { for (const t of tasks.splice(0)) await t(); } };
}
const jsonReq = (body, headers = {}) => new Request(ORIGIN + "/api/waitlist", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, ...headers }, body: JSON.stringify(body) });
const formReq = (path, body, headers = { origin: ORIGIN }) => new Request(ORIGIN + path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body });
const good = { email: "Person@Waitlist-Test.Example", consent: true, ageAttested: true, noticeVersion: CURRENT_NOTICE_VERSION };

test("AC-1: consent and age must be literally true (JSON and no-JS); nothing stored or sent", async () => {
  for (const body of [{ ...good, consent: false }, { ...good, ageAttested: false }, { ...good, consent: "true" }, { email: good.email }]) {
    const h = harness();
    const r = await handleWaitlistJoin(jsonReq(body), h.deps);
    assert.equal(r.status, 400); assert.equal(h.calls.length, 0); assert.equal(h.tasks.length, 0);
  }
  const h = harness();
  const r = await handleWaitlistJoin(formReq("/api/waitlist", "email=a%40waitlist-test.example"), h.deps);
  assert.equal(r.location, "/waitlist/consent"); assert.equal(h.calls.length, 0);
  const ok = await handleWaitlistJoin(formReq("/api/waitlist", "email=a%40waitlist-test.example&consent=true"), harness().deps);
  assert.equal(ok.location, "/waitlist/ok");
  const form = read("../components/waitlist-form.tsx");
  assert.match(form, /type="checkbox"/); assert.doesNotMatch(form, /defaultChecked|checked=\{true\}/);
  assert.match(form, /useState\(false\); \/\/ never pre-checked/);
});

test("AC-2: one shared mailing-address check; missing, empty, whitespace or digit-less fails closed", async () => {
  for (const v of [undefined, "", "   ", "No digits here"]) assert.equal(mailingAddress({ WAITLIST_MAILING_ADDRESS: v }), null);
  assert.equal(mailingAddress({ WAITLIST_MAILING_ADDRESS: " " + ADDRESS + " " }), ADDRESS);
  const h = harness({ deps: { mailingAddress: null } });
  const r = await handleWaitlistJoin(jsonReq(good), h.deps);
  assert.equal(r.status, 500); assert.equal(h.calls.length, 0);
  assert.match(read("../components/waitlist-form.tsx"), /if \(!mailingAddress\) return null;/);
  assert.match(read("../components/sections/final-cta.tsx"), /mailingAddress=\{mailingAddress\(process\.env\)\}/);
  assert.equal(site.waitlistForm.consent.privacyUrl, "https://app.forgelearning.app/privacy");
  assert.equal(site.waitlistForm.consent.termsUrl, "https://app.forgelearning.app/terms");
});

test("AC-3 / AC-26 / SEC-12: one email, sender and footer identify Inspire and Forge Learning, mark only on success, exact token format", async () => {
  const h = harness();
  const r = await handleWaitlistJoin(jsonReq(good), h.deps);
  assert.equal(r.status, 200); assert.deepEqual(r.body, { ok: true });
  const [call] = h.calls;
  assert.equal(call.fn, "join_waitlist_v2");
  assert.equal(call.args.p_email, "person@waitlist-test.example");
  assert.equal(call.args.p_email_hash, emailHash(PEPPER, "person@waitlist-test.example"));
  assert.match(call.args.p_confirm_token_hash, /^[0-9a-f]{64}$/);
  assert.equal(call.args.p_notice_sha256, CURRENT_NOTICE_SHA256);
  assert.equal(h.sent.length, 0, "nothing sent before the response");
  await h.run();
  assert.equal(h.sent.length, 1);
  const m = h.sent[0];
  assert.equal(m.kind, "confirm");
  assert.match(SENDER_NAME, /Inspire Business Group LLC/); assert.match(SENDER_NAME, /Forge Learning/);
  assert.ok(m.text.includes(ADDRESS)); assert.match(m.text, /Inspire Business Group LLC, operator of Forge Learning/);
  const links = m.text.match(/https:\/\/\S+\/waitlist\/unsubscribe\?\S+/g);
  assert.equal(links.length, 1);
  const u = new URL(links[0]);
  assert.deepEqual([...u.searchParams.keys()], ["t"]);
  assert.doesNotMatch(links[0], /id=/); assert.ok(!links[0].includes(ROW));
  const t = u.searchParams.get("t");
  assert.match(t, /^1\.[A-Za-z0-9_-]{64}$/);
  const raw = Buffer.from(t.slice(2), "base64url");
  assert.equal(raw.length, 48);
  assert.equal(raw.subarray(0, 16).toString("hex"), ROW.replace(/-/g, ""));
  const mac = crypto.createHmac("sha256", Buffer.from(ENV.WAITLIST_TOKEN_KEY, "base64")).update(Buffer.concat([Buffer.from("forge-waitlist-unsubscribe:v1:"), raw.subarray(0, 16)])).digest();
  assert.ok(mac.equals(raw.subarray(16)), "independent HMAC matches");
  assert.equal(h.calls[1].fn, "waitlist_mark_confirm_sent");
  assert.equal(h.calls[1].args.p_token_hash, call.args.p_confirm_token_hash);
  for (const l of h.logs) { assert.ok(!l.includes(ROW)); assert.ok(!l.includes(t)); }
  assert.ok(!JSON.stringify(r).includes(ROW));
  const f = harness({ sendOk: false });
  await handleWaitlistJoin(jsonReq(good), f.deps); await f.run();
  assert.deepEqual(f.calls.map((c) => c.fn), ["join_waitlist_v2"], "failed send: no mark");
});

test("AC-4: notice file pins; template keeps the address slot; site text equals the notice; stale version refused", async () => {
  const dir = new URL("../content/notices/", import.meta.url);
  const files = fs.readdirSync(dir).filter((n) => n.endsWith(".md")).map((n) => n.replace(/\.md$/, "")).sort();
  assert.deepEqual(files, Object.keys(RELEASED_NOTICES).sort(), "no released notice disappears or is added unpinned");
  for (const [v, sha] of Object.entries(RELEASED_NOTICES)) {
    const bytes = fs.readFileSync(new URL(v + ".md", dir));
    assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), sha, v + " unchanged");
    const text = bytes.toString("utf8");
    assert.ok(!text.includes("\r")); assert.ok(text.includes("{{mailingAddress}}")); assert.doesNotMatch(text, /Camp Creek|\b\d{5}\b/);
  }
  const notice = fs.readFileSync(new URL(CURRENT_NOTICE_VERSION + ".md", dir), "utf8");
  const c = site.waitlistForm.consent;
  assert.ok(notice.includes(c.label + "\n"));
  assert.ok(notice.includes(c.noticeBefore + "{{mailingAddress}}" + c.noticeAfter + "[" + c.privacyLabel + "](" + c.privacyUrl + ") and [" + c.termsLabel + "](" + c.termsUrl + ")."));
  const h = harness();
  const r = await handleWaitlistJoin(jsonReq({ ...good, noticeVersion: "waitlist-notice-v0" }), h.deps);
  assert.equal(r.status, 400); assert.equal(h.calls.length, 0);
});

test("AC-5: only kind confirm; no marketing sender in the tree; transport unset fails closed", async () => {
  const t = resendTransport({ RESEND_API_KEY: "fake", WAITLIST_FROM_EMAIL: "w@mail.waitlist-test.example" }, async () => { throw new Error("no network in tests"); });
  assert.deepEqual(await t.send({ kind: "marketing" }), { ok: false });
  assert.equal(resendTransport({}), null);
  const h = harness({ deps: { transport: null } });
  assert.equal((await handleWaitlistJoin(jsonReq(good), h.deps)).status, 500); assert.equal(h.calls.length, 0);
  const g = spawnSync("grep", ["-rlE", "marketing_(ready|recipients)|kind: \"marketing\"|List-Unsubscribe", "app", "lib", "components"], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
  assert.deepEqual(g.stdout.trim().split("\n").filter((l) => l && !l.endsWith(".test.mjs") && !l.endsWith(".cases.mjs")), [], "N3-O4: no List-Unsubscribe without its endpoint");
});

test("AC-6 / AC-12 / N3-O2: confirm and unsubscribe GET pages do no DB work; headers() covers every route", async () => {
  for (const p of ["../app/waitlist/confirm/page.tsx", "../app/waitlist/unsubscribe/page.tsx"]) {
    const s = read(p);
    assert.doesNotMatch(s, /supabase|rpc\(|fetch\(/); assert.match(s, /type="hidden" name="t"/); assert.match(s, /method="post"/);
  }
  const { default: cfg } = await import("../next.config.ts");
  const hs = await cfg.headers();
  for (const s of ["/waitlist/confirm", "/api/waitlist/confirm", "/waitlist/confirmed", "/waitlist/confirm-invalid", "/waitlist/unsubscribe", "/api/waitlist/unsubscribe", "/waitlist/unsubscribed"]) {
    const e = hs.find((x) => x.source === s);
    assert.ok(e, s);
    assert.deepEqual(Object.fromEntries(e.headers.map((x) => [x.key, x.value])), { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" });
  }
  const calls = [];
  const rpc = async (fn, a) => { calls.push(fn); return { data: true, error: null }; };
  const tok = crypto.randomBytes(32).toString("base64url");
  assert.equal((await handleConfirmPost(formReq("/api/waitlist/confirm", "t=" + tok), { secret: "s", rpc })).location, "/waitlist/confirmed");
  for (const req of [formReq("/api/waitlist/confirm", "t=short"), formReq("/api/waitlist/confirm", "t=" + tok, { origin: "https://evil.example" }), formReq("/api/waitlist/confirm", "t=" + tok, {})]) {
    assert.equal((await handleConfirmPost(req, { secret: "s", rpc })).location, "/waitlist/confirm-invalid");
  }
  assert.equal(calls.length, 1);
  const r = await handleConfirmPost(formReq("/api/waitlist/confirm", "t=" + tok), { secret: "s", rpc: async () => ({ data: false, error: null }) });
  assert.equal(r.location, "/waitlist/confirm-invalid");
});

test("AC-7: new, repeat, suppressed and honeypot submissions return identical bodies and status", async () => {
  const outs = [];
  for (const res of [{ data: [{ send_now: true, row_id: ROW }], error: null }, { data: [{ send_now: false, row_id: null }], error: null }]) {
    outs.push(await handleWaitlistJoin(jsonReq(good), harness({ rpcResult: res }).deps));
  }
  outs.push(await handleWaitlistJoin(jsonReq({ ...good, company: "bot" }), harness().deps));
  for (const o of outs) assert.deepEqual(o, outs[0]);
  const capped = await handleWaitlistJoin(jsonReq(good), harness({ rpcResult: { data: null, error: { code: "rate_limited", message: "rate_limited: waitlist_confirm_all" } } }).deps);
  assert.equal(capped.status, 429, "global cap: standard rate result (R2-3)");
});

test("AC-13: local mode logs domain, track and source only; hash vectors (case, NFC, trailing dot, IDN)", async () => {
  const h = harness({ deps: { isConfigured: false } });
  const r = await handleWaitlistJoin(jsonReq(good), h.deps);
  assert.equal(r.body.mode, "local"); assert.equal(h.calls.length, 0);
  assert.ok(!h.logs.join().includes("person@"));
  const p = Buffer.alloc(32, 7);
  const base = emailHash(p, normalizeEmail("user@bücher.example"));
  for (const v of ["USER@BÜCHER.EXAMPLE", "user@bu\u0308cher.example", " user@bücher.example. ", "user@xn--bcher-kva.example"]) assert.equal(emailHash(p, normalizeEmail(v)), base, v);
  assert.notEqual(emailHash(p, normalizeEmail("other@bücher.example")), base);
  // Elena O-5 / Natalia O-5: the real vector (fake pepper = 32 bytes of 0x07), computed independently with Python hmac over
  // "forge-waitlist-suppression:v1:user@xn--bcher-kva.example". The old assertion compared base with itself.
  assert.equal(base, "85cf09d68bfe09432446fd21b67a72fc756550980955731c333bbdf8fab44562");
});

test("AC-24: from-address domain check", () => {
  const ok = { WAITLIST_SENDING_DOMAIN: "mail.waitlist-test.example", WAITLIST_FROM_EMAIL: "w@mail.waitlist-test.example" };
  assert.equal(fromAddressProblem(ok), null);
  for (const from of ["w@send.inspirebusinesstechnology.com", "w@x.send.inspirebusinesstechnology.com", "w@other.waitlist-test.example", ""]) assert.ok(fromAddressProblem({ ...ok, WAITLIST_FROM_EMAIL: from }), from);
  const bad = spawnSync(process.execPath, ["scripts/check-from-domain.mjs"], { cwd: new URL("..", import.meta.url), env: { ...process.env, WAITLIST_CHECK_FROM_DOMAIN: "1", ...ok, WAITLIST_FROM_EMAIL: "w@send.inspirebusinesstechnology.com" }, encoding: "utf8" });
  assert.equal(bad.status, 1);
  const good2 = spawnSync(process.execPath, ["scripts/check-from-domain.mjs"], { cwd: new URL("..", import.meta.url), env: { ...process.env, WAITLIST_CHECK_FROM_DOMAIN: "1", ...ok }, encoding: "utf8" });
  assert.equal(good2.status, 0);
});

test("AC-25 / RG-1: site.ts landing lines equal Julieta r12 Part 2 replacements byte for byte", () => {
  assert.equal(site.hero.waitlistLine, "Join the waitlist for Forge Learning product news.");
  assert.doesNotMatch(read("../content/site.ts"), /No spam/);
  const faq = site.faq.items.find((i) => i.q === "How do I get off the list?");
  assert.equal(faq.a, "To come off the waitlist, use the unsubscribe link in our emails or email info@inspirebusinesstechnology.com. We act on requests sent by email only when they come from the address on the waitlist, and we reply to that address to confirm. We remove you within 10 business days of your request.");
  assert.equal(site.finalCta.reassurance, "You can withdraw your consent at any time with the unsubscribe link in our emails, or by emailing info@inspirebusinesstechnology.com.");
  assert.equal(site.waitlistForm.thankYou.body, "Thank you. If your address can be added, we have sent an email asking you to confirm it.");
});

// Elena O-4: the comparison against Julieta's r12 draft needs an outside file, so without R12_PATH it is reported as a
// visible SKIP (not a silent pass). Run it with R12_PATH=<path to r12> npm test.
{
  const r12 = process.env.R12_PATH;
  const have = Boolean(r12 && fs.existsSync(r12));
  test("AC-25 / RG-1 (draft comparison): site.ts landing lines are inside Julieta's r12 draft", { skip: have ? false : "SKIPPED: R12_PATH not set or file missing" }, () => {
    const t = fs.readFileSync(r12, "utf8");
    const faq = site.faq.items.find((i) => i.q === "How do I get off the list?");
    for (const s of [site.hero.waitlistLine, faq.a, site.finalCta.reassurance, site.waitlistForm.thankYou.body]) assert.ok(t.includes(s), "in r12: " + s.slice(0, 30));
  });
}

test("AC-26 negatives / N3-O1: every bad token ends on the same page with no database call", async () => {
  const good3 = signUnsubscribe(KEYS, ROW);
  const other = signUnsubscribe(tokenKeys({ WAITLIST_TOKEN_KEY: key() }), ROW);
  const flip = good3.slice(0, -1) + (good3.endsWith("A") ? "B" : "A");
  const cases = [
    formReq("/api/waitlist/unsubscribe", "t=2" + good3.slice(1)), formReq("/api/waitlist/unsubscribe", "t=" + good3.slice(0, -1)),
    formReq("/api/waitlist/unsubscribe", "t=" + good3 + "A"), formReq("/api/waitlist/unsubscribe", "t=" + good3.slice(0, -1) + "%2B"),
    formReq("/api/waitlist/unsubscribe", ""), formReq("/api/waitlist/unsubscribe", "t="), formReq("/api/waitlist/unsubscribe", "t=" + other),
    formReq("/api/waitlist/unsubscribe", "t=" + flip),
    formReq("/api/waitlist/unsubscribe", "t=" + good3, { origin: "https://evil.example" }), formReq("/api/waitlist/unsubscribe", "t=" + good3, {}),
  ];
  let calls = 0;
  const rpc = async () => { calls++; return { data: true, error: null }; };
  for (const req of cases) assert.equal((await handleUnsubscribePost(req, { secret: "s", tokenKeys: KEYS, rpc })).location, "/waitlist/unsubscribed");
  assert.equal(calls, 0, "no database call for any invalid token");
  const seen = [];
  const r = await handleUnsubscribePost(formReq("/api/waitlist/unsubscribe", "t=" + good3), { secret: "s", tokenKeys: KEYS, rpc: async (fn, a) => { seen.push([fn, a.p_row_id]); return { data: false, error: null }; } });
  assert.equal(r.location, "/waitlist/unsubscribed"); assert.deepEqual(seen, [["waitlist_unsubscribe", ROW]]);
});

test("AC-27 / P33-3 / Catalina O-1 / Elena 1-2: token key checks and rotation slots", async () => {
  for (const v of [undefined, "", "not base64 !", Buffer.alloc(31).toString("base64")]) {
    const k = tokenKeys({ WAITLIST_TOKEN_KEY: v });
    assert.equal(k, null);
    const h = harness({ deps: { tokenKeys: k } });
    assert.equal((await handleWaitlistJoin(jsonReq(good), h.deps)).status, 500);
    assert.equal(h.calls.length + h.sent.length, 0, "no row, no email");
    let calls = 0;
    const r = await handleUnsubscribePost(formReq("/api/waitlist/unsubscribe", "t=" + signUnsubscribe(KEYS, ROW)), { secret: "s", tokenKeys: k, rpc: async () => { calls++; return { data: true, error: null }; } });
    assert.equal(r.location, "/waitlist/unsubscribed"); assert.equal(calls, 0, "unsubscribe refuses with the same page (Catalina O-1)");
  }
  // Test-only previous slot (Elena optional 2): v1 old key, v2 new key.
  const oldK = key(), newK = key();
  const oldKeys = tokenKeys({ WAITLIST_TOKEN_KEY: oldK });
  const oldLink = signUnsubscribe(oldKeys, ROW);
  const rotated = tokenKeys({ WAITLIST_TOKEN_KEY: newK, WAITLIST_TOKEN_KEY_VERSION: "2", WAITLIST_TOKEN_KEY_PREV: oldK, WAITLIST_TOKEN_KEY_PREV_VERSION: "1" });
  const newLink = signUnsubscribe(rotated, ROW);
  assert.match(newLink, /^2\./, "any version digit with a configured slot (Elena optional 1)");
  assert.equal(verifyUnsubscribe(rotated, oldLink), ROW, "old link accepted while the previous slot is set");
  assert.equal(verifyUnsubscribe(rotated, newLink), ROW);
  const retired = tokenKeys({ WAITLIST_TOKEN_KEY: newK, WAITLIST_TOKEN_KEY_VERSION: "2" });
  assert.equal(verifyUnsubscribe(retired, oldLink), null, "refused once the slot is removed");
  assert.equal(verifyUnsubscribe(retired, "3" + newLink.slice(1)), null, "unknown version digit");
  assert.equal(tokenKeys({ WAITLIST_TOKEN_KEY: newK, WAITLIST_TOKEN_KEY_VERSION: "0" }), null);
});

test("SEC-7: cron bearer first; 401 does no work; p_dry_run false explicit; vercel.json has no secret", async () => {
  let calls = [];
  const rpc = async (fn, a) => { calls.push([fn, a.p_dry_run, a.p_batch]); return { data: { dry_run: false }, error: null }; };
  for (const auth of [null, "Bearer wrong", "bearer cron-secret-fake", "Bearer cron-secret-fakeX"]) {
    const r = await handleRetentionCron(new Request(ORIGIN + "/api/cron/waitlist-retention", { headers: auth ? { authorization: auth } : {} }), { cronSecret: "cron-secret-fake", jobSecret: "job", rpc });
    assert.equal(r.status, 401);
  }
  assert.equal((await handleRetentionCron(new Request(ORIGIN + "/x", { headers: { authorization: "Bearer x" } }), { cronSecret: undefined, jobSecret: "job", rpc })).status, 401);
  assert.equal(calls.length, 0);
  const ok = await handleRetentionCron(new Request(ORIGIN + "/x", { headers: { authorization: "Bearer cron-secret-fake" } }), { cronSecret: "cron-secret-fake", jobSecret: "job", rpc });
  assert.equal(ok.status, 200); assert.deepEqual(calls, [["waitlist_purge_due", false, 500]]);
  assert.equal(bearerMatches("Bearer a", "a"), true);
  const vj = JSON.parse(read("../vercel.json"));
  assert.deepEqual(Object.keys(vj), ["crons"]); assert.equal(vj.crons[0].path, "/api/cron/waitlist-retention");
  const route = read("../app/api/cron/waitlist-retention/route.ts");
  assert.match(route, /export const maxDuration = 30;/); assert.match(route, /force-dynamic/); assert.doesNotMatch(route, /searchParams/);
  assert.match(read("../app/api/waitlist/route.ts"), /export const maxDuration = 30;/);
});

test("SEC-1 (repo-local part): no key-like value or real address in the PR-2 files; no NEXT_PUBLIC_ secret", () => {
  for (const p of ["../.env.example", "../vercel.json", "../app/api/waitlist/route.ts", "../lib/waitlist-crypto.ts", "../lib/waitlist-email.ts", "../content/notices/waitlist-notice-v1.md"]) {
    const s = read(p);
    assert.doesNotMatch(s, /NEXT_PUBLIC_[A-Z_]*(PEPPER|TOKEN_KEY|SECRET|RESEND)/);
    assert.doesNotMatch(s, /re_[A-Za-z0-9]{20,}|[A-Za-z0-9+/]{43}=/);
  }
  assert.match(read("../.env.example"), /^WAITLIST_TOKEN_KEY=$/m);
});

// Natalia O-6: a malformed previous key is reported with a fixed, value-free code; a valid or absent one is not.
test("O-6: a malformed WAITLIST_TOKEN_KEY_PREV logs only the code prev_token_key_invalid", () => {
  const cur = key(), prev = key();
  const secret = "not base64 !" + "x".repeat(5);
  const run = (extra) => { const seen = []; const k = tokenKeys({ WAITLIST_TOKEN_KEY: cur, WAITLIST_TOKEN_KEY_VERSION: "2", ...extra }, (code) => seen.push(code)); return { k, seen }; };
  for (const extra of [
    { WAITLIST_TOKEN_KEY_PREV: secret, WAITLIST_TOKEN_KEY_PREV_VERSION: "1" },            // bad base64
    { WAITLIST_TOKEN_KEY_PREV: Buffer.alloc(16).toString("base64"), WAITLIST_TOKEN_KEY_PREV_VERSION: "1" }, // too short
    { WAITLIST_TOKEN_KEY_PREV: prev },                                                     // key with no version
    { WAITLIST_TOKEN_KEY_PREV: prev, WAITLIST_TOKEN_KEY_PREV_VERSION: "0" },               // bad version
    { WAITLIST_TOKEN_KEY_PREV_VERSION: "1" },                                              // version with no key
    { WAITLIST_TOKEN_KEY_PREV: prev, WAITLIST_TOKEN_KEY_PREV_VERSION: "2" },               // same version as the current key
  ]) {
    const { k, seen } = run(extra);
    assert.ok(k, "current key still works");
    assert.equal(k.slots.size, 1, "the previous slot is not set (fail closed)");
    assert.deepEqual(seen, ["prev_token_key_invalid"], JSON.stringify(Object.keys(extra)));
    for (const v of Object.values(extra)) assert.ok(!seen.join().includes(String(v)), "no value in the code");
  }
  assert.deepEqual(run({ WAITLIST_TOKEN_KEY_PREV: prev, WAITLIST_TOKEN_KEY_PREV_VERSION: "1" }).seen, [], "valid previous key: no warning");
  assert.equal(run({ WAITLIST_TOKEN_KEY_PREV: prev, WAITLIST_TOKEN_KEY_PREV_VERSION: "1" }).k.slots.size, 2);
  assert.deepEqual(run({}).seen, [], "no previous key: no warning");
  assert.equal(tokenKeys({ WAITLIST_TOKEN_KEY: undefined, WAITLIST_TOKEN_KEY_PREV: secret }, () => assert.fail("no log when the current key is missing")), null);
});

// Natalia O-4 / Elena SF-4: release guard for "[SLOT" placeholder copy (scripts/check-no-slot-placeholders.mjs).
// Wiring: runs inside "prebuild" only for production builds (VERCEL_ENV=production) and is the "npm run check:release" step.
test("SF-4 / O-4: the placeholder guard fails a release run when [SLOT is left, passes when clean, and is advisory otherwise", async () => {
  const os = await import("node:os"); const path = await import("node:path");
  const script = new URL("../scripts/check-no-slot-placeholders.mjs", import.meta.url).pathname;
  const mk = (files) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slot check "));
    for (const [f, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), body); }
    return dir;
  };
  const run = (dir, args = [], env = {}) => spawnSync(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, SLOT_CHECK_ROOT: dir, ...env }, encoding: "utf8" });
  const dirty = mk({ "lib/waitlist-email.ts": "export const A = \"[SLOT RG-4: x]\";\n", "lib/x.test.mjs": "[SLOT in a test is not scanned" });
  const clean = mk({ "lib/waitlist-email.ts": "export const A = \"approved copy\";\n", "content/a.md": "text [link](u)\n" });
  try {
    const bad = run(dirty, ["--release"]);
    assert.equal(bad.status, 1); assert.match(bad.stderr, /lib\/waitlist-email\.ts:1/); assert.ok(!bad.stderr.includes("RG-4: x"), "prints file:line, not the line");
    assert.equal(run(dirty, [], { VERCEL_ENV: "production" }).status, 1, "production build is blocked");
    assert.equal(run(dirty, [], { WAITLIST_CHECK_SLOTS: "1" }).status, 1);
    const advisory = run(dirty, [], { VERCEL_ENV: "preview" });
    assert.equal(advisory.status, 0); assert.match(advisory.stdout, /1 placeholder\(s\) remain; not enforced/);
    assert.equal(run(clean, ["--release"]).status, 0);
  } finally { fs.rmSync(dirty, { recursive: true, force: true }); fs.rmSync(clean, { recursive: true, force: true }); }
  const pkg = JSON.parse(read("../package.json"));
  assert.match(pkg.scripts.prebuild, /check-no-slot-placeholders\.mjs/); assert.match(pkg.scripts["check:release"], /check-no-slot-placeholders\.mjs --release/);
});

// Elena SF-5 (fixes2): the US-only line (Julieta r15-US line 59, a91124c4..., Part 1 C Terms) must NOT be in the form, the
// waitlist notice or the consent record (plan r3.5 RG-5, BR-US-1, AC-28: no change to the form or the consent record).
// AC-28 itself is checked against forge-app /terms in PR-3, not here. This guard asserts the removal.
test("SF-5: the US-only line is absent from the form, the waitlist notice and the form copy", () => {
  const md = read("../content/notices/waitlist-notice-v1.md");
  const site = read("../content/site.ts");
  const form = read("../components/waitlist-form.tsx");
  for (const [name, text] of [["notice md", md], ["site.ts", site], ["waitlist-form.tsx", form]]) {
    assert.ok(!text.includes("offered only in the United States"), name + " must not carry the US-only line");
    assert.ok(!text.includes("serviceArea"), name + " has no serviceArea");
  }
});
