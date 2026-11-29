import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createProgressSync } from "../public/study-progress.js";
import { loadProgress, progressHeads, saveProgress } from "../src/study-progress.mjs";
import { guidePassages, guideRecord, rateFlashcard, dueFlashcards } from "../public/study-tools.js";
import { explainClassSources } from "../src/worker.mjs";

const database = new DatabaseSync(":memory:");
database.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
const DB = {
  prepare(sql) {
    const statement = database.prepare(sql);
    return { bind: (...args) => ({ first: async () => statement.get(...args), all: async () => ({ results: statement.all(...args) }),
      run: async () => ({ meta: statement.run(...args) }) }) };
  },
  async batch(statements) {
    database.exec("BEGIN");
    try {
      for (const statement of statements) await statement.run();
      database.exec("COMMIT");
    } catch (error) { database.exec("ROLLBACK"); throw error; }
  },
};
const files = new Map();
let nextId = 1;
globalThis.fetch = async (url, { method = "GET", body, headers }) => {
  assert.equal(headers.get("authorization"), "Bearer fake-drive");
  const target = new URL(url);
  assert.equal(target.hostname, "www.googleapis.com");
  const id = target.pathname.split("/").at(-1);
  if (id === "generateIds") return Response.json({ ids: ["file-" + nextId++] });
  if (method === "GET") {
    const file = files.get(id);
    if (!file) return new Response(null, { status: 404 });
    return Response.json(target.searchParams.get("alt") === "media" ? file.value : file.metadata);
  }
  if (target.searchParams.get("uploadType") === "multipart") {
    const [, metadataPart, dataPart] = (await body.text()).split("\r\n\r\n");
    const metadata = JSON.parse(metadataPart.split("\r\n")[0]);
    const value = JSON.parse(dataPart.split("\r\n")[0]);
    const fileId = metadata.id ?? id;
    files.set(fileId, { metadata: { ...files.get(fileId)?.metadata, ...metadata, id: fileId }, value });
    return Response.json({ id: fileId });
  }
  const metadata = JSON.parse(body);
  if (files.has(metadata.id)) return new Response(null, { status: 409 });
  files.set(metadata.id, { metadata });
  return Response.json(metadata);
};

const owner = "owner@example.test";
const token = "fake-drive";
const bankRecord = "bank:odp3";
const deckRecord = "decks:odp3";
const savedGuide = guideRecord("odp3", "fictional-lecture");
const exam = [{ question: "Which is a primary tooth?", options: ["55", "16"], answer: "55", verified: true, source: "Sample" }];
const now = new Date("2026-11-29T10:00:00Z");
const card = { id: crypto.randomUUID(), front: exam[0].question, back: exam[0].answer, schedule: null };
const rated = { ...card, schedule: JSON.parse(JSON.stringify(rateFlashcard(null, "good", now))) };
assert.deepEqual(dueFlashcards([card, rated], now.getTime()), [card]);
assert.ok(rateFlashcard(rated.schedule, "good", new Date(rated.schedule.due)).reps > 1);
const decks = [{ id: crypto.randomUUID(), title: "Fictional study deck", cards: [rated] }];
const passages = Array.from({ length: 20 }, (_, index) => ({ page: index + 1,
  text: `Fictional page ${index + 1}. The sample definitions describe the training materials, the simulation, and its limitations.` }));
const sampled = guidePassages(passages);
assert.equal(sampled.length, 16);
assert.equal(sampled[0].page, 1);
assert.equal(sampled.at(-1).page, 20);
let guideCalls = 0;
const guideEnv = { WORKERS_AI_MODEL: "sample", AI: { async run(model, input) {
  guideCalls++;
  assert.ok(input.messages[1].content.includes("study guide in Spanish"));
  return { response: { points: [{ claim: "Concepto de prueba", source: 2, quote: sampled[1].text },
    { claim: "Unsupported", source: 17, quote: sampled[1].text }] } };
} } };
const payload = { aiConsent: true, aiProvider: "cloudflare", language: "es", excerpts: sampled.map(row => row.text) };
await assert.rejects(explainClassSources(guideEnv, { ...payload, aiConsent: false }, true), /Allow AI/);
const { points } = await explainClassSources(guideEnv, payload, true);
assert.equal(points.length, 1);
const guide = { version: "file-v1", sampledPages: 16, readablePages: 20,
  points: points.map(point => ({ claim: point.claim, quote: point.quote, page: sampled[point.source - 1].page })) };
const draft = answer => ({ generation: { title: "Sample", sources: [], bank: exam, problems: [{ question: exam[0].question, answer }] } });
let loseNextReply = false;
let saveCount = 0;
const call = async (path, payload) => {
  if (payload) {
    const reply = await saveProgress({ DB }, owner, token, payload);
    saveCount++;
    if (loseNextReply) {
      loseNextReply = false;
      throw new Error("Simulated disconnect");
    }
    return reply;
  }
  const { searchParams } = new URL(path, "https://study.example.test");
  return searchParams.has("record") ? loadProgress(DB, owner, token, searchParams.get("record"), searchParams.get("revision")) :
    { items: await progressHeads(DB, owner) };
};

function browser(values = new Map()) {
  const local = new Map();
  let message = "";
  let alternatives;
  const sync = createProgressSync({ call, storage: { getItem: key => local.get(key), setItem: (key, value) => local.set(key, value) },
    records: () => values.keys(), read: record => values.get(record) ?? null,
    write: (record, value) => values.set(record, value), editing: () => false,
    update: (status, conflicts) => { message = status; alternatives = new Map(conflicts); } });
  return { ...sync, values, message: () => message, conflicts: () => alternatives };
}

const first = browser(new Map([["quiz", draft("55")], [bankRecord, exam], [deckRecord, decks], [savedGuide, guide]]));
const second = browser();
await first.sync();
await second.sync();
assert.deepEqual(second.values.get(bankRecord), exam);
assert.deepEqual(second.values.get("quiz"), draft("55"));
assert.deepEqual(second.values.get(deckRecord), decks);
assert.deepEqual(second.values.get(savedGuide), guide);
assert.equal(guideCalls, 1, "Reopening a saved guide on another device does not call the model");
await assert.rejects(saveProgress({ DB }, owner, token, {
  record: savedGuide, revision: crypto.randomUUID(), parents: [], value: { ...guide, sampledPages: 25 },
}), /Invalid saved study progress/);
const folder = [...files.values()].find(file => file.metadata.name === "Study Progress");
assert.equal(files.get(folder.metadata.parents[0]).metadata.name, "Study Tutor");
assert.ok([...files.values()].filter(file => file.value).every(file => file.metadata.parents.includes(folder.metadata.id)));
const countAfterMigration = saveCount;
first.changed("quiz");
await first.sync();
assert.equal(saveCount, countAfterMigration, "An unchanged draft does not create a new version");
first.values.set("quiz", draft("from laptop"));
first.changed("quiz");
second.values.set("quiz", draft("from iPad"));
second.changed("quiz");
await first.sync();
await second.sync();
await first.sync();
assert.equal(first.conflicts().get("quiz").length, 2);
assert.equal(second.conflicts().get("quiz").length, 2);
const selected = first.conflicts().get("quiz")[0].revision;
const chosen = (await loadProgress(DB, owner, token, "quiz", selected)).value;
await first.choose("quiz", selected);
await first.sync();
await second.sync();
assert.deepEqual(second.values.get("quiz"), chosen);
assert.equal(second.conflicts().size, 0);
assert.deepEqual((await loadProgress(DB, owner, token, "quiz", selected)).value, chosen);
first.values.set("quiz", null);
first.changed("quiz");
loseNextReply = true;
await first.sync();
assert.match(first.message(), /Drive sync paused/);
const fileCount = files.size;
await first.sync();
assert.equal(files.size, fileCount, "Retrying uploads after a lost response is idempotent");
await second.sync();
assert.equal(second.values.get("quiz"), null);
assert.deepEqual(await progressHeads(DB, "other@example.test"), []);
await assert.rejects(loadProgress(DB, "other@example.test", token, "quiz", selected), /not found/);
console.log("Passed browser migration, private flashcard and guide sync, scheduling, cited guide reuse, conflicts, and retry.");
