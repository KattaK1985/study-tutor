import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { AppError, b64, browserKey, bytes, cookie, createSiteSession, getCookie } from "./oauth.mjs";

const lifetime = 180;
const clock = () => Math.floor(Date.now() / 1000);
const challengeName = "__Host-st-passkey";
const setupCookie = "__Host-st-passkey-setup";
const setupLifetime = 600;
const expired = () => new AppError(400, "This passkey request expired. Please try again.");
const algorithms = [-7, -257];

export async function registrationOptions(rpID, owner, subject) {
  return generateRegistrationOptions({
    rpName: "Study Tutor", rpID, userName: owner,
    userID: new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(subject))),
    attestationType: "none", timeout: 120000, supportedAlgorithmIDs: algorithms,
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
}

export async function passkey(request, env, owner, session, flow, step, response, headers) {
  if (!env.DB) throw new AppError(503, "Passkeys are temporarily unavailable.");
  if (flow === "setup") return setup(request, env, owner, step, response, headers);
  const enrolling = flow === "register";
  const sessionKey = enrolling ? await browserKey(request) : "";
  if (enrolling && (!sessionKey || session?.owner !== owner || !session.subject ||
    (env.OWNER_GOOGLE_SUB && session.subject !== env.OWNER_GOOGLE_SUB))) {
    throw new AppError(403, "Sign in to your workspace before setting up a passkey.");
  }
  const rpID = new URL(env.APP_ORIGIN).hostname;
  if (step === "start") {
    const options = enrolling
      ? await registrationOptions(rpID, owner, session.subject)
      : await generateAuthenticationOptions({ rpID, timeout: 120000, userVerification: "required" });
    await env.DB.batch([
      env.DB.prepare("DELETE FROM passkey_challenges WHERE expires<=?").bind(clock()),
      env.DB.prepare("INSERT INTO passkey_challenges VALUES (?, ?, ?, ?, ?)").bind(options.challenge, owner, flow, sessionKey, clock() + lifetime),
    ]);
    return Response.json({ options }, { headers: { ...headers, "set-cookie": cookie(challengeName, options.challenge, lifetime) } });
  }

  const challenge = getCookie(request, challengeName);
  if (!challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || typeof response?.id !== "string") throw expired();
  const used = await env.DB.prepare("DELETE FROM passkey_challenges WHERE challenge=? AND owner=? AND flow=? AND session_key=? AND expires>? RETURNING challenge")
    .bind(challenge, owner, flow, sessionKey, clock()).first();
  if (!used) throw expired();
  const checks = { response, expectedChallenge: challenge, expectedOrigin: env.APP_ORIGIN, expectedRPID: rpID, requireUserVerification: true };
  const responseHeaders = new Headers(headers);
  responseHeaders.append("set-cookie", cookie(challengeName, "", 0));

  if (enrolling) {
    const result = await verifyRegistrationResponse({ ...checks, supportedAlgorithmIDs: algorithms }).catch(() => null);
    if (!result?.verified) throw new AppError(400, "The device could not verify this passkey.");
    const { credential } = result.registrationInfo;
    const saved = await env.DB.prepare("INSERT OR IGNORE INTO passkeys VALUES (?, ?, ?, ?, ?)")
      .bind(credential.id, owner, session.subject, b64(credential.publicKey), credential.counter).run();
    if (!saved.meta.changes) throw new AppError(409, "This passkey is already registered.");
    return Response.json({ ok: true }, { headers: responseHeaders });
  }

  const subject = await verifyOwnerAssertion(env, owner, checks);
  responseHeaders.append("set-cookie", await createSiteSession(request, env, owner, subject));
  return Response.json({ ok: true }, { headers: responseHeaders });
}

export async function verifyOwnerAssertion(env, owner, checks) {
  const key = await env.DB.prepare("SELECT id, subject, public_key, counter FROM passkeys WHERE id=? AND owner=?")
    .bind(checks.response.id, owner).first();
  const denied = () => new AppError(403, "Could not sign in with that passkey. You can still sign in with Google.");
  if (!key || (env.OWNER_GOOGLE_SUB && key.subject !== env.OWNER_GOOGLE_SUB)) throw denied();
  const credential = { id: key.id, publicKey: bytes(key.public_key), counter: key.counter };
  const result = await verifyAuthenticationResponse({ ...checks, credential }).catch(() => null);
  if (!result?.verified) throw denied();
  const updated = await env.DB.prepare("UPDATE passkeys SET counter=? WHERE id=? AND owner=? AND counter=?")
    .bind(result.authenticationInfo.newCounter, key.id, owner, key.counter).run();
  if (!updated.meta.changes) throw expired();
  return key.subject;
}

async function setup(request, env, owner, step, response, headers) {
  const db = env.DB;
  const subject = env.OWNER_GOOGLE_SUB || "local-passkey-owner";
  const rpID = new URL(env.APP_ORIGIN).hostname;
  if (await db.prepare("SELECT 1 FROM passkeys WHERE owner=? LIMIT 1").bind(owner).first()) {
    throw new AppError(409, "A passkey is already registered. Use it to sign in.");
  }
  if (step === "start") {
    const options = await registrationOptions(rpID, owner, subject);
    const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
    await db.batch([
      db.prepare("DELETE FROM passkey_setup_requests WHERE expires<=? OR (challenge=? AND owner=?)")
        .bind(clock(), getCookie(request, setupCookie) ?? "", owner),
      db.prepare("INSERT INTO passkey_setup_requests (code, challenge, owner, expires) VALUES (?, ?, ?, ?)")
        .bind(code, options.challenge, owner, clock() + setupLifetime),
    ]);
    return Response.json({ code, options }, { headers: { ...headers, "set-cookie": cookie(setupCookie, options.challenge, setupLifetime) } });
  }
  const challenge = getCookie(request, setupCookie);
  if (!challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw expired();
  const pending = await db.prepare("SELECT approved FROM passkey_setup_requests WHERE challenge=? AND owner=? AND expires>?")
    .bind(challenge, owner, clock()).first();
  if (!pending) throw expired();
  if (!pending.approved) throw new AppError(409, "Setup is waiting for approval.");
  if (step === "ready") return Response.json({ ok: true }, { headers });

  const verified = await verifyRegistrationResponse({
    response, expectedChallenge: challenge, expectedOrigin: env.APP_ORIGIN, expectedRPID: rpID,
    supportedAlgorithmIDs: algorithms, requireUserVerification: true,
  }).catch(() => null);
  if (!verified?.verified) throw new AppError(400, "The device could not verify this passkey.");
  const { credential } = verified.registrationInfo;
  const [saved] = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO passkeys
      SELECT ?, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM passkey_setup_requests WHERE challenge=? AND owner=? AND approved=1 AND expires>?)
      AND NOT EXISTS (SELECT 1 FROM passkeys WHERE owner=?)`)
      .bind(credential.id, owner, subject, b64(credential.publicKey), credential.counter, challenge, owner, clock(), owner),
    db.prepare("DELETE FROM passkey_setup_requests WHERE challenge=? AND owner=?").bind(challenge, owner),
  ]);
  if (!saved.meta.changes) throw expired();
  const responseHeaders = new Headers(headers);
  responseHeaders.append("set-cookie", cookie(setupCookie, "", 0));
  responseHeaders.append("set-cookie", await createSiteSession(request, env, owner, subject));
  return Response.json({ ok: true }, { headers: responseHeaders });
}
