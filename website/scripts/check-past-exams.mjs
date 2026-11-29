import assert from "node:assert/strict";
import { matchPastExamKey, readPastExam, readPastExamKey } from "../public/past-exams.js";

const choices = "A. First choice\nC. Third choice";
const exam = await readPastExam(null, `2. First prompt\n${choices}\n5. Second prompt\n${choices}\n8. Short answer prompt`, {});
const key = await readPastExamKey(null, "Q8: An exact answer\n2-C\n5. B\n9. A", {});
const merged = matchPastExamKey(exam, key);
assert.deepEqual(merged.questions.map(row => row.number), [2, 5, 8]);
assert.deepEqual(merged.questions.map(row => row.answer), ["Third choice", "", "An exact answer"]);
assert.deepEqual([merged.matched, merged.unmatched], [2, 2]);
assert.ok(merged.questions.every(row => !row.verified));

const csvExam = new File(["Number,Question,C,A,Answer\n7,CSV prompt,Third choice,First choice,\n8,Conflict,Third choice,First choice,A"], "questions.csv");
const csvKey = new File(["Número,Respuesta\n8,C\n7,A"], "key.csv");
const csvRows = await readPastExam(csvExam, "", {});
const csvAnswers = await readPastExamKey(csvKey, "", {});
const csv = matchPastExamKey(csvRows, csvAnswers);
assert.deepEqual(csv.questions.map(row => row.answer), ["First choice", "A"]);
assert.deepEqual(csv.questions.map(row => Boolean(row.matchedKey)), [true, false]);
assert.equal(matchPastExamKey([exam[0], exam[0]], key).matched, 0);
assert.equal(matchPastExamKey(exam, [{ number: 2, answer: "A" }, { number: 2, answer: "C" }]).matched, 0);
assert.equal(matchPastExamKey(await readPastExam(null, "Unnumbered prompt", {}), key).matched, 0);
assert.deepEqual(await readPastExamKey(null, "Answer key\nNo numbered entries", {}), []);
await assert.rejects(readPastExamKey(new File(["Answer\nB"], "bad.csv"), "", {}), /Number and Answer/);
console.log("Passed separate exam and key imports, exact number matching, choice mapping, and conflict handling.");
