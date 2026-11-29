import { createEmptyCard, fsrs, Rating } from "./ocr/fsrs.mjs";

const scheduler = fsrs({ enable_fuzz: false, enable_short_term: false });
const ratings = { again: Rating.Again, hard: Rating.Hard, good: Rating.Good, easy: Rating.Easy };

export function rateFlashcard(schedule, rating, now = new Date()) {
  const card = schedule ? { ...schedule, due: new Date(schedule.due), last_review: new Date(schedule.last_review) } : createEmptyCard(now);
  return scheduler.next(card, now, ratings[rating]).card;
}

export function dueFlashcards(cards, now = Date.now()) {
  return cards.filter(card => !card.schedule || Date.parse(card.schedule.due) <= now)
    .sort((a, b) => (a.schedule ? Date.parse(a.schedule.due) : 0) - (b.schedule ? Date.parse(b.schedule.due) : 0));
}

export function guidePassages(passages, maximum = 16) {
  // Take one substantial passage from each selected page before adding more from any page.
  const pages = new Map();
  for (const passage of passages) {
    if (passage.text.length < 85) continue;
    if (!pages.has(passage.page)) pages.set(passage.page, []);
    pages.get(passage.page).push(passage);
  }
  const groups = [...pages.values()];
  if (groups.length >= maximum) {
    return Array.from({ length: maximum }, (_, index) => groups[Math.round(index * (groups.length - 1) / (maximum - 1))][0]);
  }
  const selected = [];
  for (let depth = 0; selected.length < maximum; depth++) {
    const batch = groups.flatMap(group => group[depth] ? [group[depth]] : []);
    if (!batch.length) break;
    selected.push(...batch.slice(0, maximum - selected.length));
  }
  return selected.sort((a, b) => a.page - b.page);
}

export const guideRecord = (subject, fileId) => `guide:${subject}:${fileId}`;

export function setupFlashcards({ subject, read, save, sources }) {
  const el = id => document.getElementById("flashcard-" + id);
  const deckSelect = el("deck");
  const form = el("form");
  const deckForm = el("deck-form");
  const review = el("review");
  const report = message => { el("status").textContent = message; };
  let classId;
  let selected;
  let cardId;
  let editingDeck;
  let queue = [];
  let current;

  function decks() { return read("decks:" + classId) ?? []; }
  function deck() { return decks().find(item => item.id === selected); }
  function persist(value) {
    try { save("decks:" + classId, value); }
    catch (error) { report(error.message); return false; }
    return true;
  }
  function replaceDeck(updated) {
    return persist(decks().map(item => item.id === selected ? updated : item));
  }
  function closeEditors() {
    form.hidden = deckForm.hidden = review.hidden = true;
    deckSelect.disabled = el("new-deck").disabled = false;
    current = undefined;
    queue = [];
  }
  function render() {
    const activeClass = subject();
    if (classId !== activeClass) {
      classId = activeClass;
      selected = undefined;
      closeEditors();
      report("");
    }
    if (!classId) return;
    const items = decks();
    selected = items.find(item => item.id === selected)?.id ?? items[0]?.id;
    deckSelect.replaceChildren(...(items.length ? items.map(item => new Option(item.title, item.id)) : [new Option("No decks yet", "")]));
    deckSelect.value = selected ?? "";
    const active = items.find(item => item.id === selected);
    el("actions").hidden = !active;
    el("study").disabled = !active || !dueFlashcards(active.cards).length;
    el("list").replaceChildren(...(active?.cards ?? []).map(card => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "quiet";
      button.textContent = card.front.replace(/\s+/g, " ").slice(0, 135);
      button.dataset.keepLanguage = "";
      button.addEventListener("click", () => openCard(card));
      item.append(button);
      return item;
    }));
  }
  function openCard(card) {
    closeEditors();
    if (!deck()) return;
    cardId = card?.id;
    const suggestions = sources(classId);
    el("source").replaceChildren(new Option("Write a card", ""), ...suggestions.map((item, index) =>
      new Option(item.type + " · " + item.front.replace(/\s+/g, " ").slice(0, 115), String(index))));
    el("source").onchange = () => {
      const item = suggestions[el("source").value];
      if (!item) return;
      el("front").value = item.front.slice(0, 3000);
      el("back").value = item.back.slice(0, 3600);
    };
    el("front").value = card?.front ?? "";
    el("back").value = card?.back ?? "";
    el("source").disabled = Boolean(card);
    el("remove").hidden = !card;
    deckSelect.disabled = true;
    form.hidden = false;
    el("front").focus();
  }
  function openDeck(rename) {
    closeEditors();
    editingDeck = rename;
    el("deck-title").value = rename ? deck().title : "";
    deckForm.querySelector("button").textContent = rename ? "Save deck name" : "Create deck";
    deckForm.hidden = false;
    deckSelect.disabled = true;
    el("deck-title").focus();
  }
  deckSelect.addEventListener("change", () => { selected = deckSelect.value; closeEditors(); report(""); render(); });
  el("new-deck").addEventListener("click", () => openDeck(false));
  el("rename").addEventListener("click", () => openDeck(true));
  el("add").addEventListener("click", () => openCard());
  el("cancel").addEventListener("click", closeEditors);
  el("cancel-deck").addEventListener("click", closeEditors);
  el("remove").addEventListener("click", () => {
    const active = deck();
    if (!active || !cardId || !window.confirm("Remove this flashcard from the deck?")) return;
    if (!replaceDeck({ ...active, cards: active.cards.filter(card => card.id !== cardId) })) return;
    closeEditors();
    render();
    report("Flashcard removed.");
  });
  deckForm.addEventListener("submit", event => {
    event.preventDefault();
    const title = el("deck-title").value.trim();
    if (!title) return;
    const items = decks();
    if (!editingDeck && items.length >= 30) return report("This class already has 30 decks.");
    const updated = editingDeck ? { ...deck(), title } : { id: crypto.randomUUID(), title, cards: [] };
    if (!persist(editingDeck ? items.map(item => item.id === selected ? updated : item) : [...items, updated])) return;
    selected = updated.id;
    closeEditors();
    render();
    report("Deck saved.");
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    const active = deck();
    const front = el("front").value.trim();
    const back = el("back").value.trim();
    if (!active || !front || !back) return report("Enter the front and back of the card.");
    if (!cardId && decks().reduce((sum, item) => sum + item.cards.length, 0) >= 200) return report("This class already has 200 cards.");
    const previous = active.cards.find(card => card.id === cardId);
    if (cardId && !previous) return report("This card changed. Open it again before editing.");
    const card = { id: cardId ?? crypto.randomUUID(), front, back, schedule: previous?.schedule ?? null };
    if (!replaceDeck({ ...active, cards: previous ? active.cards.map(item => item.id === cardId ? card : item) : [...active.cards, card] })) return;
    closeEditors();
    render();
    report("Flashcard saved.");
  });
  function next() {
    current = queue.shift();
    if (!current) {
      closeEditors();
      render();
      return report("Review complete.");
    }
    el("prompt").textContent = current.front;
    el("answer").textContent = current.back;
    el("answer").hidden = el("rating").hidden = true;
    el("reveal").hidden = false;
    el("prompt").focus();
  }
  el("study").addEventListener("click", () => {
    closeEditors();
    queue = dueFlashcards(deck()?.cards ?? []);
    if (!queue.length) return report("No cards due yet.");
    deckSelect.disabled = true;
    review.hidden = false;
    report("");
    next();
  });
  el("reveal").addEventListener("click", () => {
    el("answer").hidden = el("rating").hidden = false;
    el("reveal").hidden = true;
    el("rating").querySelector("button").focus();
  });
  el("end").addEventListener("click", () => { closeEditors(); render(); });
  el("rating").addEventListener("click", event => {
    const rating = event.target.closest("[data-card-rating]")?.dataset.cardRating;
    const active = deck();
    if (!rating || !current || !active || el("rating").hidden) return;
    const cards = active.cards.map(card => card.id === current.id ?
      { ...card, schedule: rateFlashcard(card.schedule, rating) } : card);
    if (replaceDeck({ ...active, cards })) next();
  });
  return { render, busy: () => !form.hidden || !deckForm.hidden || !review.hidden };
}

export function setupLectureGuide({ call, contentUrl, provider, read, save, language }) {
  const el = id => document.getElementById("lecture-guide" + (id ? "-" + id : ""));
  const form = el("form");
  const report = message => { el("status").textContent = message; };
  let current;
  let reading;

  function render() {
    if (!current || reading) return;
    const guide = read(current.record);
    const entries = guide?.points ?? [];
    const url = contentUrl(current.file.id, current.subject);
    el("points").replaceChildren(...entries.map(point => {
      const item = document.createElement("li");
      const claim = document.createElement("p");
      claim.textContent = point.claim;
      claim.dataset.keepLanguage = "";
      const source = document.createElement("a");
      source.href = url + "#page=" + point.page;
      source.target = "_blank";
      source.rel = "noopener";
      source.textContent = "PDF page " + point.page;
      const quote = document.createElement("blockquote");
      quote.textContent = point.quote;
      quote.dataset.keepLanguage = "";
      item.append(claim, source, quote);
      return item;
    }));
    const changed = guide?.version && current.file.version && guide.version !== current.file.version;
    for (const link of el("points").querySelectorAll("a")) {
      if (changed) link.removeAttribute("href");
    }
    const coverage = guide && ` Based on excerpts from ${guide.sampledPages} of ${guide.readablePages} readable PDF pages.`;
    report(guide ? (changed ? "This PDF changed. The guide was saved from an earlier copy." : "Saved lecture guide.") + coverage :
      "Create a short guide from this PDF and save it for later.");
    el("generate").textContent = guide ? "Regenerate guide" : "Generate and save guide";
    el("generate").disabled = !provider();
  }
  function close() {
    reading?.abort();
    reading = undefined;
    current = undefined;
    el("").hidden = el("stop").hidden = true;
  }
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const aiProvider = provider();
    if (!current || reading || !el("consent").checked || !aiProvider) return;
    const target = current;
    const controller = reading = new AbortController();
    const { signal } = controller;
    el("generate").disabled = true;
    el("stop").hidden = false;
    report("Reading PDF pages…");
    let error;
    try {
      const { readDocument } = await import("./class-search.js");
      const document = await readDocument(target.file, target.subject, contentUrl(target.file.id, target.subject), {
        language: language(), recognize: el("ocr").checked, signal,
        onProgress: message => { if (!signal.aborted) report(String(message)); },
      });
      signal.throwIfAborted();
      const sampled = guidePassages(document.passages);
      if (!sampled.length) throw new Error("This PDF has too little readable text. Try Read scanned pages.");
      report("Writing the lecture guide…");
      const { points } = await call("lecture-guide", { aiConsent: true, aiProvider,
        language: el("").ownerDocument.documentElement.lang === "es" ? "es" : "en",
        excerpts: sampled.map(passage => passage.text),
      }, signal);
      signal.throwIfAborted();
      if (!points.length) throw new Error("The tutor could not produce a guide with verified quotes.");
      save(target.record, {
        version: target.file.version ?? "",
        sampledPages: new Set(sampled.map(passage => passage.page)).size,
        readablePages: new Set(document.passages.map(passage => passage.page)).size,
        points: points.map(point => ({ claim: point.claim, quote: point.quote, page: sampled[point.source - 1].page })),
      });
      el("consent").checked = false;
    } catch (failure) { error = signal.aborted ? "Guide generation stopped." : failure.message; }
    finally {
      if (reading === controller) {
        reading = undefined;
        el("stop").hidden = true;
        render();
        if (error) report(error);
      }
    }
  });
  el("stop").addEventListener("click", () => reading?.abort());
  return {
    open(file, subject) {
      close();
      current = { file, subject, record: guideRecord(subject, file.id) };
      el("file").textContent = file.title;
      el("consent").checked = false;
      el("ocr").checked = false;
      el("").hidden = false;
      render();
      el("title").focus();
    },
    close, render, editing: record => Boolean(reading && current?.record === record),
  };
}
