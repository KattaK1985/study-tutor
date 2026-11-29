import { createEmptyCard, fsrs, Rating } from "ts-fsrs";
import { AppError } from "./oauth.mjs";

const scheduler = fsrs({ enable_fuzz: false, enable_short_term: false });
const ratings = new Map([["revisit", Rating.Again], ["assisted", Rating.Hard], ["independent", Rating.Good]]);
const reference = value => typeof value === "string" && /^[a-zA-Z0-9._!~-]{1,110}$/.test(value);

export function topicProgress(events) {
  if (!events.length) return { outcome: "untested", due: null, method: null };
  let card = createEmptyCard(new Date(events[0].reviewedAt));
  for (const event of events) card = scheduler.next(card, new Date(event.reviewedAt), ratings.get(event.outcome)).card;
  const { outcome, method } = events.at(-1);
  return { outcome, method, due: card.due.toISOString() };
}

export async function guidedTopic(db, owner, id) {
  if (!reference(id)) throw new AppError(400, "Choose a revision topic first.");
  const topic = await db.prepare("SELECT id, subject, title FROM guided_topics WHERE owner=? AND id=?").bind(owner, id).first();
  if (!topic) throw new AppError(404, "This revision topic is unavailable.");
  return topic;
}

export async function listGuidedTopics(db, owner, subject) {
  if (!reference(subject)) throw new AppError(400, "Choose a class first.");
  const [topics, attempts, questions] = await db.batch([
    db.prepare("SELECT id, title FROM guided_topics WHERE owner=? AND subject=? ORDER BY title COLLATE NOCASE").bind(owner, subject),
    db.prepare(`SELECT r.topic, r.reviewed_at AS reviewedAt, r.outcome, r.method FROM guided_reviews r
      JOIN guided_topics t ON t.owner=r.owner AND t.id=r.topic WHERE t.owner=? AND t.subject=?
      ORDER BY r.reviewed_at, r.rowid`).bind(owner, subject),
    db.prepare(`SELECT question, topic, feedback, evidence FROM viva_reviews WHERE owner=? AND assessment!='insufficient'
      AND json_extract(source, '$.subject')=? ORDER BY id DESC LIMIT 60`).bind(owner, subject),
  ]);
  const history = new Map();
  for (const event of attempts.results) {
    if (!history.has(event.topic)) history.set(event.topic, []);
    history.get(event.topic).push(event);
  }
  return { items: topics.results.map(topic => ({ ...topic, ...topicProgress(history.get(topic.id) ?? []) })), questions: questions.results };
}

export async function addGuidedTopic(db, owner, subject, title) {
  title = typeof title === "string" ? title.trim().replace(/\s+/g, " ") : "";
  if (!reference(subject) || !title || title.length > 120) throw new AppError(400, "Enter a revision topic of up to 120 characters.");
  const knownClass = await db.prepare("SELECT 1 FROM imports WHERE owner=? AND drive_id=? AND source LIKE 'section:%'")
    .bind(owner, subject).first();
  if (!knownClass) throw new AppError(404, "This class is unavailable.");
  const key = title.normalize("NFKC").toLowerCase();
  await db.prepare(`INSERT INTO guided_topics (owner, subject, id, title, title_key) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(owner, subject, title_key) DO NOTHING`).bind(owner, subject, crypto.randomUUID(), title, key).run();
  return db.prepare("SELECT id, title FROM guided_topics WHERE owner=? AND subject=? AND title_key=?").bind(owner, subject, key).first();
}

export async function recordGuidedReview(db, owner, topic, submission, outcome, method) {
  if (!reference(submission) || !ratings.has(outcome) || !["exam", "self", "viva"].includes(method)) {
    throw new AppError(400, "Choose a valid revision result.");
  }
  await db.prepare(`INSERT INTO guided_reviews (owner, topic, submission, reviewed_at, outcome, method) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner, topic, submission) DO NOTHING`).bind(owner, topic.id, submission, new Date().toISOString(), outcome, method).run();
  return { saved: true };
}

export async function recordGuidedViva(db, owner, topic, submission, review, assisted) {
  if (!topic || review.source.subject !== topic.subject || review.assessment === "insufficient") return false;
  const outcome = assisted ? "assisted" : review.assessment === "demonstrated" ? "independent" : "revisit";
  await recordGuidedReview(db, owner, topic, submission, outcome, "viva");
  return true;
}
