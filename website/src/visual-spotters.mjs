import { AppError } from "./oauth.mjs";
import { verifyOcrPdf } from "./sources.mjs";
import { guidedTopic, topicProgress } from "./guided-revision.mjs";

const reference = value => typeof value === "string" && /^[A-Za-z0-9._!~-]{1,110}$/.test(value);
const rectangle = value => Array.isArray(value) && value.length === 4 && value.every(Number.isFinite) &&
  value[0] >= 0 && value[1] >= 0 && value[2] >= 0.001 && value[3] >= 0.001 &&
  value[0] + value[2] <= 1.000001 && value[1] + value[3] <= 1.000001;

export async function listSpotters(db, owner, subject) {
  if (!reference(subject)) throw new AppError(400, "Choose a class first.");
  const [cards, reviews] = await db.batch([
    db.prepare(`SELECT v.id, v.file_id AS fileId, v.file_version AS version, v.file_title AS fileTitle, v.page,
      v.prompt, v.layout, v.topic, t.title AS topicTitle FROM visual_spotters v
      LEFT JOIN guided_topics t ON t.owner=v.owner AND t.id=v.topic WHERE v.owner=? AND v.subject=? ORDER BY v.rowid DESC`)
      .bind(owner, subject),
    db.prepare(`SELECT r.spotter, r.reviewed_at AS reviewedAt, r.outcome FROM visual_spotter_reviews r
      JOIN visual_spotters v ON v.owner=r.owner AND v.id=r.spotter WHERE v.owner=? AND v.subject=?
      ORDER BY r.reviewed_at, r.rowid`).bind(owner, subject),
  ]);
  const history = new Map();
  for (const event of reviews.results) {
    if (!history.has(event.spotter)) history.set(event.spotter, []);
    history.get(event.spotter).push(event);
  }
  return { items: cards.results.map(card => ({ ...card, ...JSON.parse(card.layout), layout: undefined,
    ...topicProgress(history.get(card.id) ?? []) })) };
}

export async function saveSpotter(env, owner, token, input) {
  const { id, subject, fileId, version, page, crop, masks, topic } = input ?? {};
  const prompt = typeof input?.prompt === "string" ? input.prompt.trim() : "";
  const answer = typeof input?.answer === "string" ? input.answer.trim() : "";
  if (!reference(id) || !reference(subject) || !reference(fileId) || typeof version !== "string" || !/^\d{1,30}$/.test(version) ||
      !Number.isSafeInteger(page) || page < 1 || page > 20000 || !prompt || prompt.length > 300 || !answer || answer.length > 1500 ||
      (crop !== null && !rectangle(crop)) || !Array.isArray(masks) || masks.length > 12 || !masks.every(rectangle) ||
      (!crop && !masks.length)) throw new AppError(400, "Enter a question, an answer, and at least one crop or mask.");
  const { DB: db } = env;
  if (topic) {
    const related = await guidedTopic(db, owner, topic);
    if (related.subject !== subject) throw new AppError(400, "Choose a revision topic in this class.");
  }
  const file = await verifyOcrPdf(env, owner, token, { subject, fileId }, version,
    "The PDF changed while you were editing. Open the current attachment and create the spotter again.");
  await db.prepare(`INSERT INTO visual_spotters
    (owner, subject, id, file_id, file_version, file_title, page, prompt, answer, layout, topic) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner,id) DO NOTHING`).bind(owner, subject, id, fileId, version, file.name, page, prompt, answer,
      JSON.stringify({ crop, masks }), topic || null).run();
  return { id };
}

async function ownedSpotter(db, owner, id) {
  if (!reference(id)) throw new AppError(400, "Choose a spotter first.");
  const card = await db.prepare("SELECT answer, topic FROM visual_spotters WHERE owner=? AND id=?").bind(owner, id).first();
  if (!card) throw new AppError(404, "This spotter is unavailable.");
  return card;
}

export async function revealSpotter(db, owner, id) {
  return { answer: (await ownedSpotter(db, owner, id)).answer };
}

export async function reviewSpotter(db, owner, { id, submission, outcome }) {
  if (!reference(submission) || !["independent", "assisted", "revisit"].includes(outcome)) throw new AppError(400, "Choose a recall result.");
  const card = await ownedSpotter(db, owner, id);
  const time = new Date().toISOString();
  const writes = [db.prepare(`INSERT INTO visual_spotter_reviews (owner, spotter, submission, reviewed_at, outcome) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(owner, spotter, submission) DO NOTHING`).bind(owner, id, submission, time, outcome)];
  if (card.topic) writes.push(db.prepare(`INSERT INTO guided_reviews (owner, topic, submission, reviewed_at, outcome, method)
    SELECT owner, ?, submission, reviewed_at, outcome, 'spotter' FROM visual_spotter_reviews WHERE owner=? AND spotter=? AND submission=?
    ON CONFLICT(owner, topic, submission) DO NOTHING`).bind(card.topic, owner, id, submission));
  await db.batch(writes);
  return { saved: true };
}
