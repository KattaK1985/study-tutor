import { spawn } from "node:child_process";
import { createHash, createPublicKey, createVerify, randomBytes, randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AppError } from "../src/oauth.mjs";

const issuer = "https://auth.openai.com";
const api = "https://api.openai.com/v1";
const scope = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const random = () => randomBytes(32).toString("base64url");
export const hash = value => createHash("sha256").update(value).digest("base64url");
const permitted = value => typeof value === "string" &&
  ["resource.invoke", "chatgpt.tokens.use.direct"].every(item => value.split(/\s+/).includes(item));

async function readOptional(path, encoding) {
  try { return await readFile(path, encoding); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

export function protectWindows(input, decrypt = false) {
  const operation = decrypt ? "Unprotect" : "Protect";
  const script = '$ErrorActionPreference = "Stop"; Add-Type -AssemblyName System.Security; ' +
    '$data = [Convert]::FromBase64String([Console]::In.ReadToEnd()); ' +
    '$result = [Security.Cryptography.ProtectedData]::' + operation +
    '($data, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser); ' +
    '[Console]::Out.Write([Convert]::ToBase64String($result));';
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
    child.once("error", () => reject(new Error("Windows credential protection is unavailable.")));
    child.once("close", code => code === 0 && output ? resolve(Buffer.from(output, "base64")) :
      reject(new Error("Windows could not protect or read the ChatGPT credentials.")));
    child.stdin.on("error", () => {});
    child.stdin.end(Buffer.from(input).toString("base64"));
  });
}

async function verifiedIdentity(token, clientId, nonce, request) {
  try {
    if (typeof token !== "string" || token.length > 30000) throw new Error();
    const parts = token.split(".");
    if (parts.length !== 3) throw new Error();
    const parse = part => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    const header = parse(parts[0]);
    const claims = parse(parts[1]);
    if (header.alg !== "RS256" || !header.kid) throw new Error();
    const res = await request(issuer + "/.well-known/jwks.json");
    if (!res.ok) throw new Error();
    const jwk = (await res.json()).keys.find(key => key.kid === header.kid && key.kty === "RSA" && (!key.use || key.use === "sig"));
    if (!jwk || !createVerify("RSA-SHA256").update(parts.slice(0, 2).join(".")).verify(createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(parts[2], "base64url"))) throw new Error();
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== issuer || !audience.includes(clientId) || (audience.length > 1 && claims.azp !== clientId) ||
        claims.nonce !== nonce || !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now() ||
        typeof claims.sub !== "string" || !claims.sub) throw new Error();
    return claims;
  } catch {
    throw new AppError(502, "Study Tutor could not verify the ChatGPT sign-in. Start sign-in again.");
  }
}

async function completedResponse(response) {
  if (!response.ok) return response;
  // The plan endpoint can return a valid event stream without a Content-Type header.
  const contentType = response.headers.get("content-type");
  if ((contentType && !contentType.toLowerCase().includes("text/event-stream")) || !response.body) {
    throw new AppError(502, "OpenAI returned an unexpected response to the local app.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let output = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop();
      if (done && buffer) frames.push(buffer);
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
        if (!data || data === "[DONE]") continue;
        const event = JSON.parse(data);
        if (event.type === "response.output_text.delta") output += event.delta;
        if (event.type === "response.completed") {
          return Response.json(event.response?.output?.length ? event.response : { output: [{ content: [{ type: "output_text", text: output }] }] });
        }
        if (["response.failed", "response.incomplete", "error"].includes(event.type)) {
          const code = event.response?.error?.code ?? event.code;
          if (["subscription_sharing_usage_limit_exceeded", "subscription_sharing_usage_unavailable"].includes(code)) {
            throw new AppError(429, "ChatGPT plan usage is unavailable or has reached its limit. Check ChatGPT Settings → Usage.");
          }
          throw new AppError(502, "ChatGPT could not complete the Viva response. Try again or choose another model.");
        }
      }
      if (done || buffer.length > 2_000_000 || output.length > 100_000) break;
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(502, "The ChatGPT response was interrupted. Try again.");
  } finally { await reader.cancel().catch(() => {}); }
  throw new AppError(502, "The ChatGPT response ended before completion. Try again.");
}

export async function createChatGPTAuth({ root, origin, fetcher = fetch, protector = process.platform === "win32" ? protectWindows : null }) {
  const hostPath = join(root, "host-id");
  let hostId = (await readOptional(hostPath, "utf8"))?.trim();
  if (!hostId) {
    try { await writeFile(hostPath, "urn:uuid:" + randomUUID(), { flag: "wx", mode: 0o600 }); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    hostId = (await readFile(hostPath, "utf8")).trim();
  }
  const file = join(root, "chatgpt-session.protected");
  const encrypted = protector && await readOptional(file);
  let session = encrypted ? JSON.parse((await protector(encrypted, true)).toString("utf8")) : null;
  let pending;
  let refreshing;
  let signingOut = false;
  const callback = origin + "/chatgpt/callback";
  const request = (url, options = {}) => fetcher(url, {
    ...options, redirect: "error", signal: AbortSignal.timeout(90_000),
  }).catch(() => { throw new AppError(502, "This computer could not reach OpenAI. Check the connection and try again."); });
  async function save(next) {
    if (protector) {
      const temporary = file + ".tmp";
      await writeFile(temporary, await protector(Buffer.from(JSON.stringify(next))), { mode: 0o600 });
      await rename(temporary, file);
    }
    session = next;
  }
  async function exchange(parameters) {
    const res = await request(issuer + "/api/accounts/oauth/token", {
      method: "POST", body: new URLSearchParams({ ...parameters, resource: api }),
    });
    const token = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (token.error === "invalid_grant") throw new AppError(401, "ChatGPT authorization expired. Sign in again.");
      throw new AppError(502, "OpenAI could not complete the ChatGPT sign-in. Try again.");
    }
    if (typeof token.access_token !== "string" || !token.access_token ||
        !Number.isFinite(Number(token.expires_in)) || Number(token.expires_in) <= 0) {
      throw new AppError(502, "OpenAI did not return a usable ChatGPT connection.");
    }
    return token;
  }
  function sessionTokens(token, previous) {
    return { access: token.access_token, refresh: token.refresh_token ?? previous?.refresh,
      expires: Date.now() + Number(token.expires_in) * 1000, scope: token.scope ?? previous?.scope ?? "" };
  }
  async function access() {
    if (signingOut) throw new AppError(401, "The ChatGPT connection is signing out.");
    if (!session?.access || !permitted(session.scope)) throw new AppError(401, "Sign in and allow Study Tutor to use your ChatGPT plan.");
    if (session.expires > Date.now() + 60_000) return session.access;
    if (!session.refresh) throw new AppError(401, "ChatGPT authorization expired. Sign in again.");
    refreshing ??= (async () => {
      const previous = session;
      try {
        const token = await exchange({ grant_type: "refresh_token", client_id: previous.clientId, refresh_token: previous.refresh });
        await save({ ...previous, ...sessionTokens(token, previous) });
      } catch (error) {
        if (error.status === 401) await save({ ...previous, access: null, refresh: null, expires: 0, scope: "" });
        throw error;
      }
    })().finally(() => { refreshing = null; });
    await refreshing;
    if (!permitted(session.scope)) throw new AppError(401, "Allow Study Tutor to use your ChatGPT plan again.");
    return session.access;
  }
  return {
    get signedIn() { return Boolean(session?.access && permitted(session.scope)); },
    owner(browser) { return browser && session?.browser === hash(browser) ? { id: session.subject, email: session.email } : null; },
    start() {
      if (refreshing || signingOut) throw new AppError(409, "Wait for the current ChatGPT connection check.");
      pending = { state: random(), nonce: random(), verifier: random(), browser: random(),
        clientId: session?.clientId, subject: session?.subject, expires: Date.now() + 600_000 };
      const target = new URL(issuer + "/api/accounts/authorize");
      target.search = new URLSearchParams({ client_id: pending.clientId ?? "dynamic_agent_client",
        ...(!pending.clientId ? { agent_name_hint: "Study Tutor" } : {}), ext_agent_host_id: hostId,
        response_type: "code", redirect_uri: callback, scope, resource: api, state: pending.state, nonce: pending.nonce,
        code_challenge_method: "S256", code_challenge: hash(pending.verifier) });
      return { destination: target.href, browser: pending.browser };
    },
    async finish(query, browser) {
      const attempt = pending;
      if (!attempt || !browser || browser !== attempt.browser || query.get("state") !== attempt.state || attempt.expires < Date.now()) {
        throw new AppError(400, "The ChatGPT sign-in expired or opened in another browser. Start again.");
      }
      pending = null;
      if (query.has("error")) throw new AppError(403, "ChatGPT sign-in or plan access was declined or unavailable.");
      const clientId = query.get("client_id") || attempt.clientId;
      const code = query.get("code");
      if (!/^oaiapp_[A-Za-z0-9_-]+$/.test(clientId ?? "") || !code || (attempt.clientId && clientId !== attempt.clientId)) {
        throw new AppError(400, "OpenAI did not complete the Study Tutor registration. Start sign-in again.");
      }
      const token = await exchange({ grant_type: "authorization_code", client_id: clientId, code,
        code_verifier: attempt.verifier, redirect_uri: callback });
      const identity = await verifiedIdentity(token.id_token, clientId, attempt.nonce, request);
      if (attempt.subject && identity.sub !== attempt.subject) throw new AppError(403, "Sign in with the ChatGPT account registered in this copy of Study Tutor.");
      if (!permitted(token.scope)) throw new AppError(403, "ChatGPT did not grant plan usage. Check plan eligibility and allow usage when signing in.");
      if (signingOut) throw new AppError(409, "Sign-in paused during sign-out. Start sign-in again.");
      await refreshing?.catch(() => {});
      const browserToken = random();
      await save({ clientId, subject: identity.sub, email: identity.email ?? "", browser: hash(browserToken), ...sessionTokens(token) });
      return browserToken;
    },
    async signOut() {
      signingOut = true;
      pending = null;
      try {
        await refreshing?.catch(() => {});
        const previous = session;
        if (!previous) return true;
        let revoked = !previous.refresh;
        if (previous.refresh) {
          try {
            const discovery = await request(issuer + "/.well-known/openid-configuration");
            const endpoint = new URL((await discovery.json()).revocation_endpoint);
            if (discovery.ok && endpoint.origin === issuer) {
              const result = await request(endpoint, { method: "POST", body: new URLSearchParams({
                token: previous.refresh, token_type_hint: "refresh_token", client_id: previous.clientId,
              }) });
              revoked = result.ok;
            }
          } catch { /* Local sign-out remains available if OpenAI cannot confirm revocation. */ }
        }
        await save({ clientId: previous.clientId, subject: previous.subject, email: previous.email });
        return revoked;
      } finally { signingOut = false; }
    },
    async models() {
      const res = await request(api + "/models", { headers: { authorization: "Bearer " + await access() } });
      if (res.status === 401) throw new AppError(401, "ChatGPT authorization is no longer valid. Sign in again.");
      if (!res.ok) throw new AppError(502, "Could not load models available to your ChatGPT plan.");
      const catalog = (await res.json()).models ?? [];
      return catalog.filter(item => item.visibility === "list" && typeof item.slug === "string")
        .map(item => ({ id: item.slug, title: item.display_name ?? item.slug }));
    },
    async respond(payload) {
      const { max_output_tokens, ...accepted } = payload;
      const res = await request(api + "/responses", { method: "POST",
        headers: { authorization: "Bearer " + await access(), "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ ...accepted, store: false, stream: true }) });
      if (res.status === 401) throw new AppError(401, "ChatGPT authorization is no longer valid. Sign in again.");
      return completedResponse(res);
    },
  };
}
