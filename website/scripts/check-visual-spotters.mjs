import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { drawSpotter, normalizedRectangle } from "../public/visual-spotters.js";
import { addGuidedTopic, listGuidedTopics } from "../src/guided-revision.mjs";
import { listSpotters, revealSpotter, reviewSpotter, saveSpotter } from "../src/visual-spotters.mjs";

const database = new DatabaseSync(":memory:");
database.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
const DB = {
  prepare(sql) {
    const statement = database.prepare(sql);
    return { bind: (...args) => ({ first: async () => statement.get(...args), all: async () => ({ results: statement.all(...args) }),
      run: async () => statement.run(...args) }) };
  },
  batch: statements => Promise.all(statements.map(statement => statement.all())),
};
const owner = "owner@example.test";
for (const [key, id] of [["root", "root-folder"], ["section:sample", "class-id"], ["section:other", "other-class"]]) {
  database.prepare("INSERT INTO imports VALUES (?, ?, ?)").run(owner, key, id);
}
const topic = await addGuidedTopic(DB, owner, "class-id", "Spotter topic");
const wrongTopic = await addGuidedTopic(DB, owner, "other-class", "Other topic");
let fileVersion = "3";
globalThis.fetch = async (url, { headers }) => {
  assert.equal(headers.get("authorization"), "Bearer fixture-token");
  const target = new URL(url);
  if (target.pathname.endsWith("/class-id")) return Response.json({ id: "class-id", parents: ["root-folder"], mimeType: "application/vnd.google-apps.folder" });
  assert.match(target.pathname, /\/pdf-id$/);
  return Response.json({ id: "pdf-id", name: "Fictional PDF", parents: ["class-id"], version: fileVersion, mimeType: "application/pdf" });
};
const deck = { id: "spotter-id", subject: "class-id", fileId: "pdf-id", version: "3", page: 2, prompt: "What does the label show?",
  answer: "An example marker.", crop: [0.2, 0.25, 0.65, 0.65], masks: [[0.3, 0.35, 0.25, 0.2]], topic: topic.id };
const save = payload => saveSpotter({ DB }, owner, "fixture-token", payload);
await assert.rejects(save({ ...deck, crop: null, masks: [] }), /crop or mask/);
await assert.rejects(save({ ...deck, masks: [[0.9, 0, 0.2, 1]] }), /crop or mask/);
await assert.rejects(save({ ...deck, topic: wrongTopic.id }), /in this class/);
fileVersion = "4";
await assert.rejects(save(deck), /PDF changed/);
fileVersion = "3";
await save(deck);
await save(deck);
const listed = await listSpotters(DB, owner, "class-id");
assert.equal(listed.items.length, 1);
assert.deepEqual(listed.items[0].masks, deck.masks);
assert.equal(listed.items[0].answer, undefined);
assert.equal(listed.items[0].page, 2);
assert.equal(listed.items[0].outcome, "untested");
assert.deepEqual(await revealSpotter(DB, owner, deck.id), { answer: deck.answer });
await assert.rejects(revealSpotter(DB, "other@example.test", deck.id), /unavailable/);
const review = { id: deck.id, submission: "attempt-id", outcome: "assisted" };
await reviewSpotter(DB, owner, review);
await reviewSpotter(DB, owner, { ...review, outcome: "independent" });
const [scheduled] = (await listSpotters(DB, owner, "class-id")).items;
const [guided] = (await listGuidedTopics(DB, owner, "class-id")).items;
assert.equal(scheduled.outcome, "assisted");
assert.equal(scheduled.due, guided.due);
assert.equal(guided.method, "spotter");

assert.deepEqual(normalizedRectangle({ x: -5, y: 20, width: 55, height: 40 }, 100, 100).slice(0, 3), [0, 0.2, 0.5]);
assert.equal(normalizedRectangle({ x: 20, y: 20, width: 0, height: 40 }, 100, 100), null);
const calls = [];
const page = { width: 800, height: 600 };
const canvas = { getContext: () => ({ drawImage: (...args) => calls.push(args), fillRect: (...args) => calls.push(args) }) };
const layout = { crop: [0.25, 0.25, 0.5, 0.5], masks: [[0.375, 0.375, 0.125, 0.125]] };
drawSpotter(canvas, page, layout);
assert.equal(canvas.width, 400);
assert.equal(canvas.height, 300);
assert.deepEqual(calls[1], [100, 75, 100, 75]);
calls.length = 0;
drawSpotter(canvas, page, layout, true);
assert.equal(calls.length, 1);
console.log("Passed crop and mask geometry, version checks, answer reveal, owner isolation, idempotency, and linked FSRS review.");
