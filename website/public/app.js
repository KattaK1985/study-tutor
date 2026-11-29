const el = (id) => document.getElementById(id);
const notebook = el("notebook");
const section = el("section");
const lecture = el("lecture");
const consent = el("consent");
const state = { status: {}, imported: null, question: null, previousQuestions: [], busy: false, reviewItems: [], reviewNext: null, due: [] };
let importTask = null;
const localFiles = new Map();
const workspaceLinks = document.querySelectorAll("aside nav a");
const libraryLinks = document.querySelectorAll("[data-library-tool]");
const libraryViews = { saved: null, ask: "class-search", guided: "guided-revision", flashcards: null, spotters: "visual-spotters", "past-exams": "past-exams" };
const quizFormats = ["short-answer", "multiple-choice", "true-false"];
const mixedFormat = new Option("Mixed formats", "mixed");
const draftKey = "study-tutor-quiz-draft-v1";
const bankPrefix = "study-tutor-exam-bank-v1:";
const studyToolsPrefix = "study-tutor-study-tools-v1:";
let progressSync;
let guidedRevision;
let visualSpotters;
let flashcards;
let lectureGuide;
let studyTools;

function readQuizStorage(key) {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return null; }
}

function quizDraft() {
  const draft = readQuizStorage(draftKey);
  return draft?.generation?.problems?.length ? draft : null;
}

const progressStorageKey = record => record === "quiz" ? draftKey :
  record.startsWith("bank:") ? bankPrefix + record.slice(5) : studyToolsPrefix + record;

function saveStudyTool(record, value) {
  try { localStorage.setItem(progressStorageKey(record), JSON.stringify(value)); }
  catch { throw new Error("Your browser could not save this study material. Free browser storage and try again."); }
  progressSync?.changed(record);
}

function loadStudyTools() {
  studyTools ??= import("/study-tools.js").then(({ setupFlashcards, setupLectureGuide }) => {
    flashcards = setupFlashcards({
      subject: () => savedSubject.value, read: progressValue, save: saveStudyTool,
      sources(subject) {
        const exams = examBank(subject).filter(row => row.verified).map(row => ({
          front: [row.question, ...row.options].join("\n"), back: row.answer, type: "Past exam",
        }));
        const viva = [...new Map([...state.due, ...state.reviewItems].map(row => [row.id, row])).values()]
          .filter(row => row.source?.subject === subject && row.question && row.feedback && row.assessment !== "insufficient")
          .map(row => ({ front: row.question, back: row.feedback, type: "Viva" }));
        return [...exams.slice(0, 120), ...viva.slice(0, 120)];
      },
    });
    lectureGuide = setupLectureGuide({
      call, contentUrl: savedContentUrl, provider: () => state.status.tutor && state.status.tutorProvider,
      language: () => el("ocr-language").value, read: progressValue, save: saveStudyTool,
    });
    flashcards.render();
  }).catch(error => { studyTools = undefined; throw error; });
  return studyTools;
}

function progressValue(record) {
  const value = readQuizStorage(progressStorageKey(record));
  if (record !== "quiz" || !Array.isArray(value?.generation?.sources)) return value;
  const sources = value.generation.sources.map(source => {
    if (!source.request) return source;
    const { aiConsent, aiProvider, ...request } = source.request;
    return { ...source, request };
  });
  return { generation: { ...value.generation, sources } };
}

function progressEditing(record) {
  if (record === "quiz") return Boolean((state.questionSet && !state.questionSet.finished) ||
    (state.busy && document.location.hash === "#viva"));
  if (record.startsWith("guide:")) return Boolean(lectureGuide?.editing(record));
  if (record.startsWith("decks:")) return record === "decks:" + savedSubject.value && Boolean(flashcards?.busy());
  return !el("past-exam-preview").hidden && saved.pastPreview?.subject === record.slice(5);
}

function renderProgress(message, conflicts) {
  el("study-progress-status").textContent = message;
  const blocks = [];
  for (const [record, versions] of conflicts) {
    const group = document.createElement("div");
    const label = document.createElement("p");
    const className = Array.from(savedSubject.options).find(option => option.value === record.slice(5))?.textContent;
    label.textContent = record === "quiz" ? "Quiz draft versions" : record.startsWith("decks:") ? "Flashcard deck versions" :
      record.startsWith("guide:") ? "Lecture guide versions" : `Past-exam bank versions · ${className || record.slice(5)}`;
    group.append(label);
    for (const version of versions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "quiet";
      button.textContent = new Date(version.savedAt).toLocaleString(document.documentElement.lang || undefined, {
        year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3,
      });
      button.disabled = progressEditing(record);
      button.addEventListener("click", () => void progressSync.choose(record, version.revision));
      group.append(button);
    }
    blocks.push(group);
  }
  el("study-progress-conflicts").replaceChildren(...blocks);
  if (conflicts.size) el("study-progress").open = true;
  renderPastBank(savedSubject.value);
  flashcards?.render();
  lectureGuide?.render();
  controls();
}

async function initializeProgressSync() {
  el("study-progress").hidden = false;
  try {
    const { createProgressSync } = await import("/study-progress.js");
    progressSync = createProgressSync({ call, storage: localStorage, read: progressValue,
      records: () => ["quiz", ...Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).flatMap(key => {
        if (key?.startsWith(bankPrefix)) return ["bank:" + key.slice(bankPrefix.length)];
        if (key?.startsWith(studyToolsPrefix)) return [key.slice(studyToolsPrefix.length)];
        return [];
      })],
      write(record, value) {
        const key = progressStorageKey(record);
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(value));
      },
      editing: progressEditing, update: renderProgress,
    });
    el("study-progress-now").addEventListener("click", () => void progressSync.sync());
    window.addEventListener("online", () => void progressSync.sync());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void progressSync.sync();
    });
    await progressSync.sync();
  } catch {
    el("study-progress-status").textContent = "Drive sync is unavailable. Study progress stays in this browser.";
    el("study-progress-now").disabled = true;
  }
}

function questionSetMode() {
  if (state.imported?.guided) return false;
  return Boolean(state.quizSetup || el("delivery-mode").value === "set" || Number(el("question-count").value) > 1);
}

function showLibraryTool(route) {
  const hosted = !state.status.demo && !state.status.localChatGPT;
  const supported = route === "saved" || (route === "past-exams" ? !state.status.demo : hosted);
  const active = supported && Object.hasOwn(libraryViews, route) ? route : "saved";
  for (const link of libraryLinks) {
    const tool = link.dataset.libraryTool;
    link.hidden = (link.hasAttribute("data-hosted-tool") && !hosted) || (tool === "past-exams" && Boolean(state.status.demo));
    if (tool === active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
    el("library-" + tool).hidden = tool !== active;
  }
  const toolStatus = el("library-tool-status");
  const available = active === "saved" || (state.status.google && el("saved-subject").value);
  toolStatus.hidden = Boolean(available);
  if (!available) toolStatus.textContent = state.status.google ? "Choose a class to use this tool." :
    state.status.localChatGPT ? "Add a lecture to create a class." : "Connect Google Drive in Sync & settings to use this tool.";
  const tool = libraryViews[active] && el(libraryViews[active]);
  if (available && tool && !tool.hidden) tool.open = true;
  if (active === "flashcards" && available) void loadStudyTools().then(() => flashcards.render())
    .catch(() => { el("flashcard-status").textContent = "Flashcards could not load. Refresh and try again."; });
}

function openLibraryTool(route) {
  location.hash = route;
  highlightSection();
}

function highlightSection() {
  const titles = { home: "Study from your lectures", saved: "Lecture library", review: "Review", library: "Sync & settings", viva: "Viva practice" };
  const requested = location.hash.slice(1);
  const inStudyTools = Object.hasOwn(libraryViews, requested);
  const current = inStudyTools ? "saved" : Object.hasOwn(titles, requested) ? requested : "home";
  const practice = el("viva");
  const inLibrary = el("saved").contains(practice);
  const pickLocalLecture = current === "viva" && state.status.localChatGPT && !state.imported && !state.session;
  const view = pickLocalLecture ? "saved" : current;
  const embeddedPractice = view === "viva" && inLibrary;
  el("view-title").textContent = titles[current];
  for (const id of ["home", "saved", "review", "library"]) el(id).hidden = id !== view;
  el("saved").hidden = view !== "saved" && !embeddedPractice;
  el("saved").classList.toggle("practice-view", embeddedPractice);
  el("account-settings").hidden = view !== "library";
  practice.hidden = view !== "viva";
  if (view === "saved" || embeddedPractice) showLibraryTool(inStudyTools ? requested : "saved");
  for (const link of workspaceLinks) {
    if (link.hash === "#" + current) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
highlightSection();
window.addEventListener("hashchange", () => {
  highlightSection();
  maybeOpenSingleLocalLecture();
});

function status(message, error = false) {
  el("status").textContent = message;
  el("status").dataset.error = String(error);
}

function vivaStatus(message, error = false) {
  const element = el("viva-status");
  element.textContent = message;
  element.dataset.error = String(error);
  element.hidden = !message;
}

function importStatus(message, error = false) {
  const element = el("import-status");
  element.textContent = message;
  element.dataset.error = String(error);
  element.hidden = !message;
}

async function call(path, payload, signal) {
  let response;
  try {
    response = await fetch("/api/" + path, payload === undefined ? {} : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal,
    });
  } catch { throw new Error("Could not reach Study Tutor. Check your connection and try again."); }
  const reply = await response.json().catch(() => null);
  if (!response.ok || reply === null) {
    const expired = reply?.code === "session_required";
    const gatewayFailure = reply === null && response.status >= 500;
    const error = new Error(reply?.error ?? (gatewayFailure ?
      "Study Tutor’s hosting service did not return a response. Try again in a moment." :
      "Study Tutor returned an unexpected response. Refresh the page and try again."));
    error.status = expired ? 401 : response.status;
    error.code = gatewayFailure ? "gateway_failure" : reply?.code;
    if (expired) el("session-ended").hidden = false;
    throw error;
  }
  return reply;
}

function tutorConsent() {
  return { aiConsent: consent.checked, aiProvider: state.status.tutorProvider };
}

function controls() {
  let vivaBlocker = "";
  const mode = el("viva-mode");
  const pastOnly = state.quizSetup?.kind === "past" || state.questionSet?.generation.kind === "past";
  if (state.session?.finished) vivaBlocker = "Review your feedback by lecture below.";
  else if (pastOnly) vivaBlocker = "";
  else if (typeof state.status.tutor !== "boolean") vivaBlocker = "Checking practice availability…";
  else if (!state.status.tutor) vivaBlocker = state.status.localChatGPT ?
    "Connect ChatGPT and choose a model in Sync & settings before practising." :
    "Live practice needs a tutor model configured in Study Tutor.";
  else if (!state.imported) vivaBlocker = state.status.localChatGPT ? "Choose a lecture from your local library." :
    "Choose a saved lecture or import one from OneNote.";
  else if (state.imported.loadingDocuments) vivaBlocker = "Loading documents from this lecture…";
  else if (state.imported.documentError && !state.imported.canPractice) vivaBlocker = state.imported.documentError;
  else if (state.imported.canPractice === false) vivaBlocker = "This lecture needs a PDF, Word document, or readable text for viva.";
  else if (state.imported.needsDocument && !state.imported.documentId) vivaBlocker = "Choose which document to use for Viva.";
  else if (!state.status.localChatGPT && !state.status.demo && !consent.checked) vivaBlocker = "Check the box below to allow the tutor to use this lecture.";
  const set = state.questionSet;
  const oral = !questionSetMode();
  const inProgress = Boolean(set || state.question);
  const format = el("question-format");
  if (!oral && !mixedFormat.parentElement) format.add(mixedFormat);
  if (oral && mixedFormat.parentElement) {
    if (format.value === "mixed") format.value = quizFormats[0];
    mixedFormat.remove();
  }
  el("practice-title").textContent = set ? "Question set" : state.question ? "Oral practice" : "Practice setup";
  const source = state.imported;
  el("study-selected-lecture").hidden = !source?.key || source.canPractice === false;
  el("study-selected-lecture").disabled = state.busy;
  el("ask-selected-lecture").hidden = !source?.key || !state.status.google || Boolean(state.status.demo || state.status.localChatGPT);
  el("ask-selected-lecture").disabled = state.busy;
  el("guided-viva-context").hidden = !source?.guided;
  el("guided-viva-topic").textContent = source?.guided?.title ?? "";
  const sourceFile = (source?.documents ?? source?.files ?? []).find(file => file.id === source?.documentId);
  el("practice-source").textContent = [source?.title, sourceFile?.title !== source?.title ? sourceFile?.title : ""].filter(Boolean).join(" / ");
  el("practice-source").hidden = !source;
  el("viva-help").textContent = vivaBlocker || (!oral ? "Answer the whole set and submit once for feedback." :
    mode.value === "mock" ? "Explain your reasoning and what would change your decision." :
    "Answer one question at a time. Ask for a hint if you get stuck.");
  el("viva-help").hidden = inProgress && !vivaBlocker;
  el("consent-row").hidden = pastOnly || !state.imported || state.status.demo || !state.status.tutor || state.imported.canPractice === false;
  const provider = state.status.tutorProvider === "cloudflare" ? "Cloudflare Workers AI" : "OpenAI";
  el("consent-copy").textContent = `Allow ${provider} to process ${state.session || state.quizSetup?.sources.length > 1 ? "the selected lectures and my answers" : "this lecture and my answer"}.`;
  el("import").disabled = state.busy || !state.status.microsoft || !state.status.google || !notebook.value;
  el("import").textContent = lecture.value ? "Import or update lecture" : section.value ? "Sync class" : notebook.value ? "Sync notebook" : "Sync from OneNote";
  el("start").hidden = inProgress || Boolean(state.session?.finished);
  el("start").disabled = state.busy || Boolean(vivaBlocker);
  el("start").textContent = !oral ? "Generate question set" : (source?.reviewId || source?.guided) ? "Generate fresh question" : "Start Viva";
  el("viva-mode-row").hidden = !state.imported || !oral || inProgress;
  mode.disabled = state.busy || Boolean(state.question) || Boolean(state.session?.index);
  el("question-format-row").hidden = pastOnly || !state.imported || Boolean(set || (state.question && !state.answered));
  el("question-format").disabled = state.busy || Boolean(state.question && !state.answered) || Boolean(state.session?.index);
  el("question-count-row").hidden = !source || inProgress || Boolean(state.quizSetup || state.session || state.status.demo || source.reviewId || source.guided);
  el("question-slider").hidden = oral;
  el("question-count-value").value = el("question-count").value;
  el("delivery-mode").disabled = state.busy;
  el("question-count").disabled = state.busy;
  el("viva-document-row").hidden = !state.imported?.documents?.length || Boolean(set || (state.question && !state.answered));
  el("viva-document").disabled = state.busy || state.imported?.loadingDocuments || Boolean(state.question && !state.answered) || Boolean(state.session && state.answered);
  const documentStatus = el("viva-document-status");
  documentStatus.textContent = state.imported?.loadingDocuments ? "Checking for other attachments…" : state.imported?.documentError ?
    "The full attachment list could not load. You can use a listed document or retry." : "";
  documentStatus.hidden = !documentStatus.textContent;
  el("viva-document-retry").hidden = !state.imported?.documentError || Boolean(state.imported?.loadingDocuments);
  el("viva-document-retry").disabled = state.busy || Boolean(state.question);
  el("lecture-documents-status").textContent = documentStatus.textContent;
  el("lecture-documents-status").hidden = documentStatus.hidden;
  el("lecture-documents-retry").hidden = el("viva-document-retry").hidden;
  el("lecture-documents-retry").disabled = el("viva-document-retry").disabled || Boolean(set);
  for (const button of el("lecture-documents-list").querySelectorAll("button")) button.disabled = state.busy;
  el("question-set").hidden = !set;
  el("grade-question-set").hidden = Boolean(set?.finished);
  el("grade-question-set").disabled = state.busy || (!pastOnly && !consent.checked);
  el("save-quiz").hidden = Boolean(set?.finished);
  el("save-quiz").disabled = state.busy;
  el("continue-quiz-generation").hidden = !set || set.finished || set.generation.submitting || set.generation.problems.length >= set.generation.count;
  el("continue-quiz-generation").disabled = state.busy || !consent.checked;
  el("resume-quiz").hidden = !quizDraft();
  el("resume-quiz").disabled = state.busy;
  el("class-quiz").disabled = state.busy || !savedSubject.value;
  el("class-quiz").hidden = Boolean(state.status.demo);
  el("selected-quiz").disabled = state.busy || !saved.selected.size;
  el("question-set-actions").hidden = !set?.finished;
  el("next-viva").disabled = state.busy || Boolean(state.session?.grading && !state.status.demo && !consent.checked);
  el("next-question").hidden = Boolean(state.session) || !state.answered;
  el("next-question").disabled = state.busy || Boolean(vivaBlocker);
  el("ocr-panel").hidden = !canScanLecture() || inProgress;
  for (const id of ["ocr-read", "ocr-language", "ocr-retry", "ocr-use", "ocr-page", "ocr-rotation"]) el(id).disabled = state.busy;
  el("ocr-stop").hidden = !state.ocrJob;
  el("answer-form").querySelector("button").disabled = state.busy || state.answered ||
    (!state.status.demo && !consent.checked);
  for (const input of el("choice-list").querySelectorAll("input")) input.disabled = state.busy || state.answered;
  el("disconnect").disabled = state.busy;
  for (const id of ["local-class", "local-drop", "local-files"]) el(id).disabled = state.busy;
  for (const button of el("local-file-list").querySelectorAll("button")) button.disabled = state.busy;
  el("local-import-submit").disabled = state.busy || !localFiles.size;
  el("local-start-added").disabled = state.busy;
  el("tutor-check").disabled = state.busy;
  for (const id of ["saved-subject", "saved-refresh", "saved-more-subjects", "saved-more-files"]) {
    el(id).disabled = state.busy;
  }
  for (const button of el("saved-lectures").querySelectorAll("button")) button.disabled = state.busy;
  for (const input of el("saved-lectures").querySelectorAll("input")) input.disabled = state.busy || !input.value;
  el("select-practice").disabled = state.busy;
  el("practice-selected").disabled = state.busy || saved.selected.size < 2;
  const resumeTitle = state.imported?.title || state.reviewItems[0]?.lectureTitle;
  el("continue-summary").textContent = resumeTitle || "Find your next lecture.";
  el("continue-summary").toggleAttribute("data-keep-language", Boolean(resumeTitle));
  el("continue-viva").hidden = !resumeTitle;
  el("continue-viva").disabled = state.busy;
  el("continue-library").hidden = Boolean(resumeTitle);
  if (state.status.localChatGPT) {
    const noClass = !savedSubject.options.length;
    el("local-viva-empty").hidden = !el("saved-detail").hidden || !el("multi-practice").hidden;
    el("local-viva-empty-text").textContent = !state.status.google ? "Connect ChatGPT to open your local lecture library." :
      noClass ? "Add a PDF or Word lecture to start practising." : "Choose a class and lecture, then select a file to practise.";
    el("local-viva-add").hidden = !noClass && state.status.google;
    el("local-viva-add").textContent = state.status.google ? "Add lectures" : "Connect ChatGPT";
  }
}

async function run(message, operation, report = status) {
  if (state.busy) return;
  state.busy = true;
  for (const select of [notebook, section, lecture]) select.disabled = true;
  controls();
  report(message);
  try { await operation(); }
  catch (error) { report(error.message, true); }
  finally {
    state.busy = false;
    for (const select of [notebook, section, lecture]) select.disabled = select.options.length <= 1;
    controls();
  }
}

function options(select, label, items = []) {
  select.replaceChildren(new Option(label, ""), ...items.map((row) => new Option(row.title, row.id)));
}

function resetPractice(keepConsent = false) {
  state.ocrJob?.abort();
  state.ocrDraft = null;
  state.ocr = null;
  el("ocr-panel").open = false;
  el("ocr-results").hidden = true;
  el("ocr-preview").textContent = "";
  ocrStatus("");
  state.imported = null;
  state.questionSet = null;
  state.quizSetup = null;
  el("delivery-mode").value = "oral";
  el("question-count").value = "1";
  el("question-set-summary").hidden = true;
  el("question-set-items").replaceChildren();
  state.question = null;
  state.previousQuestions = [];
  state.questionFormat = null;
  state.guidedProof = undefined;
  state.questionToken = null;
  state.hint = "";
  state.assisted = false;
  state.answered = false;
  state.submission = null;
  el("answer-form").hidden = true;
  el("viva-feedback").hidden = true;
  el("viva-evidence").hidden = true;
  el("hint-text").hidden = true;
  el("viva-hint").hidden = true;
  el("next-viva").hidden = true;
  el("viva-progress").hidden = true;
  if (!keepConsent) consent.checked = false;
  vivaStatus("");
  controls();
}

function resetLecture() {
  el("import-result").hidden = true;
  if (state.imported?.reference.fileId) return;
  resetPractice();
}

const assessmentLabel = { revisit: "Revisit", demonstrated: "Demonstrated", insufficient: "Could not assess" };

function formatDate(value) {
  return Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value));
}

function reviewCard(item, practiceAction) {
  const card = document.createElement("article");
  card.className = "review-entry";
  const title = document.createElement("h4");
  title.textContent = item.topic || item.lectureTitle;
  title.dataset.keepLanguage = "";
  const context = document.createElement("p");
  context.className = "fine";
  context.textContent = [item.lectureTitle, assessmentLabel[item.assessment], formatDate(item.reviewedAt)].filter(Boolean).join(" · ");
  const excerpt = document.createElement("p");
  excerpt.textContent = item.feedback;
  excerpt.dataset.keepLanguage = "";
  card.append(title, context, excerpt);
  if (item.question) {
    const details = document.createElement("details");
    const label = document.createElement("summary");
    label.textContent = "Previous question";
    const prompt = document.createElement("p");
    prompt.textContent = item.question;
    prompt.dataset.keepLanguage = "";
    details.append(label, prompt);
    card.append(details);
  }
  if (item.evidence) {
    const quote = document.createElement("blockquote");
    quote.textContent = item.evidence;
    card.append(quote);
  }
  const actions = document.createElement("div");
  actions.className = "saved-study-actions";
  if (practiceAction) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Try a fresh question";
    button.addEventListener("click", () => void withReviewSource(item, updated => beginReviewedLecture(updated, true)));
    actions.append(button);
  }
  if (item.source.fileId || item.source.pageId) {
    const source = document.createElement("button");
    source.type = "button";
    source.className = "quiet";
    source.textContent = "Open lecture";
    source.addEventListener("click", () => {
      void withReviewSource(item, updated => {
        if (updated.source.fileId) return openFromLibrary(updated.source.subject, updated.source.fileId, true, item.classTitle);
        beginReviewedLecture(updated, false);
      });
    });
    actions.append(source);
  }
  card.append(actions);
  return card;
}

function renderReviewList(target, items, addPractice) {
  const groups = new Map();
  for (const item of items) {
    const title = item.classTitle || "Other lectures";
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title).push(item);
  }
  target.replaceChildren();
  for (const [title, group] of groups) {
    const section = document.createElement("section");
    section.className = "review-class";
    const heading = document.createElement("h3");
    heading.textContent = title;
    section.append(heading, ...group.map(item => reviewCard(item, addPractice)));
    target.append(section);
  }
}

async function loadReview(append = false) {
  const request = state.reviewRequest = (state.reviewRequest ?? 0) + 1;
  el("more-review").disabled = true;
  try {
    const reply = await call(append ? "review?before=" + state.reviewNext : "review");
    if (request !== state.reviewRequest) return;
    state.reviewItems = append ? [...state.reviewItems, ...reply.items] : reply.items;
    state.reviewNext = reply.next;
    if (!append) {
      state.due = reply.due;
      const legacy = el("legacy-review");
      legacy.hidden = !reply.legacy.length;
      legacy.querySelector("div").replaceChildren(...reply.legacy.map(item => {
        const text = document.createElement("p");
        text.textContent = formatDate(item.reviewedAt) + " · " + item.feedback;
        return text;
      }));
    }
    renderReviewList(el("due-list"), state.due, true);
    renderReviewList(el("history-list"), state.reviewItems, false);
    el("review-due").hidden = !state.due.length;
    el("review-history").hidden = !state.reviewItems.length;
    el("more-review").hidden = !state.reviewNext;
    el("review-status").textContent = state.reviewItems.length ? "" : el("legacy-review").hidden ?
      "Your feedback will appear after your first answer." : "New attempts will appear here. Earlier feedback is below.";
    controls();
    const count = state.due.length;
    el("review-summary").textContent = count ? count + (count === 1 ? " topic ready to revisit." : " topics ready to revisit.") :
      "Your Viva feedback will guide your next practice.";
  } catch (error) {
    if (request === state.reviewRequest) el("review-status").textContent = error.message;
  } finally {
    if (request === state.reviewRequest) el("more-review").disabled = false;
  }
}

function link(item, href) {
  item.hidden = true;
  item.removeAttribute("href");
  try {
    const url = new URL(href);
    if (url.protocol === "https:") {
      item.href = url.href;
      item.hidden = false;
    }
  } catch { /* Missing provider link. */ }
}

const savedSubject = el("saved-subject");
const savedLectures = el("saved-lectures");
const savedReading = el("saved-reading");
const savedStatus = el("saved-status");
const moreSubjects = el("saved-more-subjects");
const moreFiles = el("saved-more-files");
const saved = { subjects: null, files: null, version: 0, fileVersion: 0, groups: new Map(),
  selection: null, reading: null, preview: null, selectMode: false, selected: new Map() };
const viva = el("viva");

function clearSavedPreview() {
  saved.preview?.abort();
  el("saved-pdf").removeAttribute("src");
  el("saved-image").removeAttribute("src");
  el("saved-text").textContent = "";
  for (const id of ["saved-preview-status", "saved-pdf", "saved-image", "saved-text"]) el(id).hidden = true;
}

function closeSavedLecture() {
  clearSavedPreview();
  lectureGuide?.close();
  saved.selection = null;
  const selected = savedLectures.querySelector('[aria-pressed="true"]');
  selected?.setAttribute("aria-pressed", "false");
  saved.reading = null;
  savedReading.open = false;
  el("saved-detail").hidden = true;
  if (!el("saved-practice").contains(viva)) return;
  el("review").before(viva);
  resetPractice();
  highlightSection();
}

function savedContentUrl(fileId, subject = savedSubject.value) {
  return "/api/saved-content?" + new URLSearchParams({ subject, fileId });
}

function loadVisualSpotters() {
  visualSpotters ??= import("/visual-spotters.js").then(({ setupVisualSpotters }) => setupVisualSpotters({
    classSelect: savedSubject, call, contentUrl: savedContentUrl, updateRevision: () => void guidedRevision?.reload(),
  })).catch(error => { visualSpotters = undefined; throw error; });
  return visualSpotters;
}

function canScanLecture() {
  return Boolean(state.status.browserOcr && state.imported?.pdf && !state.imported.loadingDocuments);
}

function ocrStatus(message, error = false) {
  const status = el("ocr-status");
  status.textContent = message;
  status.dataset.error = String(error);
  status.hidden = !message;
}

function showScanPreview(entry, preferred) {
  state.ocrDraft = entry;
  el("ocr-results").hidden = !entry?.pages.some(Boolean);
  if (!entry) return;
  const firstUncertain = entry.pages.findIndex(page => page?.uncertain) + 1;
  const items = entry.pages.flatMap((page, index) => page ? [new Option(`Page ${index + 1}${page.uncertain ? " · check text" : ""}`, index + 1)] : []);
  el("ocr-page").replaceChildren(...items);
  el("ocr-page").value = String(preferred || firstUncertain || items[0]?.value || "");
  el("ocr-page").dispatchEvent(new Event("change"));
}

async function readScan(retryPage) {
  if (!canScanLecture()) return;
  const selected = state.imported;
  const reference = selected.pdf;
  const job = new AbortController();
  state.ocrJob = job;
  state.ocr = null;
  el("ocr-panel").open = true;
  controls();
  ocrStatus("Preparing the PDF on this device…");
  let reader;
  try {
    reader = await import("/ocr-reader.js");
    const entry = await reader.scanPdf(reference, { language: el("ocr-language").value, retryPage,
      rotation: Number(el("ocr-rotation").value), signal: job.signal,
      onProgress: message => ocrStatus(message), fetchPdf: () => fetch(savedContentUrl(reference.fileId, reference.subject), { signal: job.signal }) });
    if (selected !== state.imported) return;
    showScanPreview(entry, retryPage);
    const uncertain = entry.pages.flatMap((page, index) => page?.uncertain ? [index + 1] : []);
    ocrStatus(uncertain.length ? `Check pages ${uncertain.join(", ")}. You can rotate and retry them before starting Viva.` :
      "Text is ready to preview. Choose Use readable text for Viva to confirm it.");
  } catch (error) {
    if (selected !== state.imported) return;
    showScanPreview(reader?.savedScan(reference));
    ocrStatus(job.signal.aborted ? "Paused. Select Read scanned pages to resume." : error.message, !job.signal.aborted);
  } finally {
    if (state.ocrJob === job) state.ocrJob = null;
    controls();
  }
}

el("ocr-read").addEventListener("click", () => void run("Preparing OCR…", () => readScan(), ocrStatus));
el("ocr-retry").addEventListener("click", () => void run("Preparing OCR…", () => readScan(Number(el("ocr-page").value)), ocrStatus));
el("ocr-stop").addEventListener("click", () => state.ocrJob?.abort());
el("ocr-page").addEventListener("change", () => {
  const page = state.ocrDraft?.pages[Number(el("ocr-page").value) - 1];
  el("ocr-preview").textContent = page?.text || "No readable text on this page.";
});
el("ocr-use").addEventListener("click", () => {
  const draft = state.ocrDraft;
  const confirmed = draft?.pages.filter(page => page?.text && !page.uncertain) ?? [];
  const text = confirmed.map(page => page.text).join("\n\n").trim();
  if (text.length < 20) return ocrStatus("No dependable lecture text was found. Try rotating a page or choosing the scan’s language.", true);
  state.ocr = { text: text.slice(0, 40000).toWellFormed(), version: draft.version };
  const skipped = draft.count - confirmed.length;
  ocrStatus(`Readable text selected for Viva.${skipped ? ` ${skipped} pages are excluded.` : ""}${text.length > 40000 ? " Using the first 40,000 characters." : ""}`);
});

async function readSavedLecture() {
  clearSavedPreview();
  const file = saved.reading;
  if (!savedReading.open || !file) return;
  const url = savedContentUrl(file.id);
  if (file.preview === "pdf" || file.preview === "image") {
    const preview = el(file.preview === "pdf" ? "saved-pdf" : "saved-image");
    if (file.preview === "image") preview.alt = file.title;
    preview.src = url;
    preview.hidden = false;
    return;
  }
  const message = el("saved-preview-status");
  message.hidden = false;
  message.textContent = file.preview === "text" ? "Loading lecture text…" : "Download the lecture to read it in a compatible app.";
  if (file.preview !== "text") return;
  const controller = new AbortController();
  saved.preview = controller;
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error("Could not load this preview. Refresh the library or try downloading the file.");
    const content = await response.text();
    if (controller.signal.aborted) return;
    el("saved-text").textContent = content;
    el("saved-text").hidden = false;
    if (response.headers.get("x-study-tutor-truncated") === "true") {
      message.textContent = "Showing the beginning of this lecture. Download it to read the full text.";
    } else message.hidden = true;
  } catch (error) {
    if (!controller.signal.aborted) message.textContent = error.message;
  }
}

function openSavedLecture(lectureId) {
  const group = saved.groups.get(lectureId);
  if (!group) return closeSavedLecture();
  const files = rankedFiles(group);
  const file = files[0];
  el("import-result").hidden = true;
  const subject = savedSubject.value;
  if (saved.selection !== lectureId) savedReading.open = false;
  saved.selection = lectureId;
  saved.reading = files.find(item => item.preview) ?? file;
  el("saved-title").textContent = group.title;
  el("saved-reading-label").textContent = "Read " + saved.reading.title;
  el("saved-download").href = savedContentUrl(saved.reading.id) + "&download=1";
  el("saved-detail").hidden = false;
  if (!el("saved-practice").contains(viva)) el("saved-practice").append(viva);
  if (state.imported?.key !== subject + "/" + lectureId || state.imported?.reviewId || state.imported?.guided) {
    resetPractice();
    prepareLibraryLecture(libraryLecture(group));
  } else if (state.imported.documentId) {
    updateDocumentPreview(state.imported.documents?.find(item => item.id === state.imported.documentId));
  }
  renderLectureDocuments(state.imported);
  for (const button of savedLectures.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.value === lectureId));
  controls();
  highlightSection();
  if (savedReading.open) void readSavedLecture();
}

function rankedFiles(group) {
  return [...group.files.values()].sort((a, b) =>
    (a.practiceRank ?? 4) - (b.practiceRank ?? 4) || a.title.localeCompare(b.title, undefined, { numeric: true }));
}

function libraryLecture(group, subject = savedSubject.value, classTitle = savedSubject.selectedOptions[0]?.textContent) {
  const files = rankedFiles(group);
  const file = files[0];
  return { key: subject + "/" + group.id, reference: { subject, fileId: file.id }, title: group.title,
    classTitle, canPractice: Boolean(file.practiceRank), files,
    getDocuments: group.id.startsWith("page:") && !state.status.demo && !state.status.localChatGPT };
}

function eligibleDocument(file) {
  return Boolean(file.practiceRank) && !(state.status.tutorProvider === "cloudflare" && file.mimeType === "application/msword");
}

function renderLectureDocuments(active) {
  const list = el("lecture-documents-list");
  list.replaceChildren();
  for (const file of active.documents ?? active.files) {
    const item = document.createElement("li");
    const name = document.createElement("strong");
    name.textContent = file.title;
    name.dataset.keepLanguage = "";
    const actions = document.createElement("div");
    actions.className = "file-actions";
    if (file.preview) {
      const preview = document.createElement("button");
      preview.type = "button";
      preview.className = "quiet";
      preview.textContent = "Read";
      preview.setAttribute("aria-label", "Read " + file.title);
      preview.addEventListener("click", () => {
        updateDocumentPreview(file);
        savedReading.open = true;
        el("saved-reading-label").focus();
      });
      actions.append(preview);
    } else {
      const download = document.createElement("a");
      download.className = "button secondary";
      download.textContent = "Download";
      download.download = "";
      download.href = savedContentUrl(file.id, active.reference.subject) + "&download=1";
      actions.append(download);
    }
    if (eligibleDocument(file)) {
      const practice = document.createElement("button");
      practice.type = "button";
      practice.textContent = "Practice this file";
      practice.setAttribute("aria-label", "Practice " + file.title);
      practice.addEventListener("click", () => {
        if (state.busy || active !== state.imported) return;
        if (active.documents && active.documentId !== file.id) selectPracticeDocument(active, file);
        location.hash = "viva";
        highlightSection();
        el("practice-title").focus();
      });
      actions.append(practice);
    }
    if (file.preview === "pdf" && state.status.google && !state.status.demo && !state.status.localChatGPT) {
      const guide = document.createElement("button");
      guide.type = "button";
      guide.className = "quiet";
      guide.textContent = "Study guide";
      guide.setAttribute("aria-label", "Study guide for " + file.title);
      guide.addEventListener("click", () => void loadStudyTools().then(() => {
        if (active === state.imported) lectureGuide.open(file, active.reference.subject);
      }).catch(() => status("Lecture guides could not load. Refresh and try again.", true)));
      actions.append(guide);
      const spotter = document.createElement("button");
      spotter.type = "button";
      spotter.className = "quiet";
      spotter.textContent = "Make spotter";
      spotter.setAttribute("aria-label", "Make spotter from " + file.title);
      spotter.addEventListener("click", () => void loadVisualSpotters().then(editor => {
        if (active === state.imported) {
          openLibraryTool("spotters");
          return editor.openEditor(file, active.reference.subject);
        }
      }).catch(() => status("Visual spotters could not load. Refresh the page and try again.", true)));
      actions.append(spotter);
    }
    item.append(name, actions);
    list.append(item);
  }
}

function setLectureDocuments(active, files, preferred) {
  active.documents = files;
  const supported = files.filter(eligibleDocument);
  active.canPractice = Boolean(supported.length);
  active.needsDocument = files.length > 1 || Boolean(active.loadingDocuments || active.documentError);
  const chosen = supported.find(file => file.id === preferred) ?? (!active.needsDocument ? supported[0] : undefined);
  const picker = el("viva-document");
  picker.replaceChildren(...active.needsDocument ? [new Option("Choose a document", "")] : [], ...files.map(file => {
    const option = new Option(file.title + (eligibleDocument(file) ? "" : file.mimeType === "application/msword" ? " · convert to DOCX" : " · unavailable for Viva"), file.id);
    option.disabled = !eligibleDocument(file);
    return option;
  }));
  picker.value = chosen?.id ?? "";
  chooseLectureDocument(active, chosen);
  if (el("saved-practice").contains(viva)) {
    renderLectureDocuments(active);
    controls();
  }
}

function chooseLectureDocument(active, file) {
  if (active.documentId !== file?.id) {
    active.wordText = undefined;
    state.ocr = null;
    state.ocrDraft = null;
    el("ocr-results").hidden = true;
    ocrStatus("");
  }
  active.documentId = file?.id;
  active.pdf = undefined;
  active.docx = file?.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (file) {
    active.reference = { subject: active.reference.subject, fileId: file.id, exact: true };
    if (file.preview === "pdf") active.pdf = active.reference;
  }
  updateDocumentPreview(file);
  controls();
}

function updateDocumentPreview(file) {
  if (!file || !el("saved-practice").contains(viva) || saved.reading?.id === file.id) return;
  saved.reading = file;
  el("saved-reading-label").textContent = "Read " + file.title;
  el("saved-download").href = savedContentUrl(file.id) + "&download=1";
  if (savedReading.open) void readSavedLecture();
}

function prepareLibraryLecture(active) {
  state.imported = active;
  if (state.status.demo || state.status.localChatGPT) return;
  if (!active.getDocuments) return setLectureDocuments(active, active.files);
  void loadLectureDocuments(active);
}

async function loadLectureDocuments(active) {
  active.loadingDocuments = true;
  const preferred = active.documentId;
  setLectureDocuments(active, active.documents ?? active.files, preferred);
  const query = new URLSearchParams({ subject: active.reference.subject, fileId: active.reference.fileId });
  try {
    const { items } = await call("lecture-documents?" + query);
    if (state.imported !== active) return;
    if (!Array.isArray(items) || !items.length) throw new Error("The attachment list came back empty. Refresh the lecture and try again.");
    active.loadingDocuments = false;
    active.documentError = undefined;
    setLectureDocuments(active, items.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })), active.documentId ?? preferred);
  } catch (error) {
    if (state.imported !== active) return;
    active.loadingDocuments = false;
    active.documentError = error.message;
    setLectureDocuments(active, active.documents, active.documentId ?? preferred);
  }
}

function retryLectureDocuments() {
  if (state.imported?.getDocuments && !state.busy && !state.question && !state.questionSet && !state.imported.loadingDocuments) {
    void loadLectureDocuments(state.imported);
  }
}
el("viva-document-retry").addEventListener("click", retryLectureDocuments);
el("lecture-documents-retry").addEventListener("click", retryLectureDocuments);

function selectPracticeDocument(active, file) {
  if (state.question || state.questionSet || state.ocr) {
    resetPractice(Boolean(state.session));
    state.imported = active;
  }
  el("viva-document").value = file?.id ?? "";
  chooseLectureDocument(active, file);
}

el("viva-document").addEventListener("change", () => {
  const active = state.imported;
  if (!active?.documents || state.busy) return;
  const file = active.documents.find(item => item.id === el("viva-document").value);
  selectPracticeDocument(active, file);
});

function renderSavedLectures() {
  const groups = [...saved.groups.values()].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  savedLectures.replaceChildren();
  for (const group of groups) {
    const item = document.createElement("li");
    if (saved.selectMode) {
      const file = rankedFiles(group)[0];
      const key = savedSubject.value + "/" + group.id;
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = file.practiceRank ? key : "";
      checkbox.checked = Boolean(checkbox.value) && saved.selected.has(key);
      label.append(checkbox, document.createTextNode(group.title + (file.practiceRank ? "" : " · no Viva source")));
      const source = libraryLecture(group);
      if (checkbox.checked) saved.selected.set(key, source);
      if (!file.practiceRank) saved.selected.delete(key);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) saved.selected.set(key, source);
        else saved.selected.delete(key);
        renderSelection();
      });
      item.append(label);
    } else {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "quiet";
      button.value = group.id;
      button.textContent = group.title;
      if (state.status.localChatGPT && rankedFiles(group)[0].practiceRank) {
        button.classList.add("local-lecture-open");
        const action = document.createElement("span");
        action.className = "row-action";
        action.textContent = "Open";
        const title = document.createElement("span");
        title.textContent = group.title;
        button.replaceChildren(title, action);
      }
      button.setAttribute("aria-pressed", String(saved.selection === group.id));
      item.append(button);
    }
    savedLectures.append(item);
  }
  savedLectures.hidden = !groups.length;
  renderSelection();
}

function renderSelection() {
  el("saved-study-actions").hidden = !saved.groups.size && !saved.selectMode;
  el("select-practice").textContent = saved.selectMode ? "Done selecting" : "Select lectures for Viva";
  el("select-practice").setAttribute("aria-pressed", String(saved.selectMode));
  el("practice-selected").hidden = !saved.selectMode;
  el("selected-quiz").hidden = !saved.selectMode || state.status.demo;
  el("selection-count").hidden = !saved.selectMode;
  el("selection-count").textContent = saved.selected.size + " selected";
  controls();
}

async function loadSavedFiles(append = false) {
  const version = ++saved.fileVersion;
  const subject = savedSubject.value;
  if (subject !== saved.searchSubject) {
    saved.searchSubject = subject;
    savedSubject.dispatchEvent(new Event("study-class-changed"));
    flashcards?.render();
  }
  const priorGroup = saved.selection;
  if (!append) {
    el("quiz-sources").hidden = true;
    el("past-exam-preview").hidden = true;
    el("past-exam-status").textContent = "";
    el("past-exam-file").value = "";
    el("past-exam-paste").value = "";
    el("past-exam-key-file").value = "";
    el("past-exam-key-paste").value = "";
    renderPastBank(subject);
    saved.files = null;
    saved.groups.clear();
    savedLectures.replaceChildren();
    savedLectures.hidden = true;
    closeSavedLecture();
  }
  if (Object.hasOwn(libraryViews, location.hash.slice(1))) showLibraryTool(location.hash.slice(1));
  moreFiles.hidden = true;
  if (!subject) return;
  savedStatus.textContent = "Loading saved files…";
  try {
    const query = new URLSearchParams({ subject });
    if (append && saved.files) query.set("cursor", saved.files);
    const result = await call("saved-files?" + query);
    if (version !== saved.fileVersion) return;
    for (const file of result.items) addLibraryFile(saved.groups, file);
    const selection = saved.selection || (!append && saved.subject === subject ? priorGroup : "");
    saved.subject = subject;
    saved.files = result.next;
    savedSubject.dispatchEvent(new Event("study-class-loaded"));
    renderSavedLectures();
    if (!saved.selectMode && saved.groups.has(selection)) openSavedLecture(selection);
    else maybeOpenSingleLocalLecture();
    moreFiles.hidden = !saved.files;
    savedStatus.textContent = saved.groups.size ? "" : saved.files ? "Load more to look for lectures in this class." : "No saved lectures in this class.";
  } catch (error) {
    if (version !== saved.fileVersion) return;
    savedStatus.textContent = error.message;
    moreFiles.hidden = !saved.files;
  }
}

function addLibraryFile(groups, file) {
  let group = groups.get(file.group);
  if (!group) {
    group = { id: file.group, title: file.lectureTitle, titlePriority: file.titlePriority, files: new Map() };
    groups.set(group.id, group);
  }
  if (file.titlePriority > group.titlePriority) {
    group.title = file.lectureTitle;
    group.titlePriority = file.titlePriority;
  }
  group.files.set(file.id, file);
}

async function loadSavedSubjects({ append = false, preferred, title } = {}) {
  if (!state.status.google) {
    savedStatus.textContent = state.status.localChatGPT ? "Sign in with ChatGPT to see your local lectures." :
      "Connect Google Drive to see your saved lectures.";
    return;
  }
  const version = ++saved.version;
  el("saved-refresh").hidden = false;
  moreSubjects.hidden = true;
  savedStatus.textContent = state.status.localChatGPT ? "Loading local classes…" : "Loading subjects from Drive…";
  const selection = preferred || savedSubject.value;
  try {
    const query = append && saved.subjects ? "?" + new URLSearchParams({ cursor: saved.subjects }) : "";
    const result = await call("saved-subjects" + query);
    if (version !== saved.version) return;
    if (!append) savedSubject.replaceChildren();
    const existing = new Set(Array.from(savedSubject.options, item => item.value));
    for (const item of result.items) {
      if (!existing.has(item.id)) savedSubject.add(new Option(item.title, item.id));
    }
    if (preferred && title && !Array.from(savedSubject.options).some(item => item.value === preferred)) {
      savedSubject.add(new Option(title, preferred));
    }
    saved.subjects = result.next;
    moreSubjects.hidden = !saved.subjects;
    el("saved-subjects").hidden = !savedSubject.options.length && !saved.subjects;
    if (!savedSubject.options.length) {
      ++saved.fileVersion;
      saved.groups.clear();
      savedLectures.replaceChildren();
      savedLectures.hidden = true;
      closeSavedLecture();
      renderSelection();
      moreFiles.hidden = true;
      savedStatus.textContent = saved.subjects ? "Load more subjects to continue." :
        state.status.localChatGPT ? "No local lectures yet." : "No saved lectures yet. Import one from OneNote below.";
      return;
    }
    if (Array.from(savedSubject.options).some(item => item.value === selection)) savedSubject.value = selection;
    await loadSavedFiles();
  } catch (error) {
    if (version !== saved.version) return;
    savedStatus.textContent = error.message;
    moreSubjects.hidden = !saved.subjects;
  }
}

savedSubject.addEventListener("change", () => void loadSavedFiles());
function maybeOpenSingleLocalLecture() {
  if (state.status.localChatGPT && location.hash === "#viva" && !state.imported && !state.session &&
      !saved.selectMode && !saved.files && saved.groups.size === 1) openSavedLecture(saved.groups.keys().next().value);
}
savedLectures.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button || state.busy) return;
  endMultiPractice();
  openSavedLecture(button.value);
  el(location.hash === "#viva" ? "practice-title" : "saved-title").focus();
});
el("study-selected-lecture").addEventListener("click", () => {
  if (state.busy || !state.imported?.key) return;
  location.hash = "viva";
  highlightSection();
  el("practice-title").focus();
});
el("ask-selected-lecture").addEventListener("click", () => {
  const group = saved.groups.get(saved.selection);
  if (!group || state.busy || el("class-search").hidden || el("class-search-form").hidden) return;
  openLibraryTool("ask");
  const scope = el("class-search-lecture");
  if (![...scope.options].some(option => option.value === group.id)) scope.add(new Option(group.title, group.id));
  scope.value = group.id;
  scope.dispatchEvent(new Event("change"));
  el("class-search-query").focus();
});
savedReading.addEventListener("toggle", () => void readSavedLecture());
el("saved-refresh").addEventListener("click", () => void loadSavedSubjects());
moreSubjects.addEventListener("click", () => void loadSavedSubjects({ append: true }));
moreFiles.addEventListener("click", () => void loadSavedFiles(true));

async function openFromLibrary(subject, fileId, reading, classTitle) {
  if (state.busy) return;
  const request = saved.openRequest = (saved.openRequest ?? 0) + 1;
  location.hash = "saved";
  endMultiPractice();
  saved.selectMode = false;
  saved.selected.clear();
  if (![...savedSubject.options].some(option => option.value === subject)) {
    savedSubject.add(new Option(classTitle || "Selected class", subject));
    el("saved-subjects").hidden = false;
  }
  savedSubject.value = subject;
  await loadSavedFiles();
  while (request === saved.openRequest && savedSubject.value === subject) {
    const group = [...saved.groups.values()].find(item => item.files.has(fileId));
    if (group) {
      openSavedLecture(group.id);
      if (reading) savedReading.open = true;
      el("saved-title").focus();
      return;
    }
    if (!saved.files) break;
    const previous = saved.files;
    await loadSavedFiles(true);
    if (saved.files === previous) break;
  }
  if (request === saved.openRequest && savedSubject.value === subject) {
    savedStatus.textContent = "This copy may have moved or changed. Choose its lecture from the library.";
  }
}

async function* libraryPages(path, query) {
  const cursors = new Set();
  while (true) {
    const result = await call(path + "?" + query);
    yield* result.items;
    if (!result.next || cursors.has(result.next)) return;
    cursors.add(result.next);
    query.set("cursor", result.next);
  }
}

function examBank(subject) {
  const entries = readQuizStorage(bankPrefix + subject);
  return Array.isArray(entries) ? entries : [];
}

function renderPastBank(subject) {
  el("past-exams").hidden = !subject || state.status.demo;
  const count = examBank(subject).length;
  el("past-bank-count").textContent = `${count} saved past-exam questions.${progressSync ? "" : " Stored in this browser."}`;
  el("edit-past-bank").hidden = !count;
  el("practise-past-exams").hidden = !count;
}

function previewPastExams(questions, replace = false) {
  saved.pastPreview = { subject: savedSubject.value, replace, questions: questions.map((row, index) => {
    const field = document.createElement("fieldset");
    const heading = document.createElement("legend");
    heading.textContent = "Question " + (row.number ?? index + 1);
    field.append(heading);
    if (row.matchedKey) {
      const match = document.createElement("p");
      match.className = "muted";
      match.textContent = "Matched from the separate answer key.";
      field.append(match);
    }
    function editor(labelText, value, lines, limit) {
      const label = document.createElement("label");
      const input = document.createElement("textarea");
      input.rows = lines;
      input.maxLength = limit;
      input.value = value;
      label.append(labelText, input);
      field.append(label);
      return input;
    }
    const question = editor("Original question", row.question, 3, 6000);
    const options = editor("Choices, one per line", row.options.join("\n"), 3, 6000);
    const answer = editor("Answer key (letter or exact answer)", row.answer, 1, 2000);
    const source = editor("Exam name or year", row.source, 1, 160);
    const verified = document.createElement("input");
    verified.type = "checkbox";
    verified.checked = Boolean(row.verified);
    const verify = document.createElement("label");
    verify.append(verified, " I verified this answer with the exam key");
    const included = document.createElement("input");
    included.type = "checkbox";
    included.checked = true;
    const include = document.createElement("label");
    include.append(included, " Keep this question");
    field.append(verify, include);
    return { field, included, question, options, answer, verified, source };
  }) };
  el("past-exam-rows").replaceChildren(...saved.pastPreview.questions.map(row => row.field));
  el("past-exam-preview").hidden = false;
}

el("edit-past-bank").addEventListener("click", () => previewPastExams(examBank(savedSubject.value), true));
el("past-exam-import").addEventListener("submit", event => {
  event.preventDefault();
  const subject = savedSubject.value;
  if (!subject || state.busy) return;
  const file = el("past-exam-file").files[0];
  const paste = el("past-exam-paste").value;
  const keyFile = el("past-exam-key-file").files[0];
  const keyPaste = el("past-exam-key-paste").value.trim();
  const report = message => { el("past-exam-status").textContent = message; };
  const source = el("past-exam-source").value.trim() || file?.name || "";
  void run("Reading past exam questions…", async () => {
    const { readPastExam, readPastExamKey, matchPastExamKey } = await import("/past-exams.js");
    const options = { report, language: el("ocr-language").value };
    const questions = await readPastExam(file, paste, options);
    if (subject !== savedSubject.value) return;
    if (!questions.length) throw new Error("No readable exam questions were found.");
    let rows = questions;
    let message = "Compare the preview with the original and confirm any answer keys.";
    if (keyFile || keyPaste) {
      report("Reading the separate answer key…");
      const key = await readPastExamKey(keyFile, keyPaste, options);
      if (subject !== savedSubject.value) return;
      if (key.length) {
        const result = matchPastExamKey(questions, key);
        rows = result.questions;
        message = `Matched ${result.matched} answers. ${result.unmatched} key entries need review. Check the questions and confirm the answers below.`;
      } else {
        message = "No numbered answers were found in the key. Check its format or enter the answers below.";
      }
    }
    previewPastExams(rows.map(row => ({ ...row, source })));
    report(message);
  }, report);
});
el("past-exam-preview").addEventListener("submit", event => {
  event.preventDefault();
  const preview = saved.pastPreview;
  if (!preview || preview.subject !== savedSubject.value || state.busy) return;
  const items = preview.questions.filter(row => row.included.checked && row.question.value.trim()).map(row => {
    const options = row.options.value.split("\n").map(line => line.trim()).filter(Boolean);
    const answer = row.answer.value.trim();
    const exact = options.indexOf(answer);
    const index = exact >= 0 ? exact : /^[A-H]$/i.test(answer) ? answer.toUpperCase().charCodeAt(0) - 65 : -1;
    const verified = row.verified.checked && Boolean(answer) && (!options.length || options[index] !== undefined);
    return { question: row.question.value.trim(), options, answer: verified && options.length ? options[index] : answer,
      verified, source: row.source.value.trim() };
  });
  const previous = preview.replace ? [] : examBank(preview.subject);
  const seen = new Set(previous.map(row => JSON.stringify([row.question, row.options])));
  for (const row of items) {
    const identity = JSON.stringify([row.question, row.options]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    previous.push(row);
  }
  try {
    localStorage.setItem(bankPrefix + preview.subject, JSON.stringify(previous));
  } catch {
    el("past-exam-status").textContent = "Your browser could not save this bank. The preview is still open.";
    return;
  }
  renderPastBank(preview.subject);
  el("past-exam-preview").hidden = true;
  el("past-exam-file").value = "";
  el("past-exam-paste").value = "";
  el("past-exam-key-file").value = "";
  el("past-exam-key-paste").value = "";
  el("past-exam-status").textContent = "Past-exam bank saved.";
  progressSync?.changed("bank:" + preview.subject);
  void progressSync?.sync();
});

function configureQuizSources(selected = false, initialKind = "lectures") {
  if (!savedSubject.value || state.busy) return;
  const subject = savedSubject.value;
  const classTitle = savedSubject.selectedOptions[0].textContent;
  const report = message => { el("quiz-sources-status").textContent = message; };
  closeSavedLecture();
  el("quiz-sources").hidden = false;
  el("quiz-sources-form").hidden = true;
  el("quiz-kind").value = "lectures";
  el("quiz-sources-heading").focus();
  void run("Loading quiz sources…", async () => {
    let lectures;
    if (selected) {
      lectures = await Promise.all([...saved.selected.values()].map(async lecture => {
        if (!lecture.getDocuments) return lecture;
        const query = new URLSearchParams(lecture.reference);
        const { items } = await call("lecture-documents?" + query);
        return { ...lecture, files: items };
      }));
    } else {
      const groups = new Map();
      for await (const file of libraryPages("saved-files", new URLSearchParams({ subject }))) addLibraryFile(groups, file);
      lectures = [...groups.values()].map(group => libraryLecture(group, subject, classTitle))
        .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
    }
    saved.quizConfig = { subject, title: selected ? "Selected lectures" : classTitle, rows: [] };
    el("quiz-lecture-files").replaceChildren(...lectures.map(lecture => {
      const field = document.createElement("fieldset");
      const legend = document.createElement("legend");
      legend.textContent = lecture.title;
      legend.dataset.keepLanguage = "";
      const enabled = document.createElement("input");
      enabled.type = "checkbox";
      const include = document.createElement("label");
      include.append(enabled, " Include lecture");
      const select = document.createElement("select");
      select.setAttribute("aria-label", "Document for Viva");
      const eligible = lecture.files.filter(eligibleDocument);
      if (eligible.length !== 1) select.add(new Option("Choose a document", ""));
      for (const file of eligible) {
        const option = new Option(file.title, file.id);
        option.dataset.keepLanguage = "";
        select.add(option);
      }
      enabled.checked = Boolean(eligible.length);
      enabled.disabled = select.disabled = !eligible.length;
      if (!eligible.length) select.options[0].textContent = "No eligible document";
      enabled.addEventListener("change", () => { select.disabled = !enabled.checked; describeQuizSources(); });
      saved.quizConfig.rows.push({ lecture, enabled, select });
      field.append(legend, include, select);
      return field;
    }));
    const hasBank = Boolean(examBank(subject).length);
    for (const option of el("quiz-kind").options) option.disabled = option.value !== "lectures" && !hasBank;
    if (initialKind === "past" && hasBank) {
      el("quiz-kind").value = "past";
      el("class-question-count").value = String(Math.min(10, examBank(subject).length));
    }
    el("quiz-sources-form").hidden = false;
    describeQuizSources();
  }, report);
}

function describeQuizSources() {
  const config = saved.quizConfig;
  if (!config) return;
  const count = Number(el("class-question-count").value);
  const kind = el("quiz-kind").value;
  const included = config.rows.filter(row => row.enabled.checked).length;
  const bankSize = examBank(config.subject).length;
  const available = count - Number(kind === "mixed");
  el("class-question-count-value").value = String(count);
  el("quiz-lecture-files").hidden = kind === "past";
  el("quiz-sources-status").textContent = kind === "past" ? `${bankSize} past-exam questions available.` :
    included > available ? `${included} lectures selected. Increase the question count or uncheck some lectures.` :
    `${included} lectures selected. Choose each document before starting.`;
}

el("class-quiz").addEventListener("click", () => configureQuizSources());
el("practise-past-exams").addEventListener("click", () => {
  if (state.busy || !examBank(savedSubject.value).length) return;
  openLibraryTool("saved");
  configureQuizSources(false, "past");
});
el("selected-quiz").addEventListener("click", () => configureQuizSources(true));
el("class-question-count").addEventListener("input", describeQuizSources);
el("quiz-kind").addEventListener("change", describeQuizSources);
el("quiz-sources-form").addEventListener("submit", event => {
  event.preventDefault();
  const config = saved.quizConfig;
  if (!config || state.busy) return;
  const kind = el("quiz-kind").value;
  const count = Number(el("class-question-count").value);
  const bank = examBank(config.subject);
  const rows = kind === "past" ? [] : config.rows.filter(row => row.enabled.checked);
  if ((kind !== "past" && (!rows.length || rows.length > count - Number(kind === "mixed") || rows.some(row => !row.select.value))) ||
      (kind === "past" && bank.length < count) || (kind === "mixed" && !bank.length)) {
    el("quiz-sources-status").textContent = "Choose sources for each included lecture and a question count that fits the available sources.";
    return;
  }
  const sources = rows.map(({ lecture, select }) => {
    const file = lecture.files.find(item => item.id === select.value);
    return { title: lecture.title, classTitle: lecture.classTitle, fileName: file.title, preview: file.preview,
      docx: file.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      reference: { subject: lecture.reference.subject, fileId: file.id, exact: true } };
  });
  closeSavedLecture();
  endMultiPractice();
  resetPractice();
  state.imported = { title: config.title };
  state.quizSetup = { kind, count, sources, bank: kind === "lectures" ? [] : bank.slice(0, count) };
  el("question-count").value = String(count);
  el("quiz-sources").hidden = true;
  location.hash = "viva";
  highlightSection();
  controls();
  el("practice-title").focus();
});

const normalizeSearch = value => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
el("library-search").addEventListener("submit", async event => {
  event.preventDefault();
  const status = el("search-status");
  const results = el("search-results");
  const button = event.currentTarget.querySelector("button");
  const input = normalizeSearch(el("lecture-search").value.trim());
  if (!input) return;
  button.disabled = true;
  results.replaceChildren();
  results.hidden = true;
  status.hidden = false;
  status.textContent = "Searching lecture titles…";
  let unavailable = 0;
  try {
    for await (const subject of libraryPages("saved-subjects", new URLSearchParams())) {
      const groups = new Map();
      try {
        for await (const file of libraryPages("saved-files", new URLSearchParams({ subject: subject.id }))) {
          const existing = groups.get(file.group);
          if (!existing || file.titlePriority > existing.titlePriority) groups.set(file.group, file);
        }
      } catch (error) {
        if (error.status !== 404) throw error;
        unavailable++;
      }
      for (const file of groups.values()) {
        if (results.childElementCount >= 30) break;
        if (!normalizeSearch(file.lectureTitle).includes(input)) continue;
        const row = document.createElement("li");
        const open = document.createElement("button");
        open.type = "button";
        open.className = "quiet";
        open.textContent = file.lectureTitle + " · " + subject.title;
        open.addEventListener("click", () => void openFromLibrary(subject.id, file.id, false, subject.title));
        row.append(open);
        results.append(row);
      }
      if (results.childElementCount >= 30) break;
    }
    const count = results.childElementCount;
    results.hidden = !count;
    status.textContent = count ? count + (count === 1 ? " lecture found." : " lectures found.") : "No matching lecture titles.";
    if (count >= 30) status.textContent += " Narrow your search for more specific results.";
    if (unavailable) status.textContent += " Some classes were unavailable.";
  } catch (error) {
    results.hidden = !results.childElementCount;
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

async function withReviewSource(item, open) {
  if (state.busy) return;
  const request = state.reviewOpenRequest = (state.reviewOpenRequest ?? 0) + 1;
  try {
    const { source, document } = await call("review-source?id=" + item.id);
    if (request === state.reviewOpenRequest && !state.busy) await open({ ...item, source, document });
  } catch (error) {
    if (request === state.reviewOpenRequest) status(error.message, true);
  }
}

function beginReviewedLecture(item, fresh) {
  if (state.busy) return;
  closeSavedLecture();
  endMultiPractice();
  resetPractice();
  state.imported = { reference: item.source, title: item.lectureTitle, classTitle: item.classTitle,
    ...(fresh ? { reviewId: item.id } : {}) };
  if (item.document) setLectureDocuments(state.imported, [item.document]);
  el("viva-mode").value = "practice";
  el("viva-progress").textContent = item.lectureTitle;
  el("viva-progress").hidden = false;
  location.hash = "viva";
  highlightSection();
  controls();
  viva.scrollIntoView({ block: "nearest" });
}

el("more-review").addEventListener("click", () => void loadReview(true));
el("continue-viva").addEventListener("click", () => {
  if (state.imported) {
    location.hash = "viva";
    return;
  }
  if (state.reviewItems[0]) void withReviewSource(state.reviewItems[0], item => beginReviewedLecture(item, false));
});
el("find-lecture").addEventListener("click", () => {
  location.hash = "saved";
  highlightSection();
  el("lecture-search").focus();
});

el("select-practice").addEventListener("click", () => {
  saved.selectMode = !saved.selectMode;
  if (saved.selectMode) closeSavedLecture();
  else saved.selected.clear();
  renderSavedLectures();
});

function endMultiPractice() {
  if (!state.session) return;
  state.session = null;
  el("review").before(viva);
  el("multi-practice").hidden = true;
  el("session-results").hidden = true;
  resetPractice();
  highlightSection();
}

function showSessionLecture(keepConsent = false) {
  const session = state.session;
  resetPractice(keepConsent);
  prepareLibraryLecture(session.lectures[session.index]);
  const progress = el("viva-progress");
  progress.textContent = "Lecture " + (session.index + 1) + " of " + session.lectures.length + " · " + state.imported.title;
  progress.hidden = false;
  el("next-viva").textContent = "Skip lecture";
  el("next-viva").hidden = false;
  controls();
}

el("practice-selected").addEventListener("click", () => {
  if (state.busy || saved.selected.size < 2) return;
  closeSavedLecture();
  endMultiPractice();
  state.session = { index: 0, lectures: [...saved.selected.values()], results: [], answers: [], finished: false };
  el("multi-practice").hidden = false;
  el("multi-practice-slot").append(viva);
  location.hash = "viva";
  highlightSection();
  showSessionLecture();
  viva.scrollIntoView({ block: "nearest" });
});

function finishViva(session) {
  if (session.answers.some(Boolean) && !state.status.demo && !consent.checked) {
    return vivaStatus("Allow the tutor to process your answers before finishing.", true);
  }
  void run("Finishing Viva…", async () => {
    if (session.answers.some(Boolean)) {
      session.grading = true;
      el("next-viva").textContent = "Retry unfinished grading";
      const total = session.answers.filter(Boolean).length;
      let graded = 0;
      for (const [index, answer] of session.answers.entries()) {
        if (!answer) continue;
        graded += 1;
        if (session.results[index]) continue;
        vivaStatus("Reviewing answer " + graded + " of " + total + "…");
        session.results[index] = await call("feedback", { ...answer, ...tutorConsent() });
      }
      session.answers = [];
    }
    showSessionSummary(session);
  }, vivaStatus);
}

el("next-viva").addEventListener("click", () => {
  const session = state.session;
  if (!session || state.busy) return;
  if (session.grading) return finishViva(session);
  if (!session.answers[session.index]) session.results[session.index] ??= { feedback: "Skipped." };
  if (session.index + 1 < session.lectures.length) {
    session.index += 1;
    showSessionLecture(true);
    el("start").focus();
    return;
  }
  finishViva(session);
});

function showSessionSummary(session) {
  session.finished = true;
  resetPractice();
  const results = el("session-results");
  results.replaceChildren(...session.lectures.map((item, index) => {
    const entry = document.createElement("li");
    const title = document.createElement("strong");
    title.textContent = item.title;
    title.dataset.keepLanguage = "";
    const feedback = document.createElement("p");
    feedback.textContent = session.results[index].feedback;
    entry.append(title, feedback);
    if (session.results[index].evidence) {
      const quote = document.createElement("blockquote");
      quote.textContent = session.results[index].evidence;
      entry.append(quote);
    }
    return entry;
  }));
  results.hidden = false;
  const completed = session.results.filter(result => result.id).length;
  vivaStatus(completed + " of " + session.lectures.length + " lectures answered.");
  void loadReview();
}

async function* oneNoteItems(kind, parent, task) {
  const query = new URLSearchParams();
  if (parent) query.set("parent", parent);
  const cursors = new Set();
  while (!task?.stopped) {
    const result = await call(kind + "?" + query);
    yield* result.items;
    if (!result.next) break;
    if (cursors.has(result.next)) throw new Error("OneNote repeated a continuation. Run the sync again.");
    cursors.add(result.next);
    query.set("cursor", result.next);
  }
}

async function* notebookClasses(notebookId, report, task) {
  const queue = [{ id: notebookId, path: [], root: true }];
  const seenGroups = new Set();
  const seenClasses = new Set();
  for (const group of queue) {
    if (task?.stopped) return;
    const location = group.path.join(" / ");
    try {
      for await (const item of oneNoteItems(group.root ? "sections" : "group-sections", group.id, task)) {
        if (seenClasses.has(item.id)) continue;
        seenClasses.add(item.id);
        yield { ...item, title: [...group.path, item.title].join(" / "), groupPath: location };
      }
    } catch (error) {
      if (error.status === 401 || error.status === 429) throw error;
      report(location || "Notebook classes", error);
    }
    try {
      for await (const item of oneNoteItems(group.root ? "groups" : "group-groups", group.id, task)) {
        if (seenGroups.has(item.id)) continue;
        seenGroups.add(item.id);
        queue.push({ id: item.id, path: [...group.path, item.title] });
      }
    } catch (error) {
      if (error.status === 401 || error.status === 429) throw error;
      report(location ? location + " subsections" : "Notebook section groups", error);
    }
  }
}

async function listOneNote(kind, parent) {
  const items = [];
  for await (const item of oneNoteItems(kind, parent)) items.push(item);
  return items;
}

notebook.addEventListener("change", () => run("Opening classes…", async () => {
  resetLecture();
  options(section, "All classes in notebook");
  options(lecture, "All lectures in class");
  if (!notebook.value) return importStatus("Choose a notebook.");
  const items = [];
  let incomplete = false;
  for await (const item of notebookClasses(notebook.value, () => { incomplete = true; })) items.push(item);
  options(section, "All classes in notebook", items);
  for (const [index, item] of items.entries()) section.options[index + 1].dataset.groupPath = item.groupPath;
  importStatus(incomplete ? "Some classes could not be listed. Sync will report any unavailable sections." : "");
}, importStatus));
section.addEventListener("change", () => run("Opening lectures…", async () => {
  resetLecture();
  options(lecture, "All lectures in class");
  const items = section.value ? await listOneNote("pages", section.value) : [];
  options(lecture, "All lectures in class", items);
  importStatus(section.value && !items.length ? "No lectures found in this class." : "");
}, importStatus));
lecture.addEventListener("change", resetLecture);
consent.addEventListener("change", controls);

el("stop-import").addEventListener("click", () => {
  if (!importTask) return;
  importTask.stopped = true;
  el("stop-import").disabled = true;
  importStatus("Stopping after the current lecture…");
});

async function syncOneNote() {
  const task = { stopped: false };
  importTask = task;
  el("stop-import").disabled = false;
  el("stop-import").hidden = false;
  const counts = { saved: 0, updated: 0, unchanged: 0, issues: 0 };
  const issues = el("import-issues");
  const issueList = issues.querySelector("ul");
  issues.hidden = true;
  issues.open = false;
  issueList.replaceChildren();
  function issue(title, error) {
    counts.issues += 1;
    const row = document.createElement("li");
    row.textContent = title + " · " + error.message;
    issueList.append(row);
    issues.hidden = false;
  }
  function summary() {
    return counts.saved + " saved, " + counts.updated + " updated, " + counts.unchanged + " unchanged, " + counts.issues + " to check.";
  }
  const seenPages = new Set();
  let lastSubject;
  try {
    const classes = section.value ? [{ id: section.value, title: section.selectedOptions[0].textContent,
      groupPath: section.selectedOptions[0].dataset.groupPath }] :
      notebookClasses(notebook.value, issue, task);
    for await (const item of classes) {
      if (task.stopped) break;
      try {
        for await (const page of oneNoteItems("pages", item.id, task)) {
          if (task.stopped) break;
          if (seenPages.has(page.id)) continue;
          seenPages.add(page.id);
          importStatus(summary() + " Checking " + page.title + "…");
          try {
            const result = await call("import", { pageId: page.id, sync: true, sectionId: item.id, groupPath: item.groupPath });
            counts[result.outcome] += 1;
            lastSubject = result;
            if (result.skippedAttachments) issue(page.title, new Error(result.skippedAttachments + " attachment(s) could not be imported."));
          } catch (error) {
            if (error.status === 401 || error.status === 429) throw error;
            issue(page.title, error);
          }
        }
      } catch (error) {
        if (error.status === 401 || error.status === 429) throw error;
        issue(item.title, error);
      }
    }
    importStatus((task.stopped ? "Sync stopped. " : "") + summary(), counts.issues > 0);
    if (!task.stopped && !counts.issues && seenPages.size) {
      const time = new Date().toISOString();
      try { localStorage.setItem("study-tutor-last-sync", time); } catch { /* Storage may be unavailable. */ }
      showSyncTime(time);
    }
  } catch (error) {
    importStatus(summary() + " Sync paused. " + error.message, true);
  } finally {
    importTask = null;
    el("stop-import").hidden = true;
    void loadSavedSubjects({ preferred: section.value ? lastSubject?.subjectId : undefined, title: lastSubject?.subjectTitle });
  }
}

function showSyncTime(time) {
  if (!time || !Number.isFinite(Date.parse(time))) return;
  el("last-sync").textContent = "Last successful sync on this browser · " +
    Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(time));
  el("last-sync").hidden = false;
}

el("import-form").addEventListener("submit", (event) => {
  event.preventDefault();
  el("import-issues").hidden = true;
  if (!lecture.value) {
    void run("Checking OneNote for changes…", syncOneNote, importStatus);
    return;
  }
  run("Importing the selected lecture…", async () => {
    const pageId = lecture.value;
    resetLecture();
    const imported = await call("import", { pageId, sectionId: section.value, groupPath: section.selectedOptions[0]?.dataset.groupPath });
    closeSavedLecture();
    endMultiPractice();
    state.imported = { reference: { pageId, subject: imported.subjectId },
      title: imported.title, classTitle: imported.subjectTitle, canPractice: imported.canPractice !== false };
    el("import-result").hidden = false;
    el("import-title").textContent = imported.title;
    const files = imported.files ?? [];
    if (files.length) setLectureDocuments(state.imported, files.map(file => ({ id: file.fileId, title: file.name, mimeType: file.mimeType,
      practiceRank: /^(application\/(pdf|msword|vnd\.openxmlformats-officedocument\.wordprocessingml\.document)|text\/plain)$/.test(file.mimeType) ? 1 : null,
      preview: file.mimeType === "application/pdf" ? "pdf" : null })));
    const fileList = el("drive-files");
    fileList.replaceChildren();
    for (const file of files) {
      const item = document.createElement("li");
      const anchor = document.createElement("a");
      anchor.textContent = file.name;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      link(anchor, file.link);
      if (!anchor.hidden) {
        item.append(anchor);
        fileList.append(item);
      }
    }
    fileList.hidden = !fileList.childElementCount;
    link(el("drive-link"), files.length ? null : imported.link);
    link(el("source-link"), imported.sourceLink);
    const destination = state.status.demo ? "Sample Drive" : "your Google Drive";
    const summary = files.length ? `${files.length} ${files.length === 1 ? "file" : "files"} saved to ${destination}.` : "Study copy saved to " + destination + ".";
    const skipped = imported.skippedAttachments ? " " + imported.skippedAttachments + " unsupported or unavailable attachments skipped." : "";
    const practice = imported.canPractice === false ? " Add a PDF, Word attachment, or visible OneNote text for viva practice." :
      state.status.tutor ? "" : " The live tutor model still needs setup.";
    importStatus(summary + skipped + practice);
    void loadSavedSubjects({ preferred: imported.subjectId, title: imported.subjectTitle });
  }, importStatus);
});
function startQuestion() {
  if (!state.status.demo && state.quizSetup?.kind !== "past" && !consent.checked) {
    vivaStatus("Allow the tutor to use this lecture before starting a question.", true);
    consent.focus();
    return;
  }
  if (state.busy || !state.imported || state.imported.loadingDocuments || state.imported.canPractice === false ||
      (state.imported.needsDocument && !state.imported.documentId)) return;
  void run("Preparing your question…", async () => {
    const active = state.imported;
    const questionFormat = el("question-format").value;
    const count = state.quizSetup?.count ?? Number(el("question-count").value);
    const ocr = state.ocr ?? undefined;
    let documentText;
    let result;
    try {
      if (state.quizSetup) {
        const setup = state.quizSetup;
        await generateQuestionSet({ ...setup, format: questionFormat, title: active.title, problems: [] });
        return;
      }
      if (active.docx && !active.wordText) {
        vivaStatus("Reading the selected Word file in your browser…");
        const { readDocx } = await import("/docx-reader.js");
        const { subject, fileId } = active.reference;
        active.wordText = await readDocx(await fetch(savedContentUrl(fileId, subject) + "&download=1"));
        if (active !== state.imported) return;
        vivaStatus("Preparing your question…");
      }
      documentText = active.wordText;
      const request = { ...active.reference, reviewId: active.reviewId, guidedTopic: active.guided?.id, questionFormat, ocr, documentText,
        previousQuestions: state.previousQuestions.slice(-5).map(item => item.slice(0, 500)),
        mock: questionSetMode() || el("viva-mode").value === "mock", ...tutorConsent() };
      if (questionSetMode()) {
        await generateQuestionSet({ kind: "lectures", count, format: questionFormat, title: active.title, bank: [], problems: [],
          sources: [{ title: active.title, classTitle: active.classTitle, reference: active.reference, request,
            preview: active.pdf ? "pdf" : undefined }] });
        return;
      }
      const firstFormat = questionFormat === "mixed" ? quizFormats[0] : questionFormat;
      result = await call("question", { ...request, questionFormat: firstFormat });
    } catch (error) {
      if (documentText && error.status === 409) active.wordText = undefined;
      if (!["pdf_needs_ocr", "gateway_failure"].includes(error.code) || ocr || !canScanLecture() || active !== state.imported) throw error;
      vivaStatus("Preparing the PDF in your browser. Review the extracted text before using it for Viva.");
      await readScan();
      return;
    }
    const { question, hint, options, token } = result;
    if (active !== state.imported) return;
    state.question = question;
    state.previousQuestions.push(question);
    if (!state.session) {
      el("viva-progress").textContent = `Question ${state.previousQuestions.length}`;
      el("viva-progress").hidden = false;
    }
    state.questionFormat = questionFormat;
    state.questionToken = token;
    state.guidedProof = result.guidedProof;
    state.questionOcr = ocr;
    state.questionDocumentText = documentText;
    state.hint = hint;
    state.assisted = false;
    state.answered = false;
    state.submission = crypto.randomUUID();
    el("question").textContent = question;
    el("answer").value = "";
    el("written-answer").hidden = Boolean(options);
    el("answer").disabled = Boolean(options);
    el("answer-choices").hidden = !options;
    el("choice-list").replaceChildren(...(options ?? []).map((option, index) => {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "viva-choice";
      input.value = String(index);
      input.required = true;
      label.append(input, document.createTextNode(option));
      return label;
    }));
    el("answer-form").hidden = false;
    el("viva-feedback").hidden = true;
    el("viva-evidence").hidden = true;
    el("hint-text").hidden = true;
    el("viva-hint").hidden = !hint || el("viva-mode").value !== "practice";
    (el("choice-list").querySelector("input") ?? el("answer")).focus();
    vivaStatus("Your viva question is ready.");
  }, vivaStatus);
}
el("start").addEventListener("click", startQuestion);
el("next-question").addEventListener("click", startQuestion);
el("viva-mode").addEventListener("change", controls);
el("question-count").addEventListener("input", controls);
el("question-count").addEventListener("change", controls);
el("delivery-mode").addEventListener("change", () => {
  el("question-count").value = el("delivery-mode").value === "set" ? "5" : "1";
  controls();
});

function saveQuiz(generation) {
  try {
    localStorage.setItem(draftKey, JSON.stringify({ generation }));
    progressSync?.changed("quiz");
    return true;
  } catch { return false; }
}

async function quizSourceRequest(source) {
  if (source.request) return source.request;
  let documentText;
  if (source.docx && state.status.browserOcr) {
    const { readDocx } = await import("/docx-reader.js");
    documentText = await readDocx(await fetch(savedContentUrl(source.reference.fileId, source.reference.subject) + "&download=1"));
  }
  return source.request = { ...source.reference, documentText, mock: true };
}

async function questionFromSource(source, details) {
  const request = await quizSourceRequest(source);
  const submit = () => call("question", { ...request, ...details, ...tutorConsent(), savedSet: true });
  try { return await submit(); }
  catch (error) {
    if (!["pdf_needs_ocr", "gateway_failure"].includes(error.code) || request.ocr || source.preview !== "pdf" || !state.status.browserOcr) throw error;
    const { scanPdf } = await import("/ocr-reader.js");
    const entry = await scanPdf(source.reference, { language: el("ocr-language").value, signal: new AbortController().signal, cache: false,
      onProgress: vivaStatus, fetchPdf: () => fetch(savedContentUrl(source.reference.fileId, source.reference.subject)) });
    const text = entry.pages.filter(page => !page.uncertain).map(page => page.text).join("\n\n").slice(0, 40000).toWellFormed();
    if (!text.trim()) throw new Error("The selected PDF needs a clearer scan before it can be used in a quiz.");
    request.ocr = { text, version: entry.version };
    return submit();
  }
}

async function generateQuestionSet(generation) {
  const { count, format: chosenFormat, sources, bank, problems, kind } = generation;
  const pastCount = kind === "past" ? count : kind === "mixed" ?
    Math.min(bank.length, count - sources.length, Math.max(1, Math.floor(count / 3))) : 0;
  // Give each lecture one slot before adding repeats. The remaining slots come from the past-exam bank.
  const lectureCount = count - pastCount;
  let issue = "";
  let savedDraft = true;
  while (problems.length < count) {
    const index = problems.length;
    vivaStatus(`Preparing question ${problems.length + 1} of ${count}…`);
    try {
      let next;
      if (index >= lectureCount) {
        const past = bank[index - lectureCount];
        next = { question: past.question, options: past.options.length ? past.options : undefined,
          format: past.options.length ? "multiple-choice" : "short-answer", past };
      } else {
        const slot = index % sources.length;
        const format = chosenFormat === "mixed" ? quizFormats[index % quizFormats.length] : chosenFormat;
        const previousQuestions = problems.filter(item => item.slot === slot).slice(-6).map(item => item.question.slice(0, 500));
        const item = await questionFromSource(sources[slot], { questionFormat: format, previousQuestions });
        const normalize = text => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
        if (problems.some(problem => normalize(problem.question) === normalize(item.question))) {
          if (!generation.duplicateRetry) {
            generation.duplicateRetry = true;
            continue;
          }
          throw new Error("The tutor returned a repeated question.");
        }
        next = { ...item, format, slot };
      }
      problems.push({ ...next, submission: crypto.randomUUID() });
      generation.duplicateRetry = false;
      savedDraft = saveQuiz(generation);
    } catch (error) {
      issue = error.message;
      break;
    }
  }
  if (!problems.length) throw new Error(issue || "No questions could be prepared.");
  displayQuestionSet(generation);
  vivaStatus(issue ? `Prepared ${problems.length} of ${count}. ${issue} You can answer these questions or continue generating.` :
    savedDraft ? "" : "Your browser could not save this quiz. Keep this tab open.");
}

function displayQuestionSet(generation) {
  const { problems } = generation;
  const items = el("question-set-items");
  items.replaceChildren();
  const entries = problems.map((problem, index) => {
    const { question, options } = problem;
    const field = document.createElement("fieldset");
    const heading = document.createElement("legend");
    heading.textContent = `${index + 1}. ${question}`;
    field.append(heading);
    const source = problem.past?.source || generation.sources[problem.slot]?.fileName || generation.sources[problem.slot]?.title;
    if (source) {
      const credit = document.createElement("p");
      credit.className = "fine";
      credit.dataset.keepLanguage = "";
      credit.textContent = source;
      field.append(credit);
    }
    const inputs = options ? options.map((option, choice) => {
      const label = document.createElement("label");
      label.className = "set-option";
      label.dataset.keepLanguage = "";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "set-choice-" + index;
      input.value = String(choice);
      input.required = true;
      input.checked = problem.choice === index;
      label.append(input, document.createTextNode(option));
      field.append(label);
      return input;
    }) : [document.createElement("textarea")];
    if (!options) {
      const [answer] = inputs;
      answer.rows = 3;
      answer.maxLength = 3000;
      answer.required = true;
      answer.value = problem.answer ?? "";
      answer.setAttribute("aria-label", "Answer to question " + (index + 1));
      field.append(answer);
    }
    const feedback = document.createElement("p");
    feedback.className = "question";
    feedback.hidden = true;
    const evidence = document.createElement("blockquote");
    evidence.hidden = true;
    field.append(feedback, evidence);
    items.append(field);
    const entry = { problem, inputs, field, feedback, evidence };
    if (generation.submitting) field.disabled = true;
    if (problem.result) showQuizFeedback(entry, problem.result);
    return entry;
  });
  state.questionSet = { entries, generation, finished: false };
  el("grade-question-set").textContent = generation.submitting ? "Retry unfinished feedback" : "Submit question set";
  el("viva-progress").textContent = `${problems.length} of ${generation.count} questions prepared`;
  el("viva-progress").hidden = false;
  controls();
  el("practice-title").focus();
}

function showQuizFeedback(entry, reply) {
  const label = assessmentLabel[reply.assessment];
  entry.feedback.textContent = [label, reply.feedback].filter(Boolean).join(" · ");
  entry.feedback.hidden = false;
  entry.evidence.textContent = reply.evidence ?? "";
  entry.evidence.hidden = !reply.evidence;
}

function updateQuizAnswers(set) {
  for (const { problem, inputs } of set.entries) {
    if (problem.options) {
      problem.choice = inputs.findIndex(input => input.checked);
      problem.answer = problem.options[problem.choice] ?? "";
    } else {
      problem.answer = inputs[0].value;
    }
  }
}

function pastExamFeedback(past, answer) {
  if (!past.verified) return { assessment: "insufficient", feedback: "No verified answer key. Your answer was recorded for self-review." };
  if (past.options.length) {
    return { assessment: answer === past.answer ? "demonstrated" : "revisit", feedback: "Verified answer: " + past.answer };
  }
  const assessment = answer.toLowerCase().trim() === past.answer.toLowerCase().trim() ? "demonstrated" : "insufficient";
  return { assessment, feedback: "Compare your response with the verified answer: " + past.answer };
}

el("question-set").addEventListener("input", () => {
  const set = state.questionSet;
  if (!set || set.finished || state.busy) return;
  updateQuizAnswers(set);
  saveQuiz(set.generation);
});

el("save-quiz").addEventListener("click", () => {
  const set = state.questionSet;
  if (!set || set.finished || state.busy) return;
  updateQuizAnswers(set);
  if (!saveQuiz(set.generation)) return vivaStatus("Your browser could not save this quiz. Keep this tab open.", true);
  closeSavedLecture();
  resetPractice();
  location.hash = "saved";
  highlightSection();
  controls();
  el("resume-quiz").focus();
  if (progressSync) el("study-progress").open = true;
  void progressSync?.sync();
});

el("resume-quiz").addEventListener("click", () => {
  const draft = quizDraft();
  if (!draft || state.busy) return;
  closeSavedLecture();
  endMultiPractice();
  resetPractice();
  const { generation } = draft;
  state.imported = { title: generation.title };
  const { kind, count, sources, bank } = generation;
  state.quizSetup = { kind, count, sources, bank };
  location.hash = "viva";
  highlightSection();
  displayQuestionSet(generation);
});

el("continue-quiz-generation").addEventListener("click", () => {
  const set = state.questionSet;
  if (!set || set.finished || set.generation.submitting || state.busy || !consent.checked) return;
  updateQuizAnswers(set);
  set.generation.duplicateRetry = false;
  void run("Preparing questions…", () => generateQuestionSet(set.generation), vivaStatus);
});

el("question-set").addEventListener("submit", event => {
  event.preventDefault();
  const set = state.questionSet;
  if (!set || set.finished || state.busy || (!consent.checked && set.generation.kind !== "past")) return;
  updateQuizAnswers(set);
  if (set.generation.problems.some(item => !item.answer?.trim())) return vivaStatus("Answer each question before submitting the set.", true);
  set.generation.submitting = true;
  saveQuiz(set.generation);
  for (const entry of set.entries) entry.field.disabled = true;
  el("grade-question-set").textContent = "Retry unfinished feedback";
  void run("Grading your question set…", async () => {
    for (const [index, entry] of set.entries.entries()) {
      const { problem } = entry;
      if (problem.result) continue;
      vivaStatus(`Grading answer ${index + 1} of ${set.entries.length}…`);
      const source = set.generation.sources[problem.slot];
      problem.result = problem.past ? pastExamFeedback(problem.past, problem.answer.trim()) : await call("feedback", {
        ...source.reference, lectureTitle: source.title, classTitle: source.classTitle,
        questionFormat: problem.format, question: problem.question, token: problem.token, submission: problem.submission,
        ocr: problem.token ? undefined : source.request?.ocr, documentText: problem.token ? undefined : source.request?.documentText,
        answer: problem.answer.trim(), choice: problem.choice, ...tutorConsent(),
      });
      showQuizFeedback(entry, problem.result);
      saveQuiz(set.generation);
    }
    set.finished = true;
    try {
      localStorage.removeItem(draftKey);
      progressSync?.changed("quiz");
      void progressSync?.sync();
    } catch { /* Results remain visible in this tab. */ }
    const demonstrated = set.generation.problems.filter(item => item.result.assessment === "demonstrated").length;
    const revisit = set.generation.problems.filter(item => item.result.assessment === "revisit").length;
    el("question-set-summary").textContent = `${demonstrated} of ${set.entries.length} demonstrated · ${revisit} to revisit`;
    el("question-set-summary").hidden = false;
    vivaStatus(set.generation.kind === "past" ? "Past-exam feedback is shown below." : "Lecture feedback saved to Review.");
    if (set.generation.kind !== "past") void loadReview();
    controls();
    el("new-question-set").focus();
  }, vivaStatus);
});

el("new-question-set").addEventListener("click", () => {
  const { imported, quizSetup } = state;
  const ocr = state.ocr;
  const count = el("question-count").value;
  const format = el("question-format").value;
  resetPractice(true);
  state.imported = imported;
  state.quizSetup = quizSetup;
  state.ocr = ocr;
  el("delivery-mode").value = "set";
  el("question-count").value = count;
  controls();
  el("question-format").value = format;
  el("question-count").focus();
});

el("viva-hint").addEventListener("click", () => {
  if (state.busy || !state.hint || state.answered) return;
  state.assisted = true;
  el("hint-text").textContent = state.hint;
  el("hint-text").hidden = false;
  el("viva-hint").hidden = true;
});
el("answer-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (state.busy || state.answered || !state.imported || !state.question || (!state.status.demo && !consent.checked)) return;
  const active = state.imported;
  const selected = el("choice-list").querySelector("input:checked");
  const answer = state.questionToken ? selected?.parentElement.textContent : el("answer").value.trim();
  if (!answer) return vivaStatus("Enter your answer before submitting.", true);
  const submission = { ...active.reference, reviewId: active.reviewId, guidedTopic: active.guided?.id, guidedProof: state.guidedProof, lectureTitle: active.title,
    classTitle: active.classTitle, question: state.question, answer, submission: state.submission, assisted: state.assisted,
    questionFormat: state.questionFormat, token: state.questionToken, choice: selected ? Number(selected.value) : undefined,
    ocr: state.questionToken ? undefined : state.questionOcr,
    documentText: state.questionToken ? undefined : state.questionDocumentText };
  const session = state.session;
  if (session && el("viva-mode").value === "mock") {
    session.answers[session.index] = submission;
    state.answered = true;
    el("next-viva").textContent = session.index + 1 === session.lectures.length ? "Finish Viva" : "Next lecture";
    vivaStatus("Answer recorded in this tab. Feedback appears when you finish.");
    controls();
    return;
  }
  run("Reviewing your answer…", async () => {
    const reply = await call("feedback", { ...submission, ...tutorConsent() });
    if (active !== state.imported) return;
    state.answered = true;
    el("viva-hint").hidden = true;
    el("viva-feedback").textContent = reply.feedback;
    el("viva-feedback").hidden = false;
    el("viva-evidence").textContent = reply.evidence;
    el("viva-evidence").hidden = !reply.evidence;
    void loadReview();
    if (session) {
      session.results[session.index] = reply;
      el("next-viva").textContent = session.index + 1 === session.lectures.length ? "Finish Viva" : "Next lecture";
    }
    if (reply.guidedSaved) {
      void guidedRevision?.reload();
      vivaStatus("Feedback and guided revision progress saved.");
    } else vivaStatus("Feedback saved to your review.");
  }, vivaStatus);
});
el("disconnect").addEventListener("click", () => run("Disconnecting your accounts…", async () => {
  await call("disconnect", {});
  try { sessionStorage.removeItem("study-tutor-ocr"); } catch { /* Storage may be disabled. */ }
  location.reload();
}));
el("signout").addEventListener("submit", () => {
  try { sessionStorage.removeItem("study-tutor-ocr"); } catch { /* Storage may be disabled. */ }
});
el("tutor-check").addEventListener("click", () => {
  const report = (message, error = false) => {
    const result = el("tutor-check-status");
    result.hidden = false;
    result.textContent = message;
    result.dataset.error = String(error);
  };
  void run("Testing Viva with a fictional lecture…", async () => {
    const result = await call("tutor-check", { aiConsent: true });
    report(result.demo ? "Sample mode uses a simulated tutor connection." : "The tutor generated a question from the sample. The connection works.");
  }, report);
});

function reportLocal(message, error = false) {
  const result = el("local-account");
  result.textContent = message;
  result.dataset.error = String(error);
}

el("local-signin").addEventListener("click", () => {
  void run("Opening ChatGPT sign-in…", async () => {
    const { destination } = await call("local-signin", {});
    const target = new URL(destination);
    if (target.origin !== "https://auth.openai.com" || target.pathname !== "/api/accounts/authorize") {
      throw new Error("ChatGPT returned an unexpected sign-in address.");
    }
    location.assign(target.href);
  }, reportLocal);
});

el("local-signout").addEventListener("click", () => {
  void run("Disconnecting ChatGPT…", async () => {
    const { revoked } = await call("local-signout", {});
    const message = revoked ? "ChatGPT was disconnected from this app." :
      "Disconnected on this computer. Check ChatGPT settings to remove any remaining connection.";
    location.assign("/?chatgpt=" + encodeURIComponent(message) + "#library");
  }, reportLocal);
});

el("local-model").addEventListener("change", () => {
  void run("Changing ChatGPT model…", async () => {
    const { selected } = await call("local-models", { selected: el("local-model").value });
    state.status.tutor = Boolean(selected);
    reportLocal("Connected to ChatGPT · " + el("local-model").selectedOptions[0].textContent);
  }, reportLocal);
});

function reportLocalImport(message, error = false) {
  const result = el("local-import-status");
  result.hidden = false;
  result.textContent = message;
  result.dataset.error = String(error);
}

function renderLocalFiles() {
  const list = el("local-file-list");
  list.replaceChildren();
  for (const [key, file] of localFiles) {
    const row = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = file.name;
    name.dataset.keepLanguage = "";
    const remove = document.createElement("button");
    remove.className = "quiet";
    remove.type = "button";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", "Remove " + file.name);
    remove.addEventListener("click", () => {
      localFiles.delete(key);
      renderLocalFiles();
      el("local-import-status").hidden = true;
      el("local-drop").focus();
    });
    row.append(name, remove);
    list.append(row);
  }
  list.hidden = !localFiles.size;
  controls();
}

function queueLocalFiles(files) {
  if (state.busy) return;
  const rejected = [];
  for (const file of files) {
    if (!/\.(pdf|docx?|txt)$/i.test(file.name) || file.size === 0 || file.size > 100_000_000) {
      rejected.push(file.name);
      continue;
    }
    const key = file.name.toLocaleLowerCase();
    localFiles.set(key, file);
  }
  renderLocalFiles();
  const count = localFiles.size;
  reportLocalImport((count ? count + (count === 1 ? " file ready. " : " files ready. ") : "") +
    (rejected.length ? "Choose non-empty PDF, Word, or text files up to 100 MB. Skipped: " + rejected.join(", ") : ""), !!rejected.length);
  if (!rejected.length) el("local-import-status").hidden = !count;
}

function queueTransferredFiles(transfer) {
  const files = [...(transfer?.files ?? [])];
  if (!files.length) {
    for (const item of transfer?.items ?? []) {
      const file = item.kind === "file" ? item.getAsFile() : null;
      if (file) files.push(file);
    }
  }
  if (files.length) queueLocalFiles(files);
  else reportLocalImport("The browser didn’t receive a file. Save the attachment from OneNote first, then drop or browse for the saved file.", true);
}

const localDrop = el("local-drop");
localDrop.addEventListener("beforeinput", event => event.preventDefault());
localDrop.addEventListener("paste", event => {
  event.preventDefault();
  if (!state.busy) queueTransferredFiles(event.clipboardData);
});
localDrop.addEventListener("dragover", event => {
  event.preventDefault();
  if (state.busy) return;
  event.dataTransfer.dropEffect = "copy";
  localDrop.dataset.dragging = "";
});
localDrop.addEventListener("dragleave", () => delete localDrop.dataset.dragging);
localDrop.addEventListener("drop", event => {
  event.preventDefault();
  delete localDrop.dataset.dragging;
  if (!state.busy) queueTransferredFiles(event.dataTransfer);
});
el("local-files").addEventListener("change", event => {
  queueLocalFiles(event.currentTarget.files);
  event.currentTarget.value = "";
});

el("local-import").addEventListener("submit", event => {
  event.preventDefault();
  void run("Adding local lectures…", async () => {
    const classTitle = el("local-class").value.trim();
    const files = [...localFiles];
    if (!classTitle || !files.length) throw new Error("Choose a class and at least one lecture file.");
    const failures = [];
    let last;
    for (const [key, file] of files) {
      try {
        const query = new URLSearchParams({ class: classTitle, name: file.name });
        const response = await fetch("/api/local-import?" + query, { method: "POST", body: file });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error ?? "Could not add this file.");
        last = { ...result, filename: file.name.trim() };
        localFiles.delete(key);
      } catch (error) { failures.push(file.name + " · " + error.message); }
    }
    const count = files.length - failures.length;
    reportLocalImport(count + (count === 1 ? " lecture added." : " lectures added.") + (failures.length ? " " + failures.join(" ") : ""), Boolean(failures.length));
    renderLocalFiles();
    if (last) {
      state.lastLocalLecture = last;
      el("local-start-added").hidden = false;
      void loadSavedSubjects({ preferred: last.subjectId, title: last.subjectTitle });
    }
  }, reportLocalImport);
});

el("local-start-added").addEventListener("click", async () => {
  const last = state.lastLocalLecture;
  if (!last || state.busy) return;
  closeSavedLecture();
  endMultiPractice();
  resetPractice();
  saved.selectMode = false;
  saved.selected.clear();
  location.hash = "viva";
  await loadSavedSubjects({ preferred: last.subjectId, title: last.subjectTitle });
  const match = [...saved.groups.values()].find(group => [...group.files.values()].some(file => file.title === last.filename));
  if (!match) return;
  openSavedLecture(match.id);
  el("practice-title").focus();
});

async function initializeLocal() {
  document.body.classList.add("local-study-mode");
  el("local-viva-nav").hidden = false;
  el("local-viva-home").hidden = false;
  highlightSection();
  el("cloud-import-panel").hidden = true;
  el("cloud-accounts").hidden = true;
  el("local-import-panel").hidden = !state.status.google;
  el("local-chatgpt").hidden = false;
  el("local-signout").hidden = !state.status.google;
  el("notice").textContent = "Local Study Tutor · Lecture files and reviews are saved on this computer.";
  el("notice").hidden = false;
  const current = new URL(location.href);
  const signInError = current.searchParams.get("chatgpt");
  if (signInError) {
    current.searchParams.delete("chatgpt");
    history.replaceState(null, "", current);
    reportLocal(signInError, true);
  }
  if (!state.status.connected) {
    if (!signInError) reportLocal("Sign in and allow Study Tutor to use your ChatGPT plan.");
    if (!location.hash) location.hash = "library";
  } else {
    reportLocal("Connected to ChatGPT" + (state.status.account ? " · " + state.status.account : ""));
    try {
      const { items, selected } = await call("local-models");
      options(el("local-model"), "Choose a model", items);
      el("local-model").value = selected ?? "";
      el("local-model-row").hidden = !items.length;
      state.status.tutor = Boolean(selected);
      if (!items.length) reportLocal("This ChatGPT connection returned no available models.", true);
    } catch (error) { reportLocal(error.message, true); }
  }
  if (state.status.google) {
    void loadSavedSubjects();
    void loadReview();
  } else {
    savedStatus.textContent = "Sign in with ChatGPT to see your local lectures.";
  }
  status("");
}

run("Opening your workspace…", async () => {
  state.status = await call("status");
  highlightSection();
  if (state.status.localChatGPT) return initializeLocal();
  const { microsoft, google, demo, googleLogin } = state.status;
  if (google && !demo) void initializeProgressSync();
  if (google && !demo) {
    void loadVisualSpotters().then(highlightSection).catch(() => status("Visual spotters could not load. Refresh the page and try again.", true));
    void import("/class-search.js").then(({ setupClassSearch }) => setupClassSearch({ subjectSelect: savedSubject, call,
      contentUrl: savedContentUrl, provider: () => state.status.tutor && state.status.tutorProvider,
      listedLectures: () => [...saved.groups.values()],
    })).then(highlightSection).catch(() => {
      el("class-search").hidden = false;
      el("class-search-form").hidden = true;
      el("class-search-status").textContent = "Class search could not load. Refresh the page and try again.";
      highlightSection();
    });
    void import("/guided-revision.js").then(({ setupGuidedRevision }) => {
      guidedRevision = setupGuidedRevision({ classSelect: savedSubject, call, examBank,
        lectureOptions: () => [...saved.groups.values()].filter(group => [...group.files.values()].some(eligibleDocument)),
        teach(title) {
          const panel = el("class-search");
          if (panel.hidden || el("class-search-form").hidden) return status("Refresh the page to open class search.", true);
          openLibraryTool("ask");
          el("class-search-lecture").value = "";
          const query = el("class-search-query");
          query.value = title;
          query.dispatchEvent(new Event("input"));
          el("class-search-form").requestSubmit();
          query.focus();
        },
        freshViva(topic, lectureId) {
          if (state.busy || !saved.groups.has(lectureId)) return;
          closeSavedLecture();
          endMultiPractice();
          openSavedLecture(lectureId);
          if (!state.imported) return;
          state.imported.guided = topic;
          el("viva-mode").value = "practice";
          location.hash = "viva";
          highlightSection();
          controls();
          el("practice-title").focus();
        },
      });
      highlightSection();
    }).catch(() => {
      el("guided-revision").hidden = false;
      el("guided-topic-form").hidden = true;
      el("guided-status").textContent = "Guided revision could not load. Refresh the page and try again.";
      highlightSection();
    });
  }
  void loadSavedSubjects();
  try { showSyncTime(localStorage.getItem("study-tutor-last-sync")); } catch { /* Storage may be unavailable. */ }
  el("microsoft").textContent = state.status.microsoftRemembered ? "OneNote connected" : microsoft ? "Reconnect OneNote to remember it" : "Connect OneNote";
  el("google").textContent = state.status.googleRemembered ? "Google Drive connected" : google ? "Reconnect Drive to remember it" : "Connect Google Drive";
  el("disconnect").hidden = demo || !(microsoft || google);
  el("signout").hidden = !googleLogin;
  document.querySelector('[data-passkey="register"]').hidden = !googleLogin ||
    typeof window.PublicKeyCredential?.parseCreationOptionsFromJSON !== "function" ||
    typeof window.PublicKeyCredential?.parseRequestOptionsFromJSON !== "function";
  el("microsoft").dataset.connected = microsoft;
  el("google").dataset.connected = google;
  if (demo) {
    for (const provider of ["microsoft", "google"]) el(provider).removeAttribute("href");
    el("microsoft").textContent = "Sample OneNote";
    el("google").textContent = "Sample Google Drive";
    el("notice").textContent = "Sample mode. Imports and review use demo data on this computer.";
    el("notice").hidden = false;
  }
  void loadReview();
  if (!microsoft) return status("Connect OneNote to find your classes.");
  status("");
  // OneNote discovery must not block practice on lectures already saved to Drive.
  void listOneNote("notebooks").then(items => {
    options(notebook, "Choose a notebook", items);
    notebook.disabled = state.busy || notebook.options.length <= 1;
    if (!items.length) importStatus("No OneNote notebooks found.");
  }).catch(error => importStatus("Could not load OneNote notebooks. " + error.message, true));
});
