import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalStudy } from "./local-study.mjs";
import { protectWindows } from "./chatgpt-auth.mjs";

const origin = "http://127.0.0.1:8787";
const root = await mkdtemp(join(tmpdir(), "study-tutor-test-"));
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "sample", use: "sig" };
const supported = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const clientId = "oaiapp_fixture";
let nonce;
let refreshed = 0;
let calls = 0;
let failStream = false;
let missingStreamHeader = false;
const jwt = claims => {
  const parts = [{ alg: "RS256", kid: "sample" }, claims].map(part => Buffer.from(JSON.stringify(part)).toString("base64url"));
  const value = parts.join(".");
  return value + "." + createSign("RSA-SHA256").update(value).sign(privateKey).toString("base64url");
};
const fetcher = async (href, options) => {
  const url = new URL(href);
  switch (url.pathname) {
    case "/api/accounts/oauth/token": {
      assert.equal(options.body.get("client_id"), clientId);
      assert.equal(options.body.get("resource"), "https://api.openai.com/v1");
      if (options.body.get("grant_type") === "refresh_token") {
        refreshed++;
        return Response.json({ access_token: "renewed", refresh_token: "rotated", scope: supported, expires_in: 3600 });
      }
      assert.equal(options.body.get("redirect_uri"), origin + "/chatgpt/callback");
      assert.ok(options.body.get("code_verifier").length >= 43);
      return Response.json({ access_token: "first", refresh_token: "refresh", scope: supported, expires_in: 5,
        id_token: jwt({ iss: "https://auth.openai.com", aud: clientId, nonce, sub: "owner-local", email: "demo@example.test",
          exp: Math.floor(Date.now() / 1000) + 600 }) });
    }
    case "/.well-known/jwks.json": return Response.json({ keys: [jwk] });
    case "/v1/models":
      assert.equal(options.headers.authorization, "Bearer renewed");
      return Response.json({ models: [{ slug: "gpt-6.2-sol", display_name: "Test model", visibility: "list" }] });
    case "/v1/responses": {
      assert.equal(options.headers.authorization, "Bearer renewed");
      assert.equal(options.headers.accept, "text/event-stream");
      calls++;
      const request = JSON.parse(options.body);
      assert.equal(request.store, false);
      assert.equal(request.stream, true);
      assert.ok(!("max_output_tokens" in request));
      const result = request.text.format.name === "viva_question" ?
        { supported: true, question: "¿Qué característica cambia la penetración de luz?", hint: "Piensa en el grosor." } :
        { topic: "Luz", assessment: "demonstrated", feedback: "Explicación correcta.", evidence: "" };
      const event = "data: " + JSON.stringify({ type: "response.output_text.delta", delta: JSON.stringify(result) }) + "\n\n";
      const content = event + (failStream ? "" : 'data: {"type":"response.completed"}\n\n');
      return new Response(new TextEncoder().encode(content), {
        headers: missingStreamHeader ? {} : { "content-type": "text/event-stream" },
      });
    }
    case "/.well-known/openid-configuration":
      return Response.json({ revocation_endpoint: "https://auth.openai.com/oauth/revoke" });
    case "/oauth/revoke":
      assert.equal(options.body.get("token"), "rotated");
      return new Response(null, { status: 200 });
    default: throw new Error("Unexpected endpoint.");
  }
};
let cookie;
const protectedStore = async (value, decrypt) => decrypt ? Buffer.from(value).subarray(3) : Buffer.concat([Buffer.from("sim"), value]);
const databases = [];
try {
  const app = await createLocalStudy(origin, { root, fetcher, protector: protectedStore });
  databases.push(app);
  const send = (path, method = "GET", data, extra = {}) => {
    const headers = { ...extra, ...(cookie ? { cookie } : {}), ...(method === "POST" ? { origin } : {}) };
    if (data && typeof data !== "string") headers["content-type"] = "application/json";
    return app(new Request(origin + path, { method, headers, body: typeof data === "string" ? data : JSON.stringify(data) }));
  };
  assert.equal((await send("/api/review")).status, 401);
  assert.equal((await app(new Request(origin + "/api/local-signin", { method: "POST" }))).status, 403);
  const starting = await send("/api/local-signin", "POST", {});
  const destination = new URL((await starting.json()).destination);
  assert.equal(destination.hostname, "auth.openai.com");
  assert.equal(destination.searchParams.get("client_id"), "dynamic_agent_client");
  assert.equal(destination.searchParams.get("scope"), supported);
  nonce = destination.searchParams.get("nonce");
  const callback = "/chatgpt/callback?" + new URLSearchParams({
    client_id: clientId, state: destination.searchParams.get("state"), code: "sample",
  });
  assert.match((await send(callback)).headers.get("location"), /expired/);
  cookie = starting.headers.getSetCookie()[0].split(";")[0];
  const signedIn = await send(callback);
  assert.equal(signedIn.headers.get("location"), "/#library");
  assert.match((await send(callback)).headers.get("location"), /expired/);
  cookie = signedIn.headers.getSetCookie()[0].split(";")[0];
  assert.equal((await (await send("/api/status")).json()).connected, true);
  assert.equal((await (await send("/api/local-models")).json()).selected, "gpt-6.2-sol");
  assert.equal(refreshed, 1);
  assert.equal((await send("/api/tutor-check", "POST", {})).status, 400);
  assert.equal(calls, 0);
  assert.equal((await send("/api/tutor-check", "POST", { aiConsent: true })).status, 200);
  missingStreamHeader = true;
  assert.equal((await send("/api/tutor-check", "POST", { aiConsent: true })).status, 200);
  failStream = true;
  assert.equal((await send("/api/tutor-check", "POST", { aiConsent: true })).status, 502);
  failStream = false;
  missingStreamHeader = false;
  const { subjectId } = await (await send("/api/local-import?class=Materials&name=Fictional.txt", "POST", "Fictional study notes")).json();
  const saved = await (await send("/api/saved-files?subject=" + subjectId)).json();
  const references = { subject: subjectId, fileId: saved.items[0].id, aiConsent: true };
  const question = await (await send("/api/question", "POST", references)).json();
  assert.match(question.question, /luz/);
  const answer = await (await send("/api/feedback", "POST", { ...references, question: question.question,
    answer: "El grosor.", submission: "test-one" })).json();
  assert.equal(answer.assessment, "demonstrated");
  const reopened = await createLocalStudy(origin, { root, fetcher, protector: protectedStore });
  databases.push(reopened);
  const history = await (await reopened(new Request(origin + "/api/review", { headers: { cookie } }))).json();
  assert.equal(history.items.length, 1);
  assert.equal((await (await send("/api/local-signout", "POST", {})).json()).revoked, true);
  assert.equal((await send("/api/review")).status, 401);
  if (process.platform === "win32" && process.env.TEST_WINDOWS_CREDENTIALS === "1") {
    const encrypted = await protectWindows(Buffer.from("fictional test value"));
    assert.equal((await protectWindows(encrypted, true)).toString(), "fictional test value");
  }
  console.log("Passed local sign-in, state and cookie checks, refresh, sampling, streamed Viva, and saved review tests.");
} finally {
  for (const app of databases) app.close();
  for (const file of ["library.sqlite", "host-id", "chatgpt-session.protected"]) await rm(join(root, file), { force: true });
  await rmdir(root);
}
