import { AppError } from "./oauth.mjs";
import { readStudyProgress, writeStudyProgress } from "./sources.mjs";

const validRecord = record => typeof record === "string" &&
  /^(quiz|(?:bank|decks):[A-Za-z0-9._!~-]{1,110}|guide:[A-Za-z0-9._!~-]{1,110}:[A-Za-z0-9._!~-]{1,500})$/.test(record);
const validRevision = revision => typeof revision === "string" && /^[a-f0-9-]{36}$/.test(revision);
const text = (value, max) => typeof value === "string" && value.length <= max && Boolean(value.trim());
const date = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const positiveInteger = value => Number.isInteger(value) && value > 0;

function validSchedule(value) {
  return value === null || value && date(value.due) && date(value.last_review) &&
    ["stability", "difficulty", "elapsed_days", "scheduled_days", "learning_steps", "reps", "lapses", "state"]
      .every(field => Number.isFinite(value[field]));
}

function validValue(record, value) {
  if (record.startsWith("decks:")) {
    return Array.isArray(value) && value.length <= 30 && value.every(deck =>
      deck && validRevision(deck.id) && text(deck.title, 100) && Array.isArray(deck.cards) && deck.cards.every(card =>
        card && validRevision(card.id) && text(card.front, 3000) && text(card.back, 3600) && validSchedule(card.schedule))) &&
      value.reduce((sum, deck) => sum + deck.cards.length, 0) <= 200;
  }
  if (record.startsWith("guide:")) {
    return value && typeof value.version === "string" && value.version.length <= 250 &&
      positiveInteger(value.sampledPages) && value.sampledPages <= 16 &&
      positiveInteger(value.readablePages) && value.sampledPages <= value.readablePages &&
      Array.isArray(value.points) && value.points.length > 0 && value.points.length <= 8 &&
      value.points.every(point => point && positiveInteger(point.page) && text(point.claim, 600) && text(point.quote, 450));
  }
  if (record !== "quiz") return Array.isArray(value) && value.every(row => row && typeof row.question === "string" &&
    Array.isArray(row.options) && row.options.every(option => typeof option === "string") &&
    typeof row.answer === "string" && typeof row.source === "string" && typeof row.verified === "boolean");
  if (value === null) return true;
  const generation = value?.generation;
  return Array.isArray(generation?.problems) && generation.problems.length > 0 && generation.problems.length <= 50 &&
    Array.isArray(generation.sources) && Array.isArray(generation.bank) && typeof generation.title === "string";
}

export async function progressHeads(db, owner) {
  const { results } = await db.prepare(`SELECT record, revision, saved_at AS savedAt FROM study_progress_versions
    WHERE owner=? AND superseded=0 ORDER BY saved_at DESC, revision DESC`).bind(owner).all();
  return results;
}

function findVersion(db, owner, record, revision) {
  return db.prepare("SELECT drive_id FROM study_progress_versions WHERE owner=? AND record=? AND revision=?")
    .bind(owner, record, revision).first();
}

export async function loadProgress(db, owner, token, record, revision) {
  if (!validRecord(record) || !validRevision(revision)) throw new AppError(400, "Invalid saved study progress reference.");
  const row = await findVersion(db, owner, record, revision);
  if (!row) throw new AppError(404, "This study progress version was not found.");
  const saved = await readStudyProgress(token, row.drive_id);
  if (saved?.schema !== 1 || saved.record !== record || saved.revision !== revision || !validValue(record, saved.value)) {
    throw new AppError(422, "This study progress file could not be read.");
  }
  return { value: saved.value };
}

export async function saveProgress(env, owner, token, input) {
  const { record, revision, parents, value } = input ?? {};
  if (!validRecord(record) || !validRevision(revision) || !Array.isArray(parents) || parents.length > 50 ||
      new Set(parents).size !== parents.length || parents.some(parent => !validRevision(parent) || parent === revision) ||
      !validValue(record, value)) throw new AppError(400, "Invalid saved study progress.");
  const { DB: db } = env;
  if (await findVersion(db, owner, record, revision)) return { revision };
  const known = await Promise.all(parents.map(parent => findVersion(db, owner, record, parent)));
  if (known.some(parent => !parent)) throw new AppError(409, "Refresh study progress before syncing these changes.");
  const version = { schema: 1, record, revision, parents, value };
  const file = await writeStudyProgress(env, owner, token, version, JSON.stringify(version));
  // Publish only after Drive has the snapshot. A concurrent edit only supersedes versions it actually saw.
  const insert = db.prepare(`INSERT INTO study_progress_versions (owner, record, revision, drive_id, saved_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner, record, revision) DO NOTHING`)
    .bind(owner, record, revision, file.id, new Date().toISOString());
  const writes = [insert];
  if (parents.length) {
    const placeholders = parents.map(() => "?").join(",");
    writes.push(db.prepare(`UPDATE study_progress_versions SET superseded=1
      WHERE owner=? AND record=? AND revision IN (${placeholders}) AND EXISTS (
        SELECT 1 FROM study_progress_versions WHERE owner=? AND record=? AND revision=? AND drive_id=?
      )`).bind(owner, record, ...parents, owner, record, revision, file.id));
  }
  await db.batch(writes);
  return { revision };
}
