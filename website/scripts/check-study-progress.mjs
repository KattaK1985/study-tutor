import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createProgressSync } from "../public/study-progress.js";
import { loadProgress, progressHeads, saveProgress } from "../src/study-progress.mjs";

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
const exam = [{ question: "Which is a primary tooth?", options: ["55", "16"], answer: "55", verified: true, source: "Sample" }];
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

const first = browser(new Map([["quiz", draft("55")], [bankRecord, exam]]));
const second = browser();
await first.sync();
await second.sync();
assert.deepEqual(second.values.get(bankRecord), exam);
assert.deepEqual(second.values.get("quiz"), draft("55"));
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
console.log("Passed browser migration, second-device resume and answer keys, conflict preservation, retry and quiz completion.");
