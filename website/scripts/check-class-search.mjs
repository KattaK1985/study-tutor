import assert from "node:assert/strict";
import { indexPassages, splitPassage } from "../public/class-search.js";
import { explainClassSources } from "../src/worker.mjs";

const passage = "El mantenedor de espacio conserva la longitud de la arcada.";
const find = indexPassages([
  { text: passage, page: 4 },
  { text: "La prótesis debe ajustarse al modelo de estudio.", first: 2, last: 3 },
]);
assert.equal(find("¿Cuándo usar un mantenedor?")[0].page, 4);
assert.equal(find("protesis")[0].first, 2);
assert.deepEqual(find("radiolucidez"), []);
assert.deepEqual(indexPassages([])("mantenedor"), []);
assert.ok(splitPassage("prótesis infantil ".repeat(300)).every(part => part.length <= 1150));

let calls = 0;
const env = {
  WORKERS_AI_MODEL: "fixture-model",
  AI: { async run(model, input) {
    calls++;
    assert.equal(model, "fixture-model");
    assert.ok(input.messages[1].content.includes(passage));
    assert.ok(input.messages[1].content.includes("¿Qué conserva?"));
    return { response: { points: [
      { claim: "Conserva la longitud de la arcada.", source: 1, quote: passage },
      { claim: "Wrong source", source: 2, quote: passage },
      { claim: "Invented quote", source: 1, quote: "Indicado en absolutamente todas las situaciones." },
    ] } };
  } },
};
const request = { aiConsent: true, aiProvider: "cloudflare", question: "¿Qué conserva?", excerpts: [passage] };
await assert.rejects(explainClassSources(env, { ...request, aiConsent: false }), /Allow AI/);
await assert.rejects(explainClassSources(env, { ...request, excerpts: [] }), /search for lecture excerpts/);
assert.equal(calls, 0);
assert.deepEqual(await explainClassSources(env, request), { points: [{ claim: "Conserva la longitud de la arcada.", source: 1, quote: passage }] });
assert.equal(calls, 1);
console.log("Passed accent-insensitive MiniSearch ranking, page and paragraph preservation, consent and exact quote validation.");
