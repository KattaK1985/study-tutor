import QRCode from "qrcode/lib/browser.js";
import { generateAuthenticationOptions, verifyRegistrationResponse } from "@simplewebauthn/server";
import { AppError, b64, cookie, createSiteSession, getCookie } from "./oauth.mjs";
import { registrationOptions, verifyOwnerAssertion } from "./passkey.mjs";

const claimCookie = "__Host-st-phone-claim";
const lifetime = 180;
const clock = () => Math.floor(Date.now() / 1000);
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const expired = () => new AppError(410, "This QR code expired or was already used. Generate a new one.");

export async function phoneSignIn(request, env, owner, action, data, headers) {
  if (!env.DB) throw new AppError(503, "Phone sign-in is unavailable.");
  const db = env.DB;
  const reply = (value, status = 200, extra = headers) => Response.json(value, { status, headers: extra });
  if (action === "start") {
    const token = random(), claim = random();
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
    const url = new URL("/auth/phone", env.APP_ORIGIN);
    url.hash = token;
    const image = "data:image/svg+xml;base64," + btoa(await QRCode.toString(url.href, { type: "svg", errorCorrectionLevel: "M", margin: 4 }));
    const first = !await db.prepare("SELECT 1 FROM passkeys WHERE owner=? LIMIT 1").bind(owner).first();
    await db.batch([
      db.prepare("DELETE FROM phone_signins WHERE expires<=? OR claim=?").bind(clock(), getCookie(request, claimCookie) ?? ""),
      db.prepare("INSERT INTO phone_signins (token, claim, owner, code, expires) VALUES (?, ?, ?, ?, ?)").bind(token, claim, owner, code, clock() + lifetime),
    ]);
    return reply({ token, code, image, seconds: lifetime, first }, 200, { ...headers, "set-cookie": cookie(claimCookie, claim, lifetime) });
  }
  const { token, code, response } = data ?? {};
  if (typeof token !== "string" || !tokenPattern.test(token)) throw expired();
  if (action === "claim") {
    const claim = getCookie(request, claimCookie);
    if (!claim || !tokenPattern.test(claim)) throw expired();
    const entry = await db.prepare("DELETE FROM phone_signins WHERE token=? AND claim=? AND owner=? AND expires>? AND subject IS NOT NULL RETURNING subject")
      .bind(token, claim, owner, clock()).first();
    if (!entry) {
      if (!await db.prepare("SELECT 1 FROM phone_signins WHERE token=? AND claim=? AND owner=? AND expires>?")
        .bind(token, claim, owner, clock()).first()) throw expired();
      return reply({ pending: true }, 202);
    }
    const responseHeaders = new Headers(headers);
    responseHeaders.append("set-cookie", cookie(claimCookie, "", 0));
    responseHeaders.append("set-cookie", await createSiteSession(request, env, owner, entry.subject));
    return reply({ ok: true }, 200, responseHeaders);
  }
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) throw new AppError(400, "Enter the six digits shown on the computer.");
  const rpID = new URL(env.APP_ORIGIN).hostname;
  if (action === "options") {
    const row = await db.prepare("UPDATE phone_signins SET attempts=attempts+1 WHERE token=? AND owner=? AND expires>? AND subject IS NULL AND attempts<10 RETURNING code, allow_enroll")
      .bind(token, owner, clock()).first();
    if (!row) throw expired();
    if (row.code !== code) throw new AppError(403, "The code does not match the one on the computer.");
    const first = !await db.prepare("SELECT 1 FROM passkeys WHERE owner=? LIMIT 1").bind(owner).first();
    if (first && !row.allow_enroll) throw new AppError(409, "First passkey setup is waiting for approval. Keep the computer screen open.");
    const options = first
      ? await registrationOptions(rpID, owner, env.OWNER_GOOGLE_SUB || "local-passkey-owner")
      : await generateAuthenticationOptions({ rpID, timeout: 120000, userVerification: "required" });
    await db.prepare("UPDATE phone_signins SET challenge=?, ceremony=? WHERE token=? AND owner=? AND subject IS NULL AND expires>?")
      .bind(options.challenge, first ? "register" : "login", token, owner, clock()).run();
    return reply({ options, register: first });
  }
  if (typeof response?.id !== "string") throw new AppError(400, "A device passkey response is required.");
  const row = await db.prepare("SELECT challenge, ceremony, allow_enroll FROM phone_signins WHERE token=? AND owner=? AND code=? AND expires>? AND subject IS NULL AND challenge IS NOT NULL")
    .bind(token, owner, code, clock()).first();
  if (!row) throw expired();
  const consumed = await db.prepare("UPDATE phone_signins SET challenge=NULL WHERE token=? AND owner=? AND challenge=? AND subject IS NULL AND expires>?")
    .bind(token, owner, row.challenge, clock()).run();
  if (!consumed.meta.changes) throw expired();
  const checks = { response, expectedChallenge: row.challenge, expectedOrigin: env.APP_ORIGIN, expectedRPID: rpID, requireUserVerification: true };
  if (row.ceremony === "register") {
    if (!row.allow_enroll) throw expired();
    const result = await verifyRegistrationResponse({ ...checks, supportedAlgorithmIDs: [-7, -257] }).catch(() => null);
    if (!result?.verified) throw new AppError(400, "The device could not verify this passkey.");
    const { credential } = result.registrationInfo;
    const subject = env.OWNER_GOOGLE_SUB || "local-passkey-owner";
    const saved = await db.prepare(`INSERT OR IGNORE INTO passkeys SELECT ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM phone_signins WHERE token=? AND owner=? AND allow_enroll=1 AND expires>? AND subject IS NULL)
        AND NOT EXISTS (SELECT 1 FROM passkeys WHERE owner=?)`)
      .bind(credential.id, owner, subject, b64(credential.publicKey), credential.counter, token, owner, clock(), owner).run();
    if (!saved.meta.changes) throw expired();
    await db.prepare("UPDATE phone_signins SET subject=? WHERE token=? AND owner=? AND expires>? AND subject IS NULL")
      .bind(subject, token, owner, clock()).run();
  } else {
    const subject = await verifyOwnerAssertion(env, owner, checks);
    const approved = await db.prepare("UPDATE phone_signins SET subject=? WHERE token=? AND owner=? AND expires>? AND subject IS NULL")
      .bind(subject, token, owner, clock()).run();
    if (!approved.meta.changes) throw expired();
  }
  return reply({ ok: true });
}
