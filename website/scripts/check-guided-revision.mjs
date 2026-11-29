import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { relevantQuestions } from "../public/guided-revision.js";
import { addGuidedTopic, guidedTopic, listGuidedTopics, recordGuidedReview, recordGuidedViva, topicProgress } from "../src/guided-revision.mjs";
import { generatePracticeQuestion } from "../src/worker.mjs";

const database = new DatabaseSync(":memory:");
database.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
const db = {
  prepare(sql) {
    const statement = database.prepare(sql);
    return { bind: (...args) => ({ first: async () => statement.get(...args), all: async () => ({ results: statement.all(...args) }),
      run: async () => statement.run(...args) }) };
  },
  batch: statements => Promise.all(statements.map(statement => statement.all())),
};
const owner = "owner@example.invalid";
database.prepare("INSERT INTO imports VALUES (?, ?, ?)").run(owner, "section:sample", "odontopediatria");
const title = "Prótesis pediátrica";
const created = await addGuidedTopic(db, owner, "odontopediatria", title);
assert.equal((await addGuidedTopic(db, owner, "odontopediatria", " prótesis   pediátrica ")).id, created.id);
await assert.rejects(guidedTopic(db, "other@example.invalid", created.id), /unavailable/);
await assert.rejects(addGuidedTopic(db, owner, "unrelated-class", title), /unavailable/);
const topic = await guidedTopic(db, owner, created.id);
const get = async () => (await listGuidedTopics(db, owner, "odontopediatria")).items[0];
assert.deepEqual(await get(), { ...created, outcome: "untested", due: null, method: null });

const now = "2026-11-29T08:00:00.000Z";
const due = ["revisit", "assisted", "independent"].map(outcome => topicProgress([{ reviewedAt: now, outcome, method: "self" }]).due);
assert.ok(due[0] < due[1] && due[1] < due[2]);
await recordGuidedReview(db, owner, topic, "exam-one", "independent", "exam");
await recordGuidedReview(db, owner, topic, "exam-one", "revisit", "exam");
assert.equal((await get()).outcome, "independent");
assert.equal((await get()).method, "exam");
assert.equal(await recordGuidedViva(db, owner, topic, "viva-one", { source: { subject: "another" }, assessment: "demonstrated" }, false), false);
assert.equal(await recordGuidedViva(db, owner, topic, "viva-one", { source: { subject: topic.subject }, assessment: "insufficient" }, false), false);
assert.equal(await recordGuidedViva(db, owner, topic, "viva-one", { source: { subject: topic.subject }, assessment: "revisit" }, true), true);
assert.equal((await get()).outcome, "assisted");
assert.equal((await get()).method, "viva");
assert.equal(database.prepare("SELECT count(*) AS total FROM guided_reviews").get().total, 2);

const match = { question: "¿Cuándo valorar una protesis pediatrica?", verified: true };
assert.deepEqual(relevantQuestions(title, [match, { question: "¿Dónde se coloca una prótesis fija?" }]), [match]);
let generated = 0;
const guideEvidence = "En el simulador, las protesis pediátricas se ajustan al modelo de estudio.";
const guideMaterial = { type: "input_text", text: guideEvidence + " El incremento de composite se mide en milímetros." };
const valid = { supported: true, question: "¿A qué se ajustan las prótesis pediátricas en el simulador?", evidence: guideEvidence, hint: "Piensa en el modelo." };
let response = valid;
const env = { OPENAI_API_KEY: "fixture", OPENAI_MODEL: "fixture", RESPOND_TO_TUTOR: async request => {
  generated++;
  assert.match(request.input[0].content.at(-1).text, /Test only this requested topic.*Prótesis pediátrica/);
  assert.ok(request.text.format.schema.required.includes("evidence"));
  return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(response) }] }] });
} };
const guidedSource = { subject: topic.subject, fileId: "sample" };
const generate = (material = guideMaterial, focus = topic.title) => generatePracticeQuestion(env, owner, guidedSource, material, { focus });
for (const focus of ["Ángulo SNA", "Ortodoncia interceptiva"]) await assert.rejects(generate(guideMaterial, focus), { status: 422 });
await assert.rejects(generate({ type: "input_text", text: "Title=Prótesis pediátrica\n# Prótesis pediátrica\nOtro contenido disponible." }), { status: 422 });
await assert.rejects(generate({ type: "input_text", text: "> - **Título** : Prótesis pediátrica\nOtro contenido disponible." }), { status: 422 });
assert.equal(generated, 0);
assert.equal((await generate()).question, valid.question);
assert.equal(generated, 1);
for (response of [
  { ...valid, question: "¿Cómo se mide el incremento de composite?" },
  { ...valid, evidence: "El incremento de composite se mide en milímetros." },
  { ...valid, evidence: "Estas prótesis pediátricas se entregan sin comprobar el ajuste." },
]) await assert.rejects(generate(), { status: 422 });
const unsupportedDoc = { type: "input_file", filename: "lecture.pdf" };
await assert.rejects(generate(unsupportedDoc), { status: 422, code: "pdf_needs_ocr" });
console.log("Passed topic creation, reuse matching, FSRS dates, verified and assisted outcomes, duplicate safety, and focused Viva.");
