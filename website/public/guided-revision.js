const ignored = new Set("a an the of to and in on for el la los las de del para con en y un una".split(" "));
const normalize = text => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const terms = text => (normalize(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter(word => !ignored.has(word) && word.length > 1);

export function relevantQuestions(title, questions) {
  const wanted = [...new Set(terms(title))];
  if (!wanted.length) return [];
  return questions.map(item => {
    const indexed = terms(`${item.topic ?? ""} ${item.question}`);
    const match = wanted.filter(term => indexed.some(word => word === term ||
      (Math.min(word.length, term.length) >= 5 && (word.startsWith(term) || term.startsWith(word))))).length;
    return { item, match };
  }).filter(({ match }) => match >= (wanted.length === 1 ? 1 : Math.max(2, Math.ceil(wanted.length * 0.6))))
    .sort((left, right) => right.match - left.match).map(({ item }) => item);
}

const outcomeLabel = { untested: "Not yet tested", revisit: "Needs another try", assisted: "Practised with help", independent: "Answered independently" };
const methodLabel = { self: "Self-rated", exam: "Verified exam key", viva: "Viva feedback", spotter: "Visual spotter · self-rated" };

export function setupGuidedRevision({ classSelect, call, examBank, lectureOptions, teach, freshViva }) {
  const el = id => document.getElementById(id);
  const panel = el("guided-revision");
  const status = el("guided-status");
  const practice = el("guided-practice");
  const question = el("guided-question");
  const titleInput = el("guided-topic-title");
  const form = el("guided-topic-form");
  const seen = new Map();
  let session = 0;
  let requests = 0;
  let questions = [];
  let saving = false;

  function button(label, action) {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "quiet";
    control.textContent = label;
    control.addEventListener("click", action);
    return control;
  }

  function closeQuestion() {
    session++;
    question.replaceChildren();
    practice.hidden = true;
  }

  async function reload() {
    const subject = classSelect.value;
    const request = ++requests;
    if (!subject) { status.textContent = "Choose a class in the lecture library first."; return; }
    status.textContent = "Loading revision topics…";
    try {
      const response = await call("guided-revision?" + new URLSearchParams({ subject }));
      if (request !== requests || subject !== classSelect.value) return;
      questions = response.questions;
      const suggestions = [...new Set(questions.map(item => item.topic).filter(title => title?.trim()))];
      el("guided-suggestions").replaceChildren(...suggestions.map(title => new Option(title, title)));
      const now = new Date();
      const category = item => item.due ? Number(new Date(item.due) > now) * 2 : 1;
      const items = [...response.items].sort((a, b) => category(a) - category(b) || (a.due ?? "").localeCompare(b.due ?? ""));
      el("guided-topics").replaceChildren(...items.map(topic => topicRow(topic, now)));
      status.textContent = items.length ? "" : "Add a topic from your lecture or choose a suggestion from Viva.";
    } catch (error) { if (request === requests) status.textContent = error.message; }
  }

  function topicRow(topic, now) {
    const item = document.createElement("li");
    const name = document.createElement("strong");
    name.textContent = topic.title;
    name.dataset.keepLanguage = "";
    const progress = document.createElement("p");
    progress.textContent = outcomeLabel[topic.outcome];
    if (topic.method) {
      const method = document.createElement("span");
      method.textContent = methodLabel[topic.method];
      progress.append(" · ", method);
    }
    if (topic.due) {
      const due = document.createElement("p");
      const date = new Date(topic.due);
      due.textContent = date <= now ? "Ready to revisit" : `Next review ${date.toLocaleDateString(document.documentElement.lang || undefined)}`;
      item.append(name, progress, due);
    } else item.append(name, progress);
    const actions = document.createElement("div");
    actions.className = "saved-study-actions";
    actions.append(button("Learn from my notes", () => teach(topic.title)),
      button("Practise saved question", () => openQuestion(topic)));
    item.append(actions);
    return item;
  }

  function addFreshViva(topic) {
    const lectures = lectureOptions();
    if (!lectures.length) return;
    const picker = document.createElement("select");
    picker.replaceChildren(new Option("Choose a lecture", ""), ...lectures.map(lecture => new Option(lecture.title, lecture.id)));
    picker.setAttribute("aria-label", "Lecture for fresh Viva");
    const fresh = button("Prepare fresh Viva", () => { if (picker.value) freshViva(topic, picker.value); });
    fresh.disabled = true;
    picker.addEventListener("change", () => { fresh.disabled = !picker.value; });
    const actions = document.createElement("div");
    actions.className = "saved-study-actions";
    actions.append(picker, fresh);
    question.append(actions);
  }

  function openQuestion(topic) {
    closeQuestion();
    const sessionId = session;
    const submission = crypto.randomUUID();
    const attempted = seen.get(topic.id) ?? new Set();
    const exams = examBank(classSelect.value).filter(item => item.verified);
    const candidates = [...relevantQuestions(topic.title, exams), ...relevantQuestions(topic.title, questions)];
    const candidate = candidates.find(item => !attempted.has(item.question)) ?? candidates[0];
    practice.hidden = false;
    el("guided-practice-title").focus();
    if (!candidate) {
      const message = document.createElement("p");
      message.textContent = "No matching verified exam or saved Viva question. Open a related lecture for fresh Viva.";
      question.append(message);
      addFreshViva(topic);
      return;
    }
    const prompt = document.createElement("p");
    prompt.textContent = candidate.question;
    prompt.dataset.keepLanguage = "";
    const source = document.createElement("p");
    source.textContent = candidate.verified ? "Verified past-exam question" : "Saved Viva question";
    const result = document.createElement("p");
    result.setAttribute("role", "status");
    const actions = document.createElement("div");
    actions.className = "saved-study-actions";
    question.append(source, prompt, actions, result);
    const rate = async (outcome, method) => {
      if (saving) return;
      saving = true;
      for (const control of actions.querySelectorAll("button")) control.disabled = true;
      try {
        await call("guided-revision", { action: "review", topic: topic.id, submission, outcome, method });
        attempted.add(candidate.question);
        seen.set(topic.id, attempted);
        if (session !== sessionId) return;
        result.textContent = "Revision progress saved.";
        actions.replaceChildren(button("Another saved question", () => openQuestion(topic)));
        void reload();
      } catch (error) {
        if (session === sessionId) {
          result.textContent = error.message;
          actions.replaceChildren(button("Retry saving result", () => void rate(outcome, method)));
        }
      } finally { saving = false; }
    };
    if (candidate.verified && candidate.options?.length) {
      for (const option of candidate.options) {
        const choice = button(option, () => {
          answer.hidden = false;
          answer.textContent = candidate.answer;
          void rate(option === candidate.answer ? "independent" : "revisit", "exam");
        });
        choice.dataset.keepLanguage = "";
        actions.append(choice);
      }
    } else {
      actions.append(button("Reveal saved feedback", () => {
        answer.hidden = false;
        answer.textContent = candidate.answer || [candidate.feedback, candidate.evidence].filter(Boolean).join("\n\n");
        actions.replaceChildren(button("I recalled it", () => void rate("independent", "self")),
          button("I needed help", () => void rate("assisted", "self")), button("I missed it", () => void rate("revisit", "self")));
      }));
    }
    const answer = document.createElement("blockquote");
    answer.hidden = true;
    question.append(answer);
    addFreshViva(topic);
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const subject = classSelect.value;
    if (!subject || !titleInput.value.trim()) return;
    const submit = form.querySelector("button");
    submit.disabled = true;
    try {
      await call("guided-revision", { action: "add", subject, title: titleInput.value });
      if (classSelect.value === subject) { titleInput.value = ""; await reload(); }
    } catch (error) { status.textContent = error.message; }
    finally { submit.disabled = false; }
  });
  panel.addEventListener("toggle", () => { if (panel.open) void reload(); });
  classSelect.addEventListener("study-class-changed", () => {
    closeQuestion();
    questions = [];
    el("guided-topics").replaceChildren();
    el("guided-suggestions").replaceChildren();
    titleInput.value = "";
    if (panel.open) void reload();
  });
  panel.hidden = false;
  return { reload };
}
