const providers = {
  microsoft: {
    authorize: "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
    profile: "https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName",
    scope: "https://graph.microsoft.com/Notes.Read https://graph.microsoft.com/User.Read offline_access",
  },
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    profile: "https://openidconnect.googleapis.com/v1/userinfo",
    scope: "openid email https://www.googleapis.com/auth/drive.file",
  },
};
const encode = new TextEncoder();
const decode = new TextDecoder();
export const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
export const bytes = (text) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
export function uniformRandomInt(limit) {
  const range = 2 ** 32;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > range) throw new RangeError("Invalid random integer limit.");
  const bucketSize = Math.floor(range / limit);
  const ceiling = bucketSize * limit;
  const draw = new Uint32Array(1);
  // Discard the incomplete bucket so every result has the same probability.
  do { crypto.getRandomValues(draw); } while (draw[0] >= ceiling);
  return Math.floor(draw[0] / bucketSize);
}

const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const now = () => Math.floor(Date.now() / 1000);
export const cookie = (name, value, seconds) => name + "=" + value + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + seconds;
export const getCookie = (request, name) => (request.headers.get("cookie") ?? "").split(";").map((part) => part.trim()).find((part) => part.startsWith(name + "="))?.slice(name.length + 1);

export class AppError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function key(env) {
  const raw = bytes(env.SESSION_KEY ?? "");
  if (raw.length !== 32) throw new AppError(503, "Session encryption is not configured.");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(env, value, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encode.encode(context) }, await key(env), encode.encode(JSON.stringify(value)));
  return b64(iv) + "." + b64(new Uint8Array(cipher));
}

export async function unseal(env, value, context) {
  if (!value) return null;
  try {
    const [iv, cipher] = value.split(".");
    return JSON.parse(decode.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(iv), additionalData: encode.encode(context) }, await key(env), bytes(cipher))));
  } catch { return null; }
}

export const browserId = (request) => getCookie(request, "__Host-st-browser");
const hash = async (value) => b64(new Uint8Array(await crypto.subtle.digest("SHA-256", encode.encode(value))));
export const browserKey = async (request) => {
  const browser = browserId(request);
  return browser && /^[A-Za-z0-9_-]{43}$/.test(browser) ? hash(browser) : null;
};
const stateName = (provider) => "__Host-st-" + provider;
const redirectResponse = (url, cookies = []) => {
  const headers = new Headers({ location: url, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  for (const entry of cookies) headers.append("set-cookie", entry);
  return new Response(null, { status: 303, headers });
};

function providerCredentials(env, provider) {
  const prefix = provider === "microsoft" ? "MICROSOFT" : "GOOGLE";
  const dedicatedDrive = provider === "google" && (env.GOOGLE_DRIVE_CLIENT_ID || env.GOOGLE_DRIVE_CLIENT_SECRET);
  const clientPrefix = dedicatedDrive ? "GOOGLE_DRIVE" : prefix;
  return {
    clientId: env[clientPrefix + "_CLIENT_ID"],
    clientSecret: env[clientPrefix + "_CLIENT_SECRET"],
    expected: (provider === "login" ? env.OWNER_EMAIL : env[prefix + "_ACCOUNT"])?.trim().toLowerCase(),
  };
}

const rememberedContext = (owner, provider, clientId, expected) => JSON.stringify(["provider grant", owner, provider, clientId, expected]);
const validToken = (token) => Boolean(token?.access_token && typeof token.access_token === "string" && Number(token.expires_in) > 0 && Number.isFinite(Number(token.expires_in)));
const accessExpiry = (token) => now() + Math.min(3300, Number(token.expires_in));
const tokenRequest = (url, fields) => fetch(url, {
  method: "POST", redirect: "manual", body: new URLSearchParams(fields).toString(),
  headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
});

export async function connection(request, env, owner, provider, statusOnly = false) {
  const browser = await browserKey(request);
  if (!browser || !env.DB) return null;
  const { clientId, clientSecret, expected } = providerCredentials(env, provider);
  if (clientId && clientSecret && expected) {
    const read = () => env.DB.prepare("SELECT ciphertext, expires FROM remembered_connections WHERE owner=? AND provider=?")
      .bind(owner, provider).first();
    const entry = await read();
    const context = rememberedContext(owner, provider, clientId, expected);
    const saved = await unseal(env, entry?.ciphertext, context);
    if (saved?.refresh) {
      if (statusOnly || entry.expires > now() + 30) return { token: saved.token, remembered: true };
      let response, token;
      try {
        response = await tokenRequest(providers[provider].token, {
          grant_type: "refresh_token", client_id: clientId, client_secret: clientSecret, refresh_token: saved.refresh,
        });
        token = await response.json();
      } catch { throw new AppError(502, "Could not renew the provider connection. Try again shortly."); }

      if (!response.ok && token?.error === "invalid_grant") {
        const result = await env.DB.prepare("DELETE FROM remembered_connections WHERE owner=? AND provider=? AND ciphertext=?")
          .bind(owner, provider, entry.ciphertext).run();
        if (result.meta.changes) return null;
      } else {
        if (!response.ok || !validToken(token)) throw new AppError(502, "Could not renew the provider connection. Try again shortly.");
        const ciphertext = await seal(env, { token: token.access_token, refresh: token.refresh_token || saved.refresh }, context);
        const result = await env.DB.prepare("UPDATE remembered_connections SET ciphertext=?, expires=? WHERE owner=? AND provider=? AND ciphertext=?")
          .bind(ciphertext, accessExpiry(token), owner, provider, entry.ciphertext).run();
        if (result.meta.changes) return { token: token.access_token, remembered: true };
      }
      const current = await read();
      const replacement = await unseal(env, current?.ciphertext, context);
      return replacement?.token && current.expires > now() ? { token: replacement.token, remembered: true } : null;
    }
  }
  const row = await env.DB.prepare("SELECT ciphertext FROM connections WHERE owner=? AND browser=? AND provider=? AND expires>?").bind(owner, browser, provider, now()).first();
  return unseal(env, row?.ciphertext, [owner, browser, provider].join("|"));
}

async function googleIdentity(token, clientId, nonce) {
  if (typeof token !== "string" || token.length > 15000) return null;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [header, claims, signature] = parts;
    const { kid, alg } = JSON.parse(decode.decode(bytes(header)));
    if (!kid || alg !== "RS256") return null;
    const response = await fetch("https://www.googleapis.com/oauth2/v3/certs", { redirect: "manual" });
    if (!response.ok) throw new AppError(502, "Google’s identity keys returned HTTP " + response.status + ".");
    const jwk = (await response.json()).keys.find((item) => item.kid === kid && item.alg === alg);
    if (!jwk) return null;
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const publicKey = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]);
    if (!await crypto.subtle.verify(algorithm, publicKey, bytes(signature), encode.encode(header + "." + claims))) return null;
    const identity = JSON.parse(decode.decode(bytes(claims)));
    if (!["accounts.google.com", "https://accounts.google.com"].includes(identity.iss) ||
        identity.aud !== clientId || identity.nonce !== nonce || !Number.isFinite(identity.exp) ||
        identity.exp <= now() || identity.email_verified !== true ||
        typeof identity.email !== "string" || typeof identity.sub !== "string" || !identity.sub) return null;
    return identity;
  } catch (error) {
    if (error instanceof AppError) throw error;
    return null;
  }
}

export async function siteIdentity(request, env) {
  const browser = await browserKey(request);
  if (!browser || !env.DB) return null;
  return env.DB.prepare("SELECT owner, subject FROM site_sessions WHERE token_hash=? AND expires>?").bind(browser, now()).first();
}

export async function createSiteSession(request, env, owner, subject) {
  const renewed = random();
  const cutoff = now();
  const previous = await browserKey(request);
  try {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM site_sessions WHERE expires<=? OR token_hash=?").bind(cutoff, previous ?? ""),
      env.DB.prepare("INSERT INTO site_sessions VALUES (?, ?, ?, ?)").bind(await hash(renewed), owner, subject, cutoff + 3600),
    ]);
  } catch (error) {
    if (String(error?.message).includes("no such table: site_sessions")) throw new AppError(503, "The private session table has not been initialized.");
    throw new AppError(503, "Could not save the private sign-in session. Start sign-in again.");
  }
  return cookie("__Host-st-browser", renewed, 3600);
}

export async function siteSignOut(request, env, owner) {
  const browser = await browserKey(request);
  if (browser && env.DB) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM site_sessions WHERE token_hash=? AND owner=?").bind(browser, owner),
      env.DB.prepare("DELETE FROM connections WHERE owner=? AND browser=?").bind(owner, browser),
    ]);
  }
  return redirectResponse("/", [cookie("__Host-st-browser", "", 0)]);
}

export async function oauth(request, env, owner, provider, step) {
  const siteLogin = provider === "login";
  const google = provider === "google" || siteLogin;
  const details = providers[siteLogin ? "google" : provider];
  if (!details) throw new AppError(404, "Unknown connection.");
  const { clientId, clientSecret, expected } = providerCredentials(env, provider);
  if (!env.DB || !clientId || !clientSecret || !expected) throw new AppError(503, "This connection has not been configured.");
  const redirectUri = env.APP_ORIGIN + "/oauth/" + provider + "/callback";
  const context = owner + "|" + provider;
  if (step === "start") {
    const browser = browserId(request) ?? random();
    const state = random();
    const verifier = random();
    const nonce = siteLogin ? random() : null;
    const challenge = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", encode.encode(verifier))));
    const target = new URL(details.authorize);
    target.search = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, scope: siteLogin ? "openid email" : details.scope, response_type: "code",
      code_challenge: challenge, code_challenge_method: "S256", state, prompt: provider === "google" ? "consent select_account" : "select_account",
      ...(google ? { access_type: siteLogin ? "online" : "offline" } : {}),
      ...(nonce ? { nonce } : {}),
    });
    const pending = await seal(env, { state, verifier, browser, nonce, expires: now() + 600 }, context);
    return redirectResponse(target.href, [cookie("__Host-st-browser", browser, 3600), cookie(stateName(provider), pending, 600)]);
  }
  if (step !== "callback") throw new AppError(404, "Unknown connection action.");
  const browser = browserId(request);
  const pending = await unseal(env, getCookie(request, stateName(provider)), context);
  const params = new URL(request.url).searchParams;
  const code = params.get("code");
  if (!browser || !pending || pending.expires < now() || pending.browser !== browser || pending.state !== params.get("state") || !code) {
    throw new AppError(400, "Connection expired or was cancelled. Start again.");
  }
  const form = {
    grant_type: "authorization_code", client_id: clientId, client_secret: clientSecret,
    redirect_uri: redirectUri, code_verifier: pending.verifier, code,
  };
  let tokenResponse;
  try {
    tokenResponse = await tokenRequest(details.token, form);
  } catch { throw new AppError(502, "Could not reach the provider’s sign-in service. Start sign-in again."); }
  if (!tokenResponse.ok) throw new AppError(502, "The sign-in provider returned HTTP " + tokenResponse.status + ". Start sign-in again.");
  let token;
  try { token = await tokenResponse.json(); }
  catch { throw new AppError(502, "The provider returned an invalid sign-in response. Start sign-in again."); }
  if (siteLogin) {
    const identity = await googleIdentity(token.id_token, clientId, pending.nonce);
    if (!identity) throw new AppError(403, "Google’s identity could not be verified. Start sign-in again.");
    if (identity.email.toLowerCase() !== expected ||
        (env.OWNER_GOOGLE_SUB && identity.sub !== env.OWNER_GOOGLE_SUB)) {
      throw new AppError(403, "This Google account is not approved for Study Tutor.");
    }
    return redirectResponse("/", [cookie(stateName(provider), "", 0), await createSiteSession(request, env, expected, identity.sub)]);
  }
  if (!validToken(token)) throw new AppError(502, "The provider did not return a usable connection.");
  const profileResponse = await fetch(details.profile, { redirect: "manual", headers: { authorization: "Bearer " + token.access_token } });
  if (!profileResponse.ok) throw new AppError(502, "Could not verify the connected account.");
  const profile = await profileResponse.json();
  const allowed = provider === "google"
    ? profile.email_verified === true && profile.email?.toLowerCase() === expected
    : [profile.mail, profile.userPrincipalName].some((email) => email?.toLowerCase() === expected);
  if (!allowed) throw new AppError(403, "This provider account is not approved.");
  if (typeof token.refresh_token !== "string" || !token.refresh_token) {
    throw new AppError(422, "The provider did not grant remembered access. Reconnect and approve the requested permissions.");
  }
  const grantedScopes = typeof token.scope === "string" ? token.scope.split(/\s+/) : [];
  if (provider === "google" && !grantedScopes.includes("https://www.googleapis.com/auth/drive.file")) {
    throw new AppError(422, "Google did not grant file access. Reconnect and select the Drive permission.");
  }
  const remembered = await seal(env, { token: token.access_token, refresh: token.refresh_token }, rememberedContext(owner, provider, clientId, expected));
  await env.DB.batch([
    env.DB.prepare("INSERT INTO remembered_connections VALUES (?, ?, ?, ?) ON CONFLICT(owner, provider) DO UPDATE SET ciphertext=excluded.ciphertext, expires=excluded.expires")
      .bind(owner, provider, remembered, accessExpiry(token)),
    env.DB.prepare("DELETE FROM connections WHERE owner=? AND provider=?").bind(owner, provider),
  ]);
  return redirectResponse("/#library", [cookie(stateName(provider), "", 0), cookie("__Host-st-browser", browser, 3600)]);
}
