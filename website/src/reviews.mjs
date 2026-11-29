const columns = `id, chain, reviewed_at AS reviewedAt, source, lecture_title AS lectureTitle,
  class_title AS classTitle, question, topic, assessment, feedback, evidence`;

const read = row => row ? { ...row, source: JSON.parse(row.source) } : null;

export async function findReview(db, owner, id) {
  return read(await db.prepare("SELECT " + columns + " FROM viva_reviews WHERE owner=? AND id=?").bind(owner, id).first());
}

export async function reviewBySubmission(db, owner, submission) {
  return read(await db.prepare("SELECT " + columns + " FROM viva_reviews WHERE owner=? AND submission=?")
    .bind(owner, submission).first());
}

export async function addReview(db, owner, submission, chain, source, lectureTitle, classTitle, question, result) {
  await db.prepare(`INSERT INTO viva_reviews
    (owner,submission,chain,reviewed_at,source,lecture_title,class_title,question,topic,assessment,feedback,evidence)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,submission) DO NOTHING`)
    .bind(owner, submission, chain, new Date().toISOString(), JSON.stringify(source), lectureTitle, classTitle, question,
      result.topic, result.assessment, result.feedback, result.evidence).run();
  return reviewBySubmission(db, owner, submission);
}

export async function reviewHistory(db, owner, before) {
  const { results } = await db.prepare(`SELECT ${columns} FROM viva_reviews
    WHERE owner=? AND id < ? ORDER BY id DESC LIMIT 26`).bind(owner, before ?? Number.MAX_SAFE_INTEGER).all();
  const items = results.slice(0, 25).map(read);
  const next = results.length > items.length ? items.at(-1).id : null;
  if (before) return { items, next };
  const { results: due } = await db.prepare(`SELECT ${columns} FROM viva_reviews AS current
    WHERE owner=? AND assessment='revisit' AND id=(
      SELECT id FROM viva_reviews AS newer WHERE newer.owner=current.owner AND newer.chain=current.chain
        AND newer.assessment!='insufficient' ORDER BY id DESC LIMIT 1
    ) ORDER BY id DESC LIMIT 25`).bind(owner).all();
  const { results: legacy } = await db.prepare("SELECT review AS feedback, reviewed_at AS reviewedAt FROM attempts WHERE owner=? ORDER BY reviewed_at DESC")
    .bind(owner).all();
  return { items, next, due: due.map(read), legacy, feedback: items[0]?.feedback ?? legacy[0]?.feedback };
}
