import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AppError, b64, getCookie } from "../src/oauth.mjs";
import { addReview, findReview, reviewBySubmission, reviewHistory } from "../src/reviews.mjs";
import { generatePracticeQuestion, gradeChoice, practiceFormat, practiceHistory, tutor } from "../src/worker.mjs";
import { createChatGPTAuth, hash } from "./chatgpt-auth.mjs";

const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
const json = (value, status = 200, extra) => Response.json(value, { status, headers: { ...headers, ...extra } });
const browserCookie = "study-tutor-local";
const pendingCookie = "study-tutor-signin";
const sample = { type: "input_text", text: "Fictional dentistry teaching note. Thicker increments of composite may receive less curing light at their deepest surface. Evaluate how much light reaches that surface before relying on the cure." };
const mimeTypes = {
  pdf: "application/pdf", doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", txt: "text/plain",
};
const text = (value, limit) => typeof value === "string" ? value.trim().slice(0, limit) : "";

function sqliteAdapter(db) {
  return { prepare(sql) {
    const statement = db.prepare(sql);
    return { bind(...args) {
      return { first: async () => statement.get(...args), all: async () => ({ results: statement.all(...args) }),
        run: async () => ({ meta: statement.run(...args) }) };
    } };
  } };
}

async function readBounded(request, max) {
  if (!request.body || Number(request.headers.get("content-length")) > max) throw new AppError(413, "This request is too large or empty.");
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return Buffer.concat(chunks, length);
    length += value.length;
    if (length > max) {
      await reader.cancel();
      throw new AppError(413, "This request is too large.");
    }
    chunks.push(value);
  }
}

async function body(request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw new AppError(415, "Expected a study request.");
  try { return JSON.parse((await readBounded(request, 16_000)).toString("utf8")) ?? {}; }
  catch (error) { if (error instanceof AppError) throw error; throw new AppError(400, "The study request was invalid."); }
}

function redirect(path, cookies = []) {
  const response = new Headers({ ...headers, location: path });
  for (const cookie of cookies) response.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers: response });
}

export async function createLocalStudy(origin, config = {}) {
  const root = config.root ?? join(process.env.LOCALAPPDATA ?? join(homedir(), ".local", "share"), "StudyTutor");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const auth = await createChatGPTAuth({ root, origin, ...config });
  const db = new DatabaseSync(join(root, "library.sqlite"));
  db.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
  db.exec(`CREATE TABLE IF NOT EXISTS local_lectures (
    owner TEXT NOT NULL, id TEXT NOT NULL, subject TEXT NOT NULL, class_title TEXT NOT NULL,
    title TEXT NOT NULL, filename TEXT NOT NULL, extension TEXT NOT NULL, contents BLOB NOT NULL,
    PRIMARY KEY(owner, id)
  );`);
  const reviews = sqliteAdapter(db);
  let models = [];
  let model;
  const choiceKey = { SESSION_KEY: b64(crypto.getRandomValues(new Uint8Array(32))) };
  function tutorEnvironment() {
    if (!model) throw new AppError(503, "Choose a model in Sync & settings.");
    return { ...choiceKey, OPENAI_MODEL: model, RESPOND_TO_TUTOR: payload => auth.respond(payload) };
  }
  const lecture = (owner, source) => db.prepare("SELECT * FROM local_lectures WHERE owner=? AND subject=? AND id=?")
    .get(owner, source?.subject ?? "", source?.fileId ?? "");
  async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (url.origin !== origin) return json({ error: "Use the local Study Tutor address." }, 403);
    if (request.method === "POST" && request.headers.get("origin") !== origin) return json({ error: "Request origin is not approved." }, 403);
    if (path === "/chatgpt/callback" && request.method === "GET") {
      try {
        const browser = await auth.finish(url.searchParams, getCookie(request, pendingCookie));
        models = [];
        model = undefined;
        return redirect("/#library", [browserCookie + "=" + browser + "; Max-Age=2592000; Path=/; HttpOnly; SameSite=Strict",
          pendingCookie + "=; Max-Age=0; Path=/chatgpt/callback; HttpOnly; SameSite=Lax"]);
      } catch (error) {
        const message = error instanceof AppError ? error.message : "Study Tutor could not complete the ChatGPT sign-in.";
        return redirect("/?chatgpt=" + encodeURIComponent(message) + "#library",
          [pendingCookie + "=; Max-Age=0; Path=/chatgpt/callback; HttpOnly; SameSite=Lax"]);
      }
    }
    if (!path.startsWith("/api/")) return null;
    const owner = auth.owner(getCookie(request, browserCookie));
    if (request.method === "POST" && path === "/api/local-signin") {
      const attempt = auth.start();
      return json({ destination: attempt.destination }, 200, {
        "set-cookie": pendingCookie + "=" + attempt.browser + "; Max-Age=600; Path=/chatgpt/callback; HttpOnly; SameSite=Lax",
      });
    }
    if (request.method === "GET" && path === "/api/status") {
      return json({ localChatGPT: true, connected: Boolean(owner && auth.signedIn), account: owner?.email,
        google: Boolean(owner), microsoft: false, tutor: Boolean(owner && auth.signedIn && model), demo: false });
    }
    if (!owner) return json({ error: "Sign in with ChatGPT in Sync & settings to open your local study space." }, 401);
    if (path === "/api/local-signout" && request.method === "POST") {
      const revoked = await auth.signOut();
      model = undefined;
      models = [];
      return json({ revoked }, 200, { "set-cookie": browserCookie + "=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict" });
    }
    if (path === "/api/local-models" && request.method === "GET") {
      models = await auth.models();
      if (!models.some(candidate => candidate.id === model)) {
        model = (models.find(candidate => candidate.id === "gpt-6.2-sol") ?? models.find(candidate => /^gpt-/.test(candidate.id)) ?? models[0])?.id;
      }
      return json({ items: models, selected: model });
    }
    if (path === "/api/local-models" && request.method === "POST") {
      const { selected } = await body(request);
      if (!models.some(candidate => candidate.id === selected)) throw new AppError(400, "Choose a model available to your plan.");
      model = selected;
      return json({ selected });
    }
    if (path === "/api/local-import" && request.method === "POST") {
      const classTitle = text(url.searchParams.get("class"), 150);
      const filename = text(url.searchParams.get("name"), 220);
      if (!classTitle || !filename || /[\x00-\x1F/\\]/.test(filename)) throw new AppError(400, "Choose a class and lecture file.");
      const extension = filename.split(".").at(-1).toLowerCase();
      if (!Object.hasOwn(mimeTypes, extension)) throw new AppError(415, "Choose a PDF, Word document, or text file.");
      const contents = await readBounded(request, 100_000_000);
      if (!contents.length || (extension === "pdf" && contents.subarray(0, 5).toString() !== "%PDF-")) {
        throw new AppError(422, "This lecture file is empty or unreadable.");
      }
      const title = filename.slice(0, -extension.length - 1) || filename;
      const subject = hash(classTitle.toLocaleLowerCase());
      const fileId = hash(subject + "/" + filename.toLocaleLowerCase());
      db.prepare(`INSERT INTO local_lectures VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(owner,id)
        DO UPDATE SET title=excluded.title, filename=excluded.filename, contents=excluded.contents, extension=excluded.extension`)
        .run(owner.id, fileId, subject, classTitle, title, filename, extension, contents);
      return json({ subjectId: subject, subjectTitle: classTitle });
    }
    if (path === "/api/saved-subjects" && request.method === "GET") {
      const items = db.prepare("SELECT subject AS id, min(class_title) AS title FROM local_lectures WHERE owner=? GROUP BY subject ORDER BY title COLLATE NOCASE")
        .all(owner.id);
      return json({ items, next: null });
    }
    if (path === "/api/saved-files" && request.method === "GET") {
      const entries = db.prepare("SELECT id, title, filename, extension FROM local_lectures WHERE owner=? AND subject=? ORDER BY title COLLATE NOCASE")
        .all(owner.id, url.searchParams.get("subject") ?? "");
      return json({ items: entries.map(row => ({ id: row.id, group: "file:" + row.id, title: row.filename,
        lectureTitle: row.title, titlePriority: 1, preview: row.extension === "pdf" ? "pdf" : row.extension === "txt" ? "text" : null,
        practiceRank: row.extension === "pdf" ? 1 : row.extension === "txt" ? 3 : 2 })), next: null });
    }
    if (path === "/api/saved-content" && request.method === "GET") {
      const file = lecture(owner.id, { subject: url.searchParams.get("subject"), fileId: url.searchParams.get("fileId") });
      if (!file) throw new AppError(404, "This local lecture could not be found.");
      const download = url.searchParams.has("download");
      if (!download && !["pdf", "txt"].includes(file.extension)) throw new AppError(415, "Download the Word document to read it.");
      const decoded = !download && file.extension === "txt" ? Buffer.from(file.contents).toString("utf8") : null;
      const filename = encodeURIComponent(file.filename.toWellFormed()).replace(/['()*]/g, char => "%" + char.charCodeAt(0).toString(16));
      return new Response(decoded === null ? file.contents : decoded.slice(0, 80000), { headers: { ...headers,
        "content-security-policy": "default-src 'none'; frame-ancestors 'self'",
        "content-type": download ? "application/octet-stream" : file.extension === "txt" ? "text/plain; charset=utf-8" : mimeTypes[file.extension],
        "content-disposition": download ? "attachment; filename*=UTF-8''" + filename : "inline",
        ...(decoded?.length > 80000 ? { "x-study-tutor-truncated": "true" } : {}),
      } });
    }
    if ((path === "/api/review" || path === "/api/review-source") && request.method === "GET") {
      if (path === "/api/review") return json(await reviewHistory(reviews, owner.id, Number(url.searchParams.get("before")) || null));
      const item = await findReview(reviews, owner.id, Number(url.searchParams.get("id")) || 0);
      if (!item) throw new AppError(404, "This review item is unavailable.");
      return json({ source: item.source });
    }
    if (request.method === "POST" && ["/api/tutor-check", "/api/question", "/api/feedback"].includes(path)) {
      const data = await body(request);
      if (data.aiConsent !== true) throw new AppError(400, "Allow ChatGPT to process the selected material first.");
      if (path === "/api/tutor-check") {
        await tutor(tutorEnvironment(), sample, {});
        return json({ ok: true });
      }
      const prior = data.reviewId ? await findReview(reviews, owner.id, data.reviewId) : null;
      if (data.reviewId && !prior) throw new AppError(404, "This review item is unavailable.");
      const source = prior?.source ?? { subject: text(data.subject, 100), fileId: text(data.fileId, 100) };
      const file = lecture(owner.id, source);
      if (!file) throw new AppError(404, "Choose a saved local lecture.");
      const format = practiceFormat(data.questionFormat);
      const contents = Buffer.from(file.contents);
      const material = file.extension === "txt" ?
        { type: "input_text", text: contents.toString("utf8").slice(0, 80000) } :
        { type: "input_file", filename: "Lecture." + file.extension,
          file_data: "data:" + mimeTypes[file.extension] + ";base64," + contents.toString("base64") };
      if (path === "/api/question") return json(await generatePracticeQuestion(tutorEnvironment(), owner.id, source, material,
        { prior, mock: data.mock === true, format, savedSet: data.savedSet === true, previousQuestions: practiceHistory(data.previousQuestions) }));
      const question = text(data.question, 2000);
      const answer = text(data.answer, 3000);
      const submission = text(data.submission, 100);
      if (!question || !answer || !submission) throw new AppError(400, "A question and answer are required.");
      const existing = await reviewBySubmission(reviews, owner.id, submission);
      if (existing) return json({ ...existing, saved: true });
      const result = format === "short-answer" ? await tutor(tutorEnvironment(), material, { question, answer, prior, assisted: data.assisted === true }) :
        await gradeChoice(choiceKey, owner.id, source, data);
      return json({ ...await addReview(reviews, owner.id, submission, prior?.chain ?? submission, source,
        file.title, file.class_title, question, result), saved: true });
    }
    return json({ error: "This action is unavailable in the local app." }, 404);
  }
  const route = async request => {
    try { return await handle(request); }
    catch (error) { return json({ error: error instanceof AppError ? error.message : "Study Tutor could not complete the local request." },
      error instanceof AppError ? error.status : 500); }
  };
  route.close = () => db.close();
  return route;
}
