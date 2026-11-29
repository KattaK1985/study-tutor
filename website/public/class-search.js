import MiniSearch from "./ocr/minisearch.mjs";

const stopWords = new Set("a an and are as be can for from how in is it of on or that the this to what when where which with y o si en es el la los las de del un una unos unas por para con qué cómo cuál cuáles dónde cuándo que como cual cuales donde cuando".split(" "));
const normalize = text => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function indexPassages(passages) {
  const index = new MiniSearch({ fields: ["text"], tokenize: text => text.match(/[\p{L}\p{N}]+/gu) ?? [],
    processTerm: term => stopWords.has(normalize(term)) ? null : normalize(term) });
  index.addAll(passages.map((passage, id) => ({ id, text: passage.text })));
  return query => index.search(query, { prefix: term => term.length >= 4, fuzzy: term => term.length >= 6 ? 0.17 : false })
    .slice(0, 12).map(result => passages[result.id]);
}

export function splitPassage(text) {
  const parts = [];
  let remaining = text.trim();
  while (remaining.length > 1150) {
    let end = remaining.lastIndexOf(" ", 1150);
    if (end < 700) end = 1150;
    parts.push(remaining.slice(0, end).toWellFormed());
    remaining = remaining.slice(Math.max(end - 100, 1)).trimStart();
  }
  if (remaining) parts.push(remaining.toWellFormed());
  return parts;
}

function paragraphPassages(paragraphs) {
  const passages = [];
  let first = 1;
  let group = "";
  const commit = last => {
    if (!group) return;
    for (const text of splitPassage(group)) passages.push({ text, first, last });
  };
  paragraphs.forEach((paragraph, index) => {
    if (group && group.length + paragraph.length > 1100) {
      commit(index);
      first = index + 1;
      group = "";
    }
    group = group ? group + "\n\n" + paragraph : paragraph;
  });
  commit(paragraphs.length);
  return passages;
}

let cacheDatabase;
function openCache() {
  cacheDatabase ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("study-tutor-class-search", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("documents");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return cacheDatabase;
}

async function cachedDocument(key, value) {
  try {
    const database = await openCache();
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction("documents", value ? "readwrite" : "readonly");
      const store = transaction.objectStore("documents");
      const request = value ? store.put(value, key) : store.get(key);
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } catch { return null; }
}

export async function readDocument(file, subject, url, { language, recognize, signal, onProgress }) {
  const key = subject + "/" + file.id;
  const mode = file.preview === "pdf" && recognize ? language : "text";
  const cached = file.version && await cachedDocument(key);
  if (cached && cached.version === file.version && cached.mode === mode) return cached;
  const docx = file.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const response = await fetch(url + (docx ? "&download=1" : ""), { signal });
  if (!response.ok) throw new Error("This file could not be opened.");
  if (file.version && response.headers.get("x-study-tutor-file-version") !== file.version) {
    throw new Error("This file changed. Search again to use the updated copy.");
  }
  let passages;
  let skipped = [];
  let truncated = false;
  if (file.preview === "pdf") {
    const { scanPdf } = await import("/ocr-reader.js");
    const { pages } = await scanPdf({ subject, fileId: file.id }, { language, recognize, signal, cache: false,
      fetchPdf: () => response, onProgress });
    passages = pages.flatMap((page, index) => {
      if (page.uncertain || !page.text.trim()) { skipped.push(index + 1); return []; }
      return splitPassage(page.text.replace(/\s+/g, " ")).map(text => ({ page: index + 1, text }));
    });
  } else if (docx) {
    const { readDocxParagraphs } = await import("/docx-reader.js");
    const document = await readDocxParagraphs(response);
    passages = paragraphPassages(document.paragraphs);
    truncated = document.truncated;
  } else {
    passages = splitPassage(await response.text()).map(text => ({ text }));
    truncated = response.headers.has("x-study-tutor-truncated");
  }
  const result = { passages, skipped, truncated, mode, version: file.version };
  if (file.version) await cachedDocument(key, result);
  return result;
}

const searchableFile = file => ["text", "pdf"].includes(file.preview) ||
  file.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export function setupClassSearch({ subjectSelect, call, contentUrl, provider, listedLectures }) {
  const el = id => document.getElementById(id);
  const panel = el("class-search");
  const query = el("class-search-query");
  const scope = el("class-search-lecture");
  const status = el("class-search-status");
  const results = el("class-search-results");
  const answer = el("class-search-answer");
  const issues = el("class-search-issues");
  const consent = el("class-search-consent");
  const explain = el("class-search-explain");
  const stop = el("class-search-stop");
  const submit = el("class-search-submit");
  let reading;
  let requestNumber = 0;
  let found;
  let loadingAnswer = false;
  let memo;

  function clear() {
    found = undefined;
    requestNumber++;
    results.replaceChildren();
    answer.replaceChildren();
    issues.hidden = true;
    el("class-search-ai").hidden = true;
    consent.checked = false;
    explain.disabled = true;
  }

  async function filesForSubject(subject, signal) {
    const files = new Map();
    const cursors = new Set();
    let cursor;
    do {
      const params = new URLSearchParams({ subject });
      if (cursor) params.set("cursor", cursor);
      const page = await call("saved-files?" + params);
      signal.throwIfAborted();
      for (const file of page.items) files.set(file.id, file);
      cursor = page.next;
      if (cursor && cursors.has(cursor)) throw new Error("Could not load every lecture in this class. Search again.");
      cursors.add(cursor);
    } while (cursor);
    return [...files.values()];
  }

  function showLectures(files, selected) {
    const lectures = new Map(files.map(file => [file.group, file.lectureTitle]));
    scope.replaceChildren(new Option("All lectures in this class", ""));
    for (const [id, title] of [...lectures].sort((a, b) => a[1].localeCompare(b[1]))) scope.add(new Option(title, id));
    if (lectures.has(selected)) scope.value = selected;
  }

  function offerVisibleLectures() {
    if (scope.options.length > 1) return;
    showLectures(listedLectures().map(lecture => ({ group: lecture.id, lectureTitle: lecture.title })), scope.value);
  }

  function linkToSource(hit, citation = false) {
    const link = document.createElement("a");
    if (hit.page) {
      link.href = hit.url + "#page=" + hit.page;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = `Open PDF at page ${hit.page}`;
    } else if (citation) {
      link.href = "#" + hit.anchor;
      link.textContent = "Read the matching passage";
      link.addEventListener("click", event => {
        event.preventDefault();
        const passage = el(hit.anchor);
        passage?.focus();
      });
    } else {
      link.href = hit.url + "&download=1";
      link.textContent = "Download original document";
    }
    return link;
  }

  function showHits(hits) {
    for (const hit of hits) {
      const item = document.createElement("li");
      item.id = hit.anchor;
      item.tabIndex = -1;
      const title = document.createElement("strong");
      title.dataset.keepLanguage = "";
      title.textContent = hit.title;
      const excerpt = document.createElement("p");
      excerpt.dataset.keepLanguage = "";
      excerpt.textContent = hit.text;
      item.append(title);
      if (hit.first) {
        const paragraph = document.createElement("p");
        paragraph.textContent = hit.first === hit.last ? `Word paragraph ${hit.first}` : `Word paragraphs ${hit.first}–${hit.last}`;
        item.append(paragraph);
      }
      item.append(excerpt, linkToSource(hit));
      results.append(item);
    }
  }

  subjectSelect.addEventListener("study-class-changed", () => {
    reading?.abort();
    memo = undefined;
    scope.replaceChildren(new Option("All lectures in this class", ""));
    clear();
    status.textContent = "";
  });
  subjectSelect.addEventListener("study-class-loaded", offerVisibleLectures);
  panel.addEventListener("toggle", () => { if (panel.open) offerVisibleLectures(); });
  for (const input of [query, scope, el("class-search-ocr"), el("class-search-language")]) {
    input.addEventListener(input === query ? "input" : "change", clear);
  }
  stop.addEventListener("click", () => reading?.abort());
  consent.addEventListener("change", () => { explain.disabled = !found || !consent.checked || loadingAnswer; });

  el("class-search-form").addEventListener("submit", async event => {
    event.preventDefault();
    const subject = subjectSelect.value;
    const question = query.value.trim();
    if (!subject) { status.textContent = "Choose a class in the lecture library first."; return; }
    if (reading || !question) return;
    clear();
    const number = requestNumber;
    const controller = new AbortController();
    const { signal } = controller;
    reading = controller;
    stop.hidden = false;
    submit.disabled = true;
    status.textContent = "Finding documents in this class…";
    try {
      const files = await filesForSubject(subject, signal);
      showLectures(files, scope.value);
      const selected = files.filter(file => !scope.value || file.group === scope.value);
      const recognize = el("class-search-ocr").checked;
      const language = el("class-search-language").value;
      const signature = JSON.stringify([subject, recognize, language, selected.map(file => [file.id, file.version, file.title])]);
      if (!memo || memo.signature !== signature || selected.some(file => !file.version && searchableFile(file))) {
        const passages = [];
        const warnings = [];
        let failed = false;
        for (const [index, file] of selected.entries()) {
          signal.throwIfAborted();
          if (!searchableFile(file)) { warnings.push(file.title + " · " + "Unsupported format"); continue; }
          const url = contentUrl(file.id, subject);
          const onProgress = message => { status.textContent = `${index + 1}/${selected.length} · ${file.title}${message ? " · " + message : ""}`; };
          onProgress();
          try {
            const document = await readDocument(file, subject, url, { signal, recognize, language, onProgress });
            passages.push(...document.passages.map(passage => ({ ...passage, url, title: file.title })));
            if (document.skipped.length) warnings.push(`${file.title} · Pages excluded: ${document.skipped.join(", ")}`);
            else if (!document.passages.length) warnings.push(`${file.title} · No readable text`);
            if (document.truncated) warnings.push(`${file.title} · Text limit reached`);
          } catch (error) {
            signal.throwIfAborted();
            failed = true;
            warnings.push(`${file.title} · ${error.message}`);
          }
        }
        memo = { signature: failed ? null : signature, search: indexPassages(passages), warnings };
      }
      if (requestNumber !== number) return;
      const hits = memo.search(question).map((hit, index) => ({ ...hit, anchor: `class-passage-${index + 1}` }));
      showHits(hits);
      const warningList = el("class-search-warning-list");
      warningList.replaceChildren(...memo.warnings.map(text => {
        const item = document.createElement("li");
        item.textContent = text;
        return item;
      }));
      issues.hidden = !memo.warnings.length;
      status.textContent = hits.length ? "Matching passages" : "No matching passages. Try the exact terms used in the lecture.";
      found = hits.length ? { subject, question, hits: hits.slice(0, 6) } : undefined;
      el("class-search-ai").hidden = !found || !provider();
    } catch (error) {
      if (requestNumber === number) status.textContent = signal.aborted ? "Search stopped." : error.message;
    } finally {
      reading = undefined;
      stop.hidden = true;
      submit.disabled = false;
    }
  });

  explain.addEventListener("click", async () => {
    const search = found;
    if (!search || search.subject !== subjectSelect.value || !consent.checked || loadingAnswer) return;
    loadingAnswer = true;
    explain.disabled = true;
    answer.textContent = "Preparing a source-based explanation…";
    try {
      const { points } = await call("class-explanation", { question: search.question, excerpts: search.hits.map(hit => hit.text),
        aiConsent: true, aiProvider: provider() });
      if (found !== search) return;
      answer.textContent = points.length ? "" : "The matching passages did not support an answer.";
      for (const point of points) {
        const paragraph = document.createElement("p");
        paragraph.textContent = point.claim;
        paragraph.dataset.keepLanguage = "";
        const quote = document.createElement("blockquote");
        quote.textContent = point.quote;
        const link = linkToSource(search.hits[point.source - 1], true);
        answer.append(paragraph, quote, link);
      }
    } catch (error) { if (found === search) answer.textContent = error.message; }
    finally {
      loadingAnswer = false;
      explain.disabled = !found || !consent.checked;
    }
  });

  panel.hidden = false;
}
