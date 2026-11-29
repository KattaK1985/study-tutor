import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { mock } from "node:test";
import worker from "../src/worker.mjs";
import { browseMicrosoft, importPage, savedContent, savedLibrary, savedStudyMaterial } from "../src/sources.mjs";
import { b64, browserKey, uniformRandomInt } from "../src/oauth.mjs";

const origin = "https://study.example.com";
const env = {
  APP_ORIGIN: origin,
  OWNER_EMAIL: "owner@example.com",
  ASSETS: { fetch: () => new Response("private asset") },
};
const identity = (email) => ({ access: { getIdentity: async () => ({ email }) } });
const owner = identity(env.OWNER_EMAIL);

for (const path of ["/", "/app.js", "/api/status", "/api/notebooks", "/api/study-progress", "/api/guided-revision", "/api/visual-spotters", "/oauth/google/start"]) {
  const request = new Request(origin + path, { headers: { "cf-access-authenticated-user-email": env.OWNER_EMAIL } });
  assert.equal((await worker.fetch(request, env)).status, 403);
  assert.equal((await worker.fetch(request, env, identity("other@example.com"))).status, 403);
}
assert.equal(await (await worker.fetch(new Request(origin + "/"), env, owner)).text(), "private asset");
assert.equal((await worker.fetch(new Request("https://preview.example.com/"), env, owner)).status, 403);
assert.equal((await worker.fetch(new Request(origin + "/api/import", { method: "POST", headers: { origin: "https://elsewhere.example.com" } }), env, owner)).status, 403);
assert.equal((await worker.fetch(new Request(origin + "/"), { ...env, OWNER_EMAIL: "" }, owner)).status, 403);
const oauthEnv = {
  ...env, DB: {}, GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "test-only",
  GOOGLE_ACCOUNT: "owner@example.com", SESSION_KEY: Buffer.alloc(32, 1).toString("base64url"),
};
const authStart = await worker.fetch(new Request(origin + "/oauth/google/start"), oauthEnv, owner);
assert.equal(authStart.status, 303);
const googleAuth = new URL(authStart.headers.get("location"));
assert.equal(googleAuth.hostname, "accounts.google.com");
assert.equal(googleAuth.searchParams.get("code_challenge_method"), "S256");
assert.equal(googleAuth.searchParams.get("access_type"), "offline");
assert.equal(googleAuth.searchParams.get("client_id"), oauthEnv.GOOGLE_CLIENT_ID);
assert.equal(googleAuth.searchParams.get("redirect_uri"), origin + "/oauth/google/callback");
assert.match(authStart.headers.get("set-cookie"), /Secure; HttpOnly; SameSite=Lax/);
const cookie = authStart.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
const invalidCallback = await worker.fetch(new Request(origin + "/oauth/google/callback?code=fake&state=wrong", { headers: { cookie } }), oauthEnv, owner);
assert.equal(invalidCallback.status, 400);

const personalDrive = { ...oauthEnv, GOOGLE_DRIVE_CLIENT_ID: "drive-client", GOOGLE_DRIVE_CLIENT_SECRET: "test-drive-secret" };
const driveStart = () => new Request(origin + "/oauth/google/start");
const driveAuth = new URL((await worker.fetch(driveStart(), personalDrive, owner)).headers.get("location"));
assert.equal(driveAuth.searchParams.get("client_id"), personalDrive.GOOGLE_DRIVE_CLIENT_ID);
assert.equal(driveAuth.searchParams.get("redirect_uri"), origin + "/oauth/google/callback");
assert.match(driveAuth.searchParams.get("scope"), /\/auth\/drive\.file$/);
assert.equal((await worker.fetch(driveStart(), { ...personalDrive, GOOGLE_DRIVE_CLIENT_SECRET: "" }, owner)).status, 503);

const googleSite = { ...personalDrive, AUTH_MODE: "google" };
const unauthenticated = await worker.fetch(new Request(origin + "/"), googleSite);
assert.equal(unauthenticated.status, 401);
assert.match(unauthenticated.headers.get("content-security-policy"), /manifest-src 'self'/);
const signInHtml = await unauthenticated.text();
const workspaceHtml = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
assert.match(signInHtml, /Sign in with Google/);
for (const html of [signInHtml, workspaceHtml]) {
  assert.match(html, /rel="apple-touch-icon" sizes="180x180" href="\/apple-touch-icon.png"/);
  assert.match(html, /rel="manifest" href="\/manifest.webmanifest"/);
}
const manifest = JSON.parse(readFileSync(new URL("../public/manifest.webmanifest", import.meta.url), "utf8"));
assert.equal(manifest.start_url, "/");
assert.deepEqual(manifest.icons.map(icon => icon.sizes), ["192x192", "512x512"]);
for (const icon of [...manifest.icons, { src: "/apple-touch-icon.png", sizes: "180x180" }]) {
  const png = readFileSync(new URL("../public" + icon.src, import.meta.url));
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes);
}
for (const path of ["/manifest.webmanifest", "/apple-touch-icon.png", ...manifest.icons.map(icon => icon.src)]) {
  for (const method of ["GET", "HEAD"]) {
    const assets = { fetch(request) {
      assert.equal(new URL(request.url).pathname, path);
      assert.equal(request.method, method);
      return new Response(null, { status: 200 });
    } };
    assert.equal((await worker.fetch(new Request(origin + path, { method }), { ...googleSite, ASSETS: assets })).status, 200);
  }
}
for (const path of ["/app.js", "/api/status", "/api/review", "/api/study-progress", "/api/saved-content?subject=class&fileId=notes", "/oauth/google/start", "/oauth/microsoft/start"]) {
  assert.equal((await worker.fetch(new Request(origin + path), googleSite, owner)).status, 403);
}
const expiredApi = await worker.fetch(new Request(origin + "/api/status"), googleSite);
assert.equal((await expiredApi.json()).code, "session_required");
const siteStart = await worker.fetch(new Request(origin + "/oauth/login/start"), googleSite);
const signInUrl = new URL(siteStart.headers.get("location"));
assert.equal(signInUrl.searchParams.get("client_id"), oauthEnv.GOOGLE_CLIENT_ID);
assert.equal(signInUrl.searchParams.get("access_type"), "online");
assert.equal(signInUrl.searchParams.get("scope"), "openid email");
assert.equal(signInUrl.searchParams.get("redirect_uri"), origin + "/oauth/login/callback");
const loginCookie = siteStart.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
const parameters = new URLSearchParams({ code: "test-only", state: signInUrl.searchParams.get("state") });
const login = () => new Request(origin + "/oauth/login/callback?" + parameters, { headers: { cookie: loginCookie } });
const signingAlgorithm = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: "SHA-256" };
const signingKey = await crypto.subtle.generateKey(signingAlgorithm, true, ["sign", "verify"]);
const jwk = { ...await crypto.subtle.exportKey("jwk", signingKey.publicKey), kid: "test-key", alg: "RS256" };
const jwtPart = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const expiry = Math.floor(Date.now() / 1000) + 1800;
async function token(email, overrides) {
  const header = jwtPart({ kid: jwk.kid, alg: jwk.alg });
  const claims = jwtPart({
    iss: "https://accounts.google.com", aud: oauthEnv.GOOGLE_CLIENT_ID, nonce: signInUrl.searchParams.get("nonce"),
    exp: expiry, email_verified: true, email, sub: "owner-google-subject", ...overrides,
  });
  const signature = await crypto.subtle.sign(signingAlgorithm, signingKey.privateKey, Buffer.from(header + "." + claims));
  return header + "." + claims + "." + Buffer.from(signature).toString("base64url");
}
let mockToken = await token("other@example.com");
const originalFetch = globalThis.fetch;
const sessions = new Map();
googleSite.DB = {
  prepare(sql) { return { bind(...values) { return { sql, values, first: async () => sessions.get(values[0]) ?? null }; } }; },
  async batch(queries) {
    for (const { sql, values } of queries) {
      if (sql.startsWith("INSERT INTO site_sessions")) sessions.set(values[0], { owner: values[1], subject: values[2] });
      if (sql.startsWith("DELETE FROM site_sessions WHERE token_hash")) sessions.delete(values[0]);
    }
  },
};
globalThis.fetch = async (url) => {
  if (url === "https://oauth2.googleapis.com/token") return Response.json({ id_token: mockToken });
  if (url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [jwk] });
  throw new Error("Unexpected network request.");
};
try {
  assert.equal((await worker.fetch(login(), googleSite)).status, 403);
  mockToken = await token(env.OWNER_EMAIL, { nonce: "wrong-nonce" });
  assert.equal((await worker.fetch(login(), googleSite)).status, 403);
  mockToken = await token(env.OWNER_EMAIL, { aud: "wrong-client" });
  assert.equal((await worker.fetch(login(), googleSite)).status, 403);
  mockToken = await token(env.OWNER_EMAIL);
  const signedIn = await worker.fetch(login(), googleSite);
  assert.equal(signedIn.status, 303);
  const sessionCookie = signedIn.headers.getSetCookie().find((item) => item.startsWith("__Host-st-browser=")).split(";")[0];
  assert.notEqual(sessionCookie, loginCookie.split("; ")[0]);
  const workspace = await worker.fetch(new Request(origin + "/", { headers: { cookie: sessionCookie } }), {
    ...googleSite, ASSETS: { fetch: () => new Response("<main>Workspace</main>", { headers: { "content-type": "text/html; charset=utf-8" } }) },
  });
  assert.equal(workspace.headers.get("referrer-policy"), "same-origin");
  const oldSignoutLink = await worker.fetch(new Request(origin + "/auth/signout"), googleSite);
  assert.equal(oldSignoutLink.status, 303);
  assert.equal(oldSignoutLink.headers.get("location"), "/");
  for (const rejectedOrigin of ["null", "https://elsewhere.example.com"]) {
    const rejected = new Request(origin + "/auth/signout", { method: "POST", headers: { cookie: sessionCookie, origin: rejectedOrigin } });
    assert.equal((await worker.fetch(rejected, googleSite)).status, 403);
  }
  assert.equal((await worker.fetch(new Request(origin + "/app.js", { headers: { cookie: sessionCookie } }), googleSite)).status, 200);
  const logout = new Request(origin + "/auth/signout", { method: "POST", headers: { cookie: sessionCookie, origin } });
  assert.equal((await worker.fetch(logout, googleSite)).status, 303);
  assert.equal((await worker.fetch(new Request(origin + "/app.js", { headers: { cookie: sessionCookie } }), googleSite)).status, 403);
} finally { globalThis.fetch = originalFetch; }

const local = "http://127.0.0.1:8787";
const demo = { ...env, APP_ORIGIN: local, DEMO_MODE: "local", DEMO_STATE: {} };
const get = async (path) => (await worker.fetch(new Request(local + "/api/" + path), demo)).json();
const post = (path, data) => worker.fetch(new Request(local + "/api/" + path, {
  method: "POST", headers: { origin: local, "content-type": "application/json" }, body: JSON.stringify(data),
}), demo);
assert.equal((await get("status")).demo, true);
for (const path of ["notebooks", "sections", "pages"]) assert.equal((await get(path)).items.length, 1);
assert.equal((await post("question", {})).status, 404);
const imported = await (await post("import", { pageId: "demo-page" })).json();
assert.equal(imported.fileId, "sample-copy");
assert.equal((await get("saved-subjects")).items[0].id, imported.subjectId);
const savedFiles = (await get("saved-files?subject=" + imported.subjectId)).items;
assert.equal(savedFiles.length, 2);
assert.equal(new Set(savedFiles.map(file => file.group)).size, 1);
assert.equal(savedFiles[0].lectureTitle, imported.title);
const savedSource = { subject: imported.subjectId, fileId: imported.fileId };
const preview = await worker.fetch(new Request(local + "/api/saved-content?" + new URLSearchParams(savedSource)), demo);
assert.match(await preview.text(), /ecografía/);
assert.equal(preview.headers.get("cache-control"), "private, no-store");
assert.equal((await (await post("import", { pageId: "demo-page" })).json()).fileId, imported.fileId);
assert.equal((await post("question", { ...savedSource, fileId: "wrong-file" })).status, 400);
assert.equal((await post("question", { pageId: "demo-page" })).status, 200);
const { question } = await (await post("question", savedSource)).json();
assert.match(question, /histopatología/);
assert.doesNotMatch(question, /ecopsia/i);
const result = await (await post("feedback", { ...savedSource, answer: "Ecopsia para tomar la muestra dirigida por ecografía." })).json();
assert.equal(result.saved, true);
assert.match(result.feedback, /identificado/);
assert.doesNotMatch(result.feedback, /Para completar/);
assert.equal((await get("review")).feedback, result.feedback);
const sampleGroup = (await get("groups?parent=demo-notebook")).items[0];
const sampleClass = (await get("group-sections?parent=" + sampleGroup.id)).items[0];
const otherSample = (await get("pages?parent=" + sampleClass.id)).items[0];
const newSample = await (await post("import", { pageId: otherSample.id, sync: true })).json();
assert.equal(newSample.outcome, "saved");
assert.equal((await (await post("import", { pageId: otherSample.id, sync: true })).json()).outcome, "unchanged");
const nextQuestion = await (await post("question", { subject: newSample.subjectId, fileId: newSample.fileId })).json();
assert.match(nextQuestion.question, /fotopolimerización/);

const folderType = "application/vnd.google-apps.folder";
const wordType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const classFolder = { id: "class", mimeType: folderType, parents: ["root"] };
const driveFiles = [
  { id: "slides", name: "Handout.docx", mimeType: wordType, parents: ["class"] },
  { id: "notes", name: "Virtual autopsy.txt", mimeType: "text/plain", parents: ["class"] },
  { id: "standalone", name: "Revision notes.txt", mimeType: "text/plain", parents: ["class"] },
  { id: "moved", name: "Moved lecture.txt", mimeType: "text/plain", parents: ["different-class"] },
];
const libraryEnv = { DB: { prepare(sql) {
  return { bind(ownerEmail, ...parameters) {
    assert.equal(ownerEmail, env.OWNER_EMAIL);
    return {
      async first() {
        if (sql.includes("source='root'")) return { drive_id: "root" };
        if (parameters[0] === "class") return { drive_id: "class" };
        return null;
      },
      async all() {
        assert.match(sql, /drive_id IN/);
        assert.deepEqual(parameters, ["slides", "notes", "standalone"]);
        return { results: [
          { source: "attachment:original:one-page", drive_id: "slides" },
          { source: "text:one-page", drive_id: "notes" },
        ] };
      },
    };
  } };
} } };
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  assert.equal(url.hostname, "www.googleapis.com");
  assert.equal(options.headers.get("authorization"), "Bearer sample-drive-token");
  const path = url.pathname.split("/").at(-1);
  if (path === "files") {
    assert.match(url.searchParams.get("q"), /'class' in parents/);
    return Response.json({ files: driveFiles.slice(0, 3) });
  }
  if (url.searchParams.get("alt") === "media") return new Response("Synthetic lecture body");
  return Response.json(path === "class" ? classFolder : driveFiles.find(file => file.id === path));
};
try {
  const library = await savedLibrary(libraryEnv, env.OWNER_EMAIL, "sample-drive-token", "class", null);
  const [slides, notes, standalone] = library.items;
  assert.equal(slides.group, notes.group);
  assert.ok(notes.titlePriority > slides.titlePriority);
  assert.equal(notes.lectureTitle, "Virtual autopsy");
  assert.notEqual(standalone.group, notes.group);
  assert.equal(slides.practiceRank, 2);
  const material = await savedStudyMaterial(libraryEnv, env.OWNER_EMAIL, "sample-drive-token", "class", "slides");
  assert.equal(material.filename, "Lecture.docx");
  const directPreview = await savedContent(libraryEnv, env.OWNER_EMAIL, "sample-drive-token", "class", "notes", false);
  assert.equal(await directPreview.text(), "Synthetic lecture body");
  await assert.rejects(savedContent(libraryEnv, env.OWNER_EMAIL, "sample-drive-token", "class", "moved", true), { status: 404 });
} finally { globalThis.fetch = originalFetch; }

const db = new DatabaseSync(":memory:");
db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
const syncEnv = { DB: { prepare(sql) {
  const statement = db.prepare(sql);
  return { bind(...values) {
    return {
      async first() { return statement.get(...values) ?? null; },
      async all() { return { results: statement.all(...values) }; },
      async run() { return { meta: statement.run(...values) }; },
    };
  } };
} } };
const drawRandom = crypto.getRandomValues.bind(crypto);
const samples = [0xffffffff, 0, 0xffffffff, 0xfffffffe, 0xffffffff];
const stubRandom = mock.method(crypto, "getRandomValues", array => {
  if (!(array instanceof Uint32Array)) return drawRandom(array);
  assert.ok(samples.length);
  array[0] = samples.shift();
  return array;
});
const phoneEnv = { ...googleSite, DB: { ...syncEnv.DB, batch: queries => Promise.all(queries.map(query => query.run())) } };
const phonePost = (action, data, cookie = "") => worker.fetch(new Request(origin + "/auth/phone/" + action, {
  method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify(data),
}), phoneEnv);
let qr;
let phoneCookie;
try {
  const started = await phonePost("start", {});
  assert.equal(started.status, 200);
  qr = await started.json();
  phoneCookie = started.headers.getSetCookie()[0].split(";")[0];
  assert.equal(qr.code, "000000");
  assert.match(qr.image, /^data:image\/svg\+xml;base64,/);
  assert.equal(uniformRandomInt(3), 2);
  assert.equal(uniformRandomInt(4), 3);
  assert.equal(samples.length, 0);
} finally { stubRandom.mock.restore(); }
assert.equal((await phonePost("options", { token: qr.token, code: "000001" })).status, 403);
assert.equal((await phonePost("options", { token: qr.token, code: qr.code })).status, 409);
assert.equal((await phonePost("claim", { token: qr.token }, phoneCookie)).status, 202);
db.prepare("UPDATE phone_signins SET subject=? WHERE token=?").run("fixture-approved-subject", qr.token);
assert.equal((await phonePost("claim", { token: qr.token }, phoneCookie)).status, 200);
assert.equal((await phonePost("claim", { token: qr.token }, phoneCookie)).status, 410);

const originalRewriter = globalThis.HTMLRewriter;
globalThis.HTMLRewriter = class {
  on(selector, handlers) {
    if (selector === "body") this.body = handlers;
    if (selector === "object[data]") this.attachment = handlers;
    return this;
  }
  transform(response) {
    return { text: async () => {
      if (attachmentSize) this.attachment.element({ getAttribute: name => ({
        type: "application/pdf", "data-attachment": "Large lecture.pdf",
        data: "https://graph.microsoft.com/v1.0/me/onenote/resources/test-attachment/content",
      })[name] });
      this.body.text({ text: await response.text() });
    } };
  }
};
const copies = new Map();
let driveSequence = 0;
let sourceReads = 0;
let failMedia = false;
let attachmentSize = 0;
let uploadSession;
let graphClass = "class-A";
let revision = "2026-01-01T12:00:00Z";
const syntheticEvidence = "La ecografía permite orientar la toma de la muestra.";
let modelEvidence = syntheticEvidence;
let modelQuestion = "¿Cómo obtendrías una muestra de esta lesión?";
let textBody = syntheticEvidence;
const fileBodies = new Map();
let tutorRequests = 0;
let lastTutorTask;
let tutorError;
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  const segments = url.pathname.split("/");
  const leaf = segments.at(-1);
  if (url.hostname === "api.openai.com") {
    tutorRequests += 1;
    const request = JSON.parse(options.body);
    assert.equal(request.store, false);
    assert.equal(request.text.format.strict, true);
    lastTutorTask = request.input[0].content[1].text;
    if (tutorError) return Response.json({ error: tutorError.error }, { status: tutorError.status });
    const output = request.text.format.name === "viva_feedback" ?
      { feedback: "Has explicado la función de la ecografía.", assessment: "demonstrated", topic: "Toma de muestras", evidence: modelEvidence } :
      { question: modelQuestion, hint: "Piensa en la orientación de la muestra.", supported: true };
    return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(output) }] }] });
  }
  if (url.hostname === "graph.microsoft.com") {
    if (url.pathname.endsWith("/resources/test-attachment/content")) {
      let sent = 0;
      return new Response(new ReadableStream({ pull(controller) {
        if (sent === attachmentSize) return controller.close();
        const piece = new Uint8Array(Math.min(2 * 1024 * 1024, attachmentSize - sent));
        if (!sent) piece.set(new TextEncoder().encode("%PDF-"));
        sent += piece.length;
        controller.enqueue(piece);
      } }), { headers: { "content-length": String(attachmentSize) } });
    }
    if (url.pathname.endsWith("/sections/class-A/pages")) return Response.json(url.searchParams.has("$skip") ?
      { value: [{ id: "page-2", title: "Other page" }] } :
      { value: [{ id: "page-1", title: "Imported lecture" }],
        "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/onenote/sections/class-A/pages?$skip=1" });
    if (leaf === "content") {
      sourceReads += 1;
      return new Response("Lecture text for " + revision);
    }
    assert.ok(["page-1", "page-large"].includes(leaf));
    return Response.json({ title: "Imported lecture", lastModifiedDateTime: revision,
      parentSection: { id: graphClass, displayName: graphClass }, parentNotebook: { id: "book", displayName: "Notebook" } });
  }
  assert.equal(url.hostname, "www.googleapis.com");
  if (url.searchParams.get("upload_id") === "test-upload") {
    assert.equal(options.method, "PUT");
    const [start, end, total] = options.headers.get("content-range").match(/^bytes (\d+)-(\d+)\/(\d+)$/).slice(1).map(Number);
    assert.equal(start, uploadSession.offset);
    assert.equal(options.body.byteLength, end - start + 1);
    assert.equal(total, attachmentSize);
    uploadSession.offset = end + 1;
    uploadSession.parts++;
    if (uploadSession.offset < total) return new Response(null, { status: 308, headers: { range: "bytes=0-" + end } });
    copies.set(uploadSession.file.id, uploadSession.file);
    return Response.json(uploadSession.file);
  }
  if (url.searchParams.get("uploadType") === "resumable") {
    uploadSession = { offset: 0, parts: 0, file: JSON.parse(options.body) };
    return new Response(null, { headers: { location: "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=test-upload" } });
  }
  if (url.searchParams.get("alt") === "media") return copies.has(leaf) ? new Response(fileBodies.get(leaf) ?? textBody) : new Response(null, { status: 404 });
  if (leaf === "generateIds") return Response.json({ ids: ["copy-" + ++driveSequence] });
  if (leaf === "files" && !options.method) {
    const query = url.searchParams.get("q");
    const parent = query.match(/^'([^']+)'/)[1];
    const key = query.match(/value='([^']+)'/)?.[1];
    return Response.json({ files: [...copies.values()].filter(copy => copy.parents?.includes(parent) &&
      (!key || copy.appProperties?.lecture === key)) });
  }
  if (options.method) {
    if (url.pathname.includes("/upload/") && failMedia) return new Response(null, { status: 503 });
    const payload = url.pathname.includes("/upload/") ?
      JSON.parse((await options.body.text()).split("\r\n\r\n")[1].split("\r\n--")[0]) : JSON.parse(options.body);
    const current = copies.get(leaf);
    const updated = { ...current, ...payload };
    if (url.searchParams.has("addParents")) updated.parents = [url.searchParams.get("addParents")];
    copies.set(updated.id, updated);
    return Response.json(updated);
  }
  return copies.has(leaf) ? Response.json(copies.get(leaf)) : new Response(null, { status: 404 });
};
try {
  const page1 = await browseMicrosoft("demo", "pages", "class-A");
  const page2 = await browseMicrosoft("demo", "pages", "class-A", page1.next);
  assert.deepEqual([page1.items[0].id, page2.items[0].id], ["page-1", "page-2"]);
  await assert.rejects(browseMicrosoft("demo", "pages", "class-A", "https://outside.invalid"), { status: 400 });

  const syncPage = () => importPage(syncEnv, env.OWNER_EMAIL, "microsoft-test", "drive-test", "page-1", { sync: true });
  const first = await syncPage();
  assert.equal(first.outcome, "saved");
  assert.equal((await syncPage()).outcome, "unchanged");
  assert.equal(sourceReads, 1);
  revision = "2026-01-02T12:00:00Z";
  failMedia = true;
  await assert.rejects(syncPage(), { status: 502 });
  failMedia = false;
  const updated = await syncPage();
  assert.equal(updated.outcome, "updated");
  assert.equal(updated.fileId, first.fileId);
  assert.equal((await syncPage()).outcome, "unchanged");
  const syncLarge = () => importPage(syncEnv, env.OWNER_EMAIL, "microsoft-test", "drive-test", "page-large", { sync: true });
  graphClass = "class-large";
  attachmentSize = 100_000_001;
  revision = "2026-01-03T12:00:00Z";
  await assert.rejects(syncLarge(), { status: 413 });
  attachmentSize = 100_000_000;
  const large = await syncLarge();
  assert.equal(large.files[0].name, "Large lecture.pdf");
  assert.equal(uploadSession.offset, attachmentSize);
  assert.equal(uploadSession.parts, 12);
  attachmentSize = 0;
  graphClass = "class-A";
  revision = "2026-01-02T12:00:00Z";

  const oldId = "old-attachment";
  copies.set(oldId, { id: oldId, name: "Superseded.pdf", mimeType: "application/pdf", parents: [first.subjectId] });
  db.prepare("INSERT INTO imports VALUES (?,?,?)").run(env.OWNER_EMAIL, "attachment:old-item:page-1", oldId);
  assert.deepEqual((await savedLibrary(syncEnv, env.OWNER_EMAIL, "drive-test", first.subjectId, null)).items.map(item => item.id), [first.fileId]);
  await assert.rejects(savedStudyMaterial(syncEnv, env.OWNER_EMAIL, "drive-test", first.subjectId, oldId), { status: 404 });
  copies.delete(first.fileId);
  assert.equal((await syncPage()).fileId, first.fileId);
  graphClass = "class-B";
  const moved = await syncPage();
  assert.equal(moved.fileId, first.fileId);
  assert.notEqual(moved.subjectId, first.subjectId);
  assert.deepEqual(copies.get(first.fileId).parents, [moved.subjectId]);
  const reviewEnv = { ...env, ...syncEnv, OPENAI_API_KEY: "mock-key", OPENAI_MODEL: "mock-model", SESSION_KEY: oauthEnv.SESSION_KEY };
  const browserCookie = "__Host-st-browser=" + b64(new Uint8Array(32));
  const requestHeaders = { cookie: browserCookie };
  const browser = await browserKey(new Request(origin, { headers: requestHeaders }));
  const iv = new Uint8Array(12);
  const key = await crypto.subtle.importKey("raw", Buffer.from(reviewEnv.SESSION_KEY, "base64url"), "AES-GCM", false, ["encrypt"]);
  const encode = new TextEncoder();
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv,
    additionalData: encode.encode([env.OWNER_EMAIL, browser, "google"].join("|")) }, key, encode.encode('{"token":"test-token"}'));
  db.prepare("INSERT INTO connections VALUES (?,?,?,?,?)").run(env.OWNER_EMAIL, browser, "google",
    b64(iv) + "." + b64(new Uint8Array(encrypted)), Math.floor(Date.now() / 1000) + 600);
  const reviewGet = path => worker.fetch(new Request(origin + "/api/" + path, { headers: requestHeaders }), reviewEnv, owner);
  const reviewPost = (path, data, tutorEnv = reviewEnv) => worker.fetch(new Request(origin + "/api/" + path, { method: "POST",
    headers: { ...requestHeaders, origin, "content-type": "application/json" }, body: JSON.stringify(data) }), tutorEnv, owner);
  const source = { subject: moved.subjectId, fileId: moved.fileId, lectureTitle: "Imported lecture", classTitle: "Dental class" };
  const consented = { ...source, aiConsent: true };
  assert.equal((await reviewPost("question", source)).status, 400);
  assert.equal(tutorRequests, 0);
  let cloudflareRequests = 0;
  const cloudflareEnv = { ...reviewEnv, WORKERS_AI_MODEL: "mock-cloudflare-model", AI: {
    async run(model, request) {
      assert.equal(model, "mock-cloudflare-model");
      assert.equal(request.response_format.type, "json_schema");
      if (++cloudflareRequests === 2) throw new Error("3036: daily free allocation");
      assert.match(request.messages[1].content, /Fictional sample lecture/);
      return { response: { question: modelQuestion, hint: "", supported: true,
        evidence: "a thicker increment of composite may receive less light at the deepest point" } };
    },
  } };
  assert.equal((await reviewPost("question", consented, cloudflareEnv)).status, 400);
  assert.equal(cloudflareRequests, 0);
  assert.equal((await reviewPost("tutor-check", { aiConsent: true }, cloudflareEnv)).status, 200);
  const dailyLimit = await reviewPost("tutor-check", { aiConsent: true }, cloudflareEnv);
  assert.equal(dailyLimit.status, 429);
  assert.match((await dailyLimit.json()).error, /midnight UTC/);
  assert.equal(tutorRequests, 0);
  const scan = "fictional-scan";
  copies.set(scan, { id: scan, name: "Scanned lecture.pdf", mimeType: "application/pdf", version: "7", parents: [moved.subjectId] });
  fileBodies.set(scan, "%PDF- mock scan");
  db.prepare("INSERT INTO imports VALUES (?,?,?)").run(env.OWNER_EMAIL, "pdf:page-1", scan);
  const setActive = ids => db.prepare("UPDATE lecture_sources SET active_files=? WHERE owner=? AND page_id=?")
    .run(JSON.stringify(ids), env.OWNER_EMAIL, "page-1");
  setActive([scan, moved.fileId]);
  cloudflareEnv.AI.toMarkdown = async ([document]) => {
    assert.equal(document.blob.type, "application/pdf");
    return [{ format: "markdown", data: "# Lecture.pdf\n## Metadata\n- PDFFormatVersion=1.7\n- IsLinearized=false\n- Title=Fictional lecture\n- Author=Fictional Person\n## Contents\n### Page 1\n![Lecture scan](page.png)" }];
  };
  let attempts = 0;
  cloudflareEnv.AI.run = async (model, request) => {
    assert.equal(model, "mock-cloudflare-model");
    assert.ok(request.messages[1].content.includes(syntheticEvidence));
    assert.doesNotMatch(request.messages[1].content, /Title=|Author=|DocumentID=/);
    const properties = request.response_format.json_schema.properties;
    if (properties.assessment) return { response: {
      topic: "Toma de muestras", feedback: "Respuesta correcta.", assessment: "demonstrated", evidence: syntheticEvidence,
    } };
    if (++attempts % 2 === 1) return { response: { supported: false, question: "", hint: "" } };
    assert.ok(properties.evidence);
    return { response: { supported: true, question: modelQuestion, hint: "", evidence: syntheticEvidence } };
  };
  const cloudflareConsent = { aiConsent: true, aiProvider: "cloudflare" };
  const scanSource = { ...consented, ...cloudflareConsent, fileId: scan };
  const attachments = await reviewGet(`lecture-documents?subject=${moved.subjectId}&fileId=${scan}`);
  assert.deepEqual((await attachments.json()).items.map(file => file.id), [scan, moved.fileId]);
  const exactScan = await reviewPost("question", { ...scanSource, exact: true }, cloudflareEnv);
  assert.equal(exactScan.status, 422);
  assert.equal((await exactScan.json()).code, "pdf_needs_ocr");
  assert.equal(attempts, 0);
  for (const selection of [scanSource, { ...cloudflareConsent, pageId: "page-1" }]) {
    const recovered = await reviewPost("question", selection, cloudflareEnv);
    assert.equal(recovered.status, 200);
    assert.equal((await recovered.json()).question, modelQuestion);
  }
  assert.equal(attempts, 4);
  const scanFeedback = await reviewPost("feedback", { ...scanSource, question: modelQuestion,
    answer: "Usaría la ecografía para orientar la toma." }, cloudflareEnv);
  assert.equal((await scanFeedback.json()).evidence, syntheticEvidence);
  db.prepare("DELETE FROM viva_reviews WHERE owner=?").run(env.OWNER_EMAIL);
  setActive([scan]);
  const scanOnly = await reviewPost("question", scanSource, cloudflareEnv);
  assert.equal(scanOnly.status, 422);
  assert.equal((await scanOnly.json()).code, "pdf_needs_ocr");
  assert.equal(attempts, 4);
  cloudflareEnv.AI.toMarkdown = async () => { throw new Error("Markdown conversion service unavailable"); };
  const conversionFailure = await reviewPost("question", scanSource, cloudflareEnv);
  assert.equal(conversionFailure.status, 422);
  assert.equal((await conversionFailure.json()).code, "pdf_needs_ocr");
  cloudflareEnv.AI.toMarkdown = async () => { throw new Error("3036: daily free allocation"); };
  assert.equal((await reviewPost("question", scanSource, cloudflareEnv)).status, 429);
  const confirmedScan = { ...scanSource, ocr: { version: "7", text: syntheticEvidence } };
  assert.equal((await reviewPost("question", { ...confirmedScan, aiConsent: false }, cloudflareEnv)).status, 400);
  assert.equal((await reviewPost("question", { ...confirmedScan, ocr: { ...confirmedScan.ocr, version: "6" } }, cloudflareEnv)).status, 409);
  assert.equal((await reviewPost("question", confirmedScan, cloudflareEnv)).status, 200);
  const ocrGraded = await reviewPost("feedback", { ...confirmedScan, question: modelQuestion, answer: "Para orientar la toma." }, cloudflareEnv);
  assert.equal((await ocrGraded.json()).evidence, syntheticEvidence);
  const word = "fictional-docx";
  copies.set(word, { id: word, name: "Visual lecture.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    version: "9", parents: [moved.subjectId] });
  const wordSource = { ...scanSource, fileId: word, exact: true, documentText: { version: "9", text: syntheticEvidence } };
  const wordDownload = await reviewGet(`saved-content?subject=${moved.subjectId}&fileId=${word}&download=1`);
  assert.equal(wordDownload.headers.get("x-study-tutor-docx-version"), "9");
  assert.equal((await reviewPost("question", { ...wordSource, aiConsent: false }, cloudflareEnv)).status, 400);
  assert.equal((await reviewPost("question", { ...wordSource, fileId: scan }, cloudflareEnv)).status, 409);
  assert.equal((await reviewPost("question", wordSource, cloudflareEnv)).status, 200);
  const wordGrade = await reviewPost("feedback", { ...wordSource, question: modelQuestion, answer: "Para orientar la toma." }, cloudflareEnv);
  assert.equal((await wordGrade.json()).evidence, syntheticEvidence);
  db.prepare("INSERT INTO guided_topics VALUES (?,?,?,?,?)").run(env.OWNER_EMAIL, moved.subjectId, "guide-ultrasound", "Ecografía", "ecografía");
  db.prepare("INSERT INTO guided_topics VALUES (?,?,?,?,?)").run(env.OWNER_EMAIL, moved.subjectId, "guide-other", "Otro tema", "otro tema");
  const guidedQuestion = "¿Para qué se usa la ecografía al tomar una muestra?";
  let guidedCalls = 0;
  const guidedEnv = { ...cloudflareEnv, AI: { async run(_, request) {
    guidedCalls++;
    if (request.response_format.json_schema.properties.assessment) return { response: {
      topic: "Ecografía", feedback: "Correcto.", assessment: "demonstrated", evidence: syntheticEvidence,
    } };
    return { response: { supported: true, question: guidedQuestion, evidence: syntheticEvidence, hint: "Piensa en la toma." } };
  } } };
  const focused = { ...wordSource, guidedTopic: "guide-ultrasound" };
  const guidedSession = await reviewPost("question", focused, guidedEnv);
  assert.equal(guidedSession.status, 200);
  const { question: issued, guidedProof } = await guidedSession.json();
  assert.equal(issued, guidedQuestion);
  assert.equal(typeof guidedProof, "string");
  const guidedAnswer = { ...focused, question: issued, answer: "Permite orientar la toma.", submission: "guide-example" };
  for (const invalid of [guidedAnswer, { ...guidedAnswer, guidedProof, guidedTopic: "guide-other" },
    { ...guidedAnswer, guidedProof, question: modelQuestion }, { ...guidedAnswer, guidedProof, fileId: scan }]) {
    assert.equal((await reviewPost("feedback", invalid, guidedEnv)).status, 400);
  }
  assert.equal(guidedCalls, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM guided_reviews").get().n, 0);
  for (let retry = 0; retry < 2; retry++) {
    const savedGuided = await reviewPost("feedback", { ...guidedAnswer, guidedProof }, guidedEnv);
    assert.equal((await savedGuided.json()).guidedSaved, true);
  }
  assert.equal(guidedCalls, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM guided_reviews").get().n, 1);
  db.prepare("DELETE FROM viva_reviews WHERE owner=? AND submission=?").run(env.OWNER_EMAIL, "guide-example");
  copies.delete(word);
  setActive([moved.fileId]);
  let choiceCalls = 0;
  cloudflareEnv.AI.run = async (_, request) => {
    choiceCalls += 1;
    const properties = request.response_format.json_schema.properties;
    return { response: { question: modelQuestion, supported: true, hint: "Think about imaging.", topic: "Muestra",
      explanation: syntheticEvidence, evidence: syntheticEvidence, ...(properties.options ?
        { options: ["Ecografía", "Biopsia", "Radiografía", "Resonancia"], correctIndex: 0 } : { correct: false }) } };
  };
  for (const [format, correct] of [["multiple-choice", "Ecografía"], ["true-false", "False"]]) {
    const picked = { ...consented, ...cloudflareConsent, questionFormat: format };
    const firstReply = await reviewPost("question", picked, cloudflareEnv);
    assert.equal(firstReply.status, 200);
    const item = await firstReply.json();
    assert.deepEqual(Object.keys(item).sort(), ["hint", "options", "question", "token"]);
    const correctIndex = item.options.indexOf(correct);
    assert.notEqual(correctIndex, -1);
    const responseData = { ...picked, ...item, answer: correct, choice: correctIndex };
    const changed = await reviewPost("feedback", { ...responseData, question: "Changed question" }, cloudflareEnv);
    assert.equal(changed.status, 400);
    const right = await (await reviewPost("feedback", responseData, cloudflareEnv)).json();
    assert.equal(right.assessment, "demonstrated");
    assert.equal(right.evidence, syntheticEvidence);
    const wrong = await (await reviewPost("feedback", { ...responseData, choice: (correctIndex + 1) % item.options.length }, cloudflareEnv)).json();
    assert.equal(wrong.assessment, "revisit");
    assert.ok(wrong.feedback.includes(correct));
  }
  assert.equal(choiceCalls, 2);
  let recoveryAttempts = 0;
  const nextQuestion = "¿Qué función cumple la ecografía en la toma de la muestra?";
  cloudflareEnv.AI.run = async (_, request) => {
    assert.ok(request.messages[1].content.includes(modelQuestion));
    const question = ["¿Cuál es el título del documento?", modelQuestion, nextQuestion][recoveryAttempts++];
    return { response: { question, supported: true, hint: "", evidence: syntheticEvidence } };
  };
  const followUp = { ...consented, ...cloudflareConsent, previousQuestions: [modelQuestion] };
  assert.equal((await reviewPost("question", followUp, cloudflareEnv)).status, 422);
  assert.equal((await (await reviewPost("question", followUp, cloudflareEnv)).json()).question, nextQuestion);
  const fallbackCalls = [];
  const fallbackEnv = { ...cloudflareEnv, WORKERS_AI_FALLBACK_MODEL: "mock-gemma", AI: { async run(model, payload) {
    fallbackCalls.push(model);
    if (model !== "mock-gemma") throw new Error("3040: Capacity temporarily exceeded");
    assert.equal(payload.chat_template_kwargs.enable_thinking, false);
    assert.equal(payload.response_format.json_schema.name, "study_tutor");
    return { choices: [{ message: { content: JSON.stringify({ question: nextQuestion, hint: "", supported: true, evidence: syntheticEvidence }) } }] };
  } } };
  assert.equal((await (await reviewPost("question", { ...consented, ...cloudflareConsent, exact: true }, fallbackEnv)).json()).question, nextQuestion);
  assert.deepEqual(fallbackCalls, ["mock-cloudflare-model", "mock-gemma"]);
  fallbackEnv.AI.run = async model => { fallbackCalls.push(model); throw new Error("3036: daily free allocation"); };
  assert.equal((await reviewPost("question", { ...consented, ...cloudflareConsent }, fallbackEnv)).status, 429);
  assert.deepEqual(fallbackCalls, ["mock-cloudflare-model", "mock-gemma", "mock-cloudflare-model"]);
  db.prepare("DELETE FROM viva_reviews WHERE owner=?").run(env.OWNER_EMAIL);
  assert.equal((await reviewPost("tutor-check", {})).status, 400);
  assert.equal(tutorRequests, 0);
  assert.deepEqual(await (await reviewPost("tutor-check", { aiConsent: true })).json(), { ok: true });
  for (const [status, error, expected] of [
    [401, { message: "Missing scopes: model.request" }, /lacks permission/],
    [401, { code: "invalid_api_key", message: "private test value" }, /expired or been revoked/],
    [429, { code: "insufficient_quota" }, /credits are unavailable/],
    [429, { type: "insufficient_quota" }, /credits are unavailable/],
    [429, { message: "You exceeded your current quota" }, /credits are unavailable/],
    [429, {}, /Check your API credit balance/],
    [429, { code: "rate_limit_exceeded" }, /too many requests/],
    [403, { code: "model_not_found" }, /blocking access/],
    [400, { code: "invalid_request_error" }, /request format/],
  ]) {
    tutorError = { status, error };
    const diagnosed = await (await reviewPost("tutor-check", { aiConsent: true })).json();
    assert.match(diagnosed.error, expected);
    assert.doesNotMatch(diagnosed.error, /private test value|model\.request/);
  }
  tutorError = null;
  const generated = await (await reviewPost("question", consented)).json();
  assert.equal(generated.question, modelQuestion);
  assert.ok(generated.hint);
  const mock = await (await reviewPost("question", { ...consented, mock: true })).json();
  assert.equal(mock.hint, "");
  const response = { ...consented, question: generated.question, answer: "Ecografía para guiar la toma.", submission: "try-1", assisted: true };
  const graded = await (await reviewPost("feedback", response)).json();
  assert.equal(graded.assessment, "revisit");
  assert.equal(graded.evidence, syntheticEvidence);
  const countBeforeRetry = tutorRequests;
  assert.equal((await (await reviewPost("feedback", response)).json()).id, graded.id);
  assert.equal(tutorRequests, countBeforeRetry);
  const history = await (await reviewGet("review")).json();
  assert.equal(history.due[0].id, graded.id);
  assert.equal(history.items[0].classTitle, "Dental class");
  graphClass = "class-C";
  const movedAgain = await syncPage();
  const sourceAfterMove = await (await reviewGet("review-source?id=" + graded.id)).json();
  assert.equal(sourceAfterMove.source.subject, movedAgain.subjectId);
  assert.equal(sourceAfterMove.source.fileId, graded.source.fileId);
  assert.equal((await reviewPost("question", { reviewId: graded.id, aiConsent: true })).status, 422);
  modelQuestion = "Si cambia la visualización de la lesión, ¿qué aporta la ecografía al obtener la muestra?";
  const fresh = await (await reviewPost("question", { reviewId: graded.id, aiConsent: true })).json();
  assert.equal(fresh.question, modelQuestion);
  assert.match(lastTutorTask, /Toma de muestras/);
  modelEvidence = "Unsupported page or slide quotation.";
  const independent = await (await reviewPost("feedback", { ...response, reviewId: graded.id, question: fresh.question,
    submission: "try-2", assisted: false })).json();
  assert.equal(independent.assessment, "demonstrated");
  assert.equal(independent.evidence, "");
  const finalHistory = await (await reviewGet("review")).json();
  assert.equal(finalHistory.due.length, 0);
  assert.equal(finalHistory.items.length, 2);
  assert.equal(independent.source.subject, movedAgain.subjectId);
  const replacement = "replacement-text";
  copies.set(replacement, { id: replacement, name: "Updated notes.txt", mimeType: "text/plain", parents: [movedAgain.subjectId] });
  db.prepare("UPDATE lecture_sources SET active_files=? WHERE owner=? AND page_id=?")
    .run(JSON.stringify([replacement]), env.OWNER_EMAIL, "page-1");
  const sourceAfterReplacement = await (await reviewGet("review-source?id=" + graded.id)).json();
  assert.equal(sourceAfterReplacement.source.fileId, replacement);
  textBody = "x".repeat(81000);
  const longPreview = await savedContent(syncEnv, env.OWNER_EMAIL, "drive-test", movedAgain.subjectId, replacement, false);
  assert.equal(longPreview.headers.get("x-study-tutor-truncated"), "true");
  assert.equal((await longPreview.text()).length, 80000);
  assert.equal((await savedStudyMaterial(syncEnv, env.OWNER_EMAIL, "drive-test", movedAgain.subjectId, replacement)).text.length, 80000);
  assert.equal((await reviewPost("question", { reviewId: 999, aiConsent: true })).status, 404);
  assert.equal((await worker.fetch(new Request(origin + "/api/review"), reviewEnv)).status, 403);
} finally {
  globalThis.fetch = originalFetch;
  globalThis.HTMLRewriter = originalRewriter;
  db.close();
}
console.log("Passed sync, privacy, review source recovery, long previews, consent, hints, and verified evidence checks.");
