const fullPage = [0, 0, 1, 1];
const bounded = (value, min, max) => Math.min(max, Math.max(min, value));

export function normalizedRectangle({ x, y, width, height }, pageWidth, pageHeight) {
  if (![x, y, width, height, pageWidth, pageHeight].every(Number.isFinite) || pageWidth <= 0 || pageHeight <= 0) return null;
  const left = bounded(x / pageWidth, 0, 1);
  const top = bounded(y / pageHeight, 0, 1);
  const right = bounded((x + width) / pageWidth, left, 1);
  const bottom = bounded((y + height) / pageHeight, top, 1);
  return right - left >= 0.001 && bottom - top >= 0.001 ? [left, top, right - left, bottom - top] : null;
}

export function drawSpotter(canvas, page, { crop, masks }, revealed = false) {
  const pixels = rect => rect.map((value, index) => value * (index % 2 ? page.height : page.width));
  const [x, y, width, height] = pixels(crop ?? fullPage);
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d");
  context.drawImage(page, x, y, width, height, 0, 0, canvas.width, canvas.height);
  if (revealed) return;
  context.fillStyle = "#151924";
  const horizontalScale = canvas.width / width;
  const verticalScale = canvas.height / height;
  for (const rect of masks) {
    const [left, top, maskWidth, maskHeight] = pixels(rect);
    const startX = Math.floor((left - x) * horizontalScale);
    const startY = Math.floor((top - y) * verticalScale);
    const endX = Math.ceil((left + maskWidth - x) * horizontalScale);
    const endY = Math.ceil((top + maskHeight - y) * verticalScale);
    context.fillRect(startX, startY, endX - startX, endY - startY);
  }
}

const overlaps = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
let cropperAssets;
function loadCropper() {
  cropperAssets ??= Promise.all([import("/ocr/cropper.mjs"), new Promise((resolve, reject) => {
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = "/ocr/cropper.css";
    style.onload = resolve;
    style.onerror = () => { style.remove(); reject(new Error("Could not load the image selection editor.")); };
    document.head.append(style);
  })]).then(([module]) => module.default).catch(error => { cropperAssets = undefined; throw error; });
  return cropperAssets;
}

async function readPdf(url, signal) {
  const { openSavedPdf } = await import("/ocr-reader.js");
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("This lecture PDF could not be opened.");
  const result = await openSavedPdf(response);
  if (signal.aborted) {
    await result.loading.destroy();
    signal.throwIfAborted();
  }
  return result;
}

async function renderPage(pdf, number, signal) {
  signal.throwIfAborted();
  const page = await pdf.getPage(number);
  const canvas = document.createElement("canvas");
  const size = page.getViewport({ scale: 1 });
  const scale = Math.min(3, 1800 / Math.max(size.width, size.height));
  const viewport = page.getViewport({ scale });
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const render = page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport, background: "white" });
  const cancel = () => render.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try { await render.promise; return canvas; }
  finally { signal.removeEventListener("abort", cancel); page.cleanup(); }
}

export function setupVisualSpotters({ classSelect, call, contentUrl, updateRevision }) {
  const el = id => document.getElementById(id);
  const panel = el("visual-spotters");
  const message = el("spotter-status");
  const form = el("spotter-form");
  const pageInput = el("spotter-page");
  const image = el("spotter-page-image");
  const coordinates = ["spotter-x", "spotter-y", "spotter-width", "spotter-height"].map(el);
  let edit;
  let practice;
  let request = 0;

  function closeEditor() {
    const previous = edit;
    edit = undefined;
    previous?.controller.abort();
    previous?.cropper?.destroy();
    void previous?.loading?.destroy().catch(() => {});
    image.removeAttribute("src");
    image.hidden = true;
    el("spotter-tools").hidden = true;
    el("spotter-editor").hidden = true;
    el("spotter-show-page").disabled = true;
    pageInput.disabled = true;
  }

  function closePractice() {
    practice?.controller.abort();
    practice = undefined;
    el("spotter-practice").hidden = true;
    el("spotter-practice-image").hidden = true;
    el("spotter-practice-image").width = 0;
    for (const id of ["spotter-reveal", "spotter-source", "spotter-revealed-answer", "spotter-ratings"]) el(id).hidden = true;
  }

  async function reload() {
    const subject = classSelect.value;
    const latest = ++request;
    if (!subject) { message.textContent = "Choose a class in the lecture library first."; return; }
    try {
      const { items } = await call("visual-spotters?" + new URLSearchParams({ subject }));
      if (latest !== request || classSelect.value !== subject) return;
      const now = new Date();
      const category = card => !card.due ? 1 : new Date(card.due) <= now ? 0 : 2;
      items.sort((a, b) => category(a) - category(b) || (a.due ?? "").localeCompare(b.due ?? ""));
      el("spotter-list").replaceChildren(...items.map(card => {
        const row = document.createElement("li");
        const title = document.createElement("strong");
        title.textContent = card.prompt;
        title.dataset.keepLanguage = "";
        const source = document.createElement("p");
        source.textContent = [card.fileTitle, `PDF page ${card.page}`, card.topicTitle].filter(Boolean).join(" · ");
        const due = document.createElement("p");
        const date = card.due && new Date(card.due);
        due.textContent = !date ? "Not yet tested" : date <= now ? "Ready to revisit" :
          `Next review ${date.toLocaleDateString(document.documentElement.lang || undefined)}`;
        const start = document.createElement("button");
        start.type = "button";
        start.className = "quiet";
        start.textContent = "Practise spotter";
        start.addEventListener("click", () => void openPractice(card, subject));
        row.append(title, source, due, start);
        return row;
      }));
      if (!items.length && !edit && !practice) message.textContent = "Open a lecture PDF and choose Make spotter to create your first card.";
    } catch (error) { if (latest === request) message.textContent = error.message; }
  }

  function preview(editor, open = true) {
    if (open) el("spotter-preview").open = true;
    drawSpotter(el("spotter-preview-image"), editor.image, editor);
    el("spotter-clear-crop").disabled = !editor.crop;
    el("spotter-undo-mask").disabled = !editor.masks.length;
    el("spotter-save").disabled = !editor.crop && !editor.masks.length;
  }

  async function showPage(editor) {
    const page = Number(pageInput.value);
    if (editor.rendering || !editor.pdf || !pageInput.checkValidity() || !Number.isInteger(page)) return;
    if (editor.page === page) return;
    editor.rendering = true;
    editor.cropper?.destroy();
    editor.cropper = undefined;
    image.hidden = true;
    el("spotter-tools").hidden = true;
    el("spotter-show-page").disabled = true;
    pageInput.disabled = true;
    message.textContent = "Rendering PDF page…";
    try {
      const canvas = await renderPage(editor.pdf, page, editor.controller.signal);
      if (edit !== editor) return;
      editor.page = page;
      editor.image = canvas;
      editor.crop = null;
      editor.masks = [];
      image.src = canvas.toDataURL("image/png");
      image.hidden = false;
      el("spotter-preview").open = false;
      for (const [index, input] of coordinates.entries()) input.value = index < 2 ? "20" : "50";
      editor.cropper = new editor.Cropper(image, { viewMode: 1, autoCrop: false, dragMode: "crop", background: false,
        movable: false, zoomable: false, rotatable: false, scalable: false, checkCrossOrigin: false, checkOrientation: false,
        ready() {
          if (edit !== editor) return;
          el("spotter-tools").hidden = false;
          preview(editor, false);
          message.textContent = "";
        },
      });
      if (page > 1) el("spotter-editor-title").focus();
    } catch (error) { if (edit === editor) { pageInput.value = String(editor.page || 1); message.textContent = error.message; } }
    finally {
      editor.rendering = false;
      if (edit === editor) { el("spotter-show-page").disabled = false; pageInput.disabled = false; }
    }
  }

  async function openEditor(file, subject) {
    if (subject !== classSelect.value) return;
    closePractice();
    closeEditor();
    const editor = { file, subject, id: crypto.randomUUID(), controller: new AbortController() };
    edit = editor;
    form.reset();
    pageInput.value = "1";
    el("spotter-topic").replaceChildren(new Option("No linked topic", ""));
    panel.open = true;
    el("spotter-editor").hidden = false;
    el("spotter-file").textContent = file.title;
    el("spotter-editor-title").focus();
    message.textContent = "Opening saved PDF…";
    void call("guided-revision?" + new URLSearchParams({ subject })).then(({ items }) => {
      if (edit === editor) for (const topic of items) el("spotter-topic").add(new Option(topic.title, topic.id));
    }).catch(() => {});
    try {
      const { loading, version } = await readPdf(contentUrl(file.id, subject), editor.controller.signal);
      editor.loading = loading;
      editor.version = version;
      [editor.Cropper, editor.pdf] = await Promise.all([loadCropper(), loading.promise]);
      if (edit !== editor) return;
      pageInput.max = String(editor.pdf.numPages);
      pageInput.disabled = false;
      await showPage(editor);
    } catch (error) { if (edit === editor) message.textContent = error.message; }
  }

  async function openPractice(card, subject) {
    closeEditor();
    closePractice();
    const review = { card, subject, submission: crypto.randomUUID(), controller: new AbortController() };
    practice = review;
    el("spotter-practice-title").textContent = card.prompt;
    el("spotter-practice").hidden = false;
    el("spotter-practice-title").focus();
    message.textContent = "Opening spotter image…";
    const url = contentUrl(card.fileId, subject);
    let loading;
    try {
      const pdf = await readPdf(url, review.controller.signal);
      loading = pdf.loading;
      if (pdf.version !== card.version) throw new Error("This PDF has changed. Create a new spotter using the updated page.");
      review.image = await renderPage(await loading.promise, card.page, review.controller.signal);
      if (practice !== review) return;
      const canvas = el("spotter-practice-image");
      drawSpotter(canvas, review.image, card);
      canvas.hidden = false;
      el("spotter-reveal").hidden = false;
      el("spotter-source").href = url + "#page=" + card.page;
      message.textContent = "";
    } catch (error) { if (practice === review) message.textContent = error.message; }
    finally { await loading?.destroy().catch(() => {}); }
  }

  el("spotter-show-page").addEventListener("click", () => { if (edit) void showPage(edit); });
  el("spotter-close").addEventListener("click", () => { closeEditor(); message.textContent = ""; });
  el("spotter-back").addEventListener("click", () => { closePractice(); message.textContent = ""; });
  el("spotter-set-selection").addEventListener("click", () => {
    if (!edit?.cropper) return;
    const [left, top, width, height] = coordinates.map(input => input.valueAsNumber / 100);
    const rect = normalizedRectangle({ x: left, y: top, width, height }, 1, 1);
    if (!rect || coordinates.some(input => !input.value || !input.checkValidity())) { message.textContent = "Enter valid selection percentages."; return; }
    edit.cropper.crop().setData({ x: rect[0] * edit.image.width, y: rect[1] * edit.image.height,
      width: rect[2] * edit.image.width, height: rect[3] * edit.image.height });
  });

  for (const [control, crop] of [["spotter-crop", true], ["spotter-mask", false]]) {
    el(control).addEventListener("click", () => {
      if (!edit?.cropper) return;
      const rect = normalizedRectangle(edit.cropper.getData(), edit.image.width, edit.image.height);
      if (!rect) { message.textContent = "Draw a selection on the page first."; return; }
      if (crop) { edit.crop = rect; edit.masks = edit.masks.filter(mask => overlaps(mask, rect)); }
      else if (edit.crop && !overlaps(rect, edit.crop)) { message.textContent = "The mask must overlap the crop."; return; }
      else if (edit.masks.length < 12) edit.masks.push(rect);
      else { message.textContent = "This spotter already has 12 masks."; return; }
      message.textContent = "";
      preview(edit);
    });
  }
  el("spotter-undo-mask").addEventListener("click", () => { if (edit) { edit.masks.pop(); preview(edit); } });
  el("spotter-clear-crop").addEventListener("click", () => { if (edit) { edit.crop = null; preview(edit); } });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const current = edit;
    if (!current || current.saving || (!current.crop && !current.masks.length)) return;
    if (Number(pageInput.value) !== current.page) { message.textContent = "Show the selected PDF page before saving."; return; }
    current.saving = true;
    el("spotter-save").disabled = true;
    try {
      const { id, subject, version, crop, masks, page } = current;
      await call("visual-spotters", { action: "save", id, subject, fileId: current.file.id, version, page, crop, masks,
        prompt: el("spotter-prompt").value, answer: el("spotter-answer").value, topic: el("spotter-topic").value });
      if (edit === current) { closeEditor(); message.textContent = "Visual spotter saved."; await reload(); }
    } catch (error) { if (edit === current) message.textContent = error.message; }
    finally { current.saving = false; el("spotter-save").disabled = Boolean(edit && !edit.crop && !edit.masks.length); }
  });

  el("spotter-reveal").addEventListener("click", async () => {
    const review = practice;
    if (!review?.image) return;
    el("spotter-reveal").disabled = true;
    try {
      const { answer } = await call("visual-spotters", { action: "reveal", id: review.card.id });
      if (practice !== review) return;
      drawSpotter(el("spotter-practice-image"), review.image, review.card, true);
      el("spotter-revealed-answer").textContent = answer;
      for (const id of ["spotter-source", "spotter-revealed-answer", "spotter-ratings"]) el(id).hidden = false;
      el("spotter-reveal").hidden = true;
      for (const button of el("spotter-ratings").querySelectorAll("button")) button.disabled = false;
    } catch (error) { if (practice === review) message.textContent = error.message; }
    finally { el("spotter-reveal").disabled = false; }
  });

  el("spotter-ratings").addEventListener("click", async event => {
    const button = event.target.closest("button");
    const review = practice;
    if (!review || !button || review.saving || el("spotter-revealed-answer").hidden) return;
    review.saving = true;
    review.rating ??= button.value;
    const buttons = [...el("spotter-ratings").querySelectorAll("button")];
    for (const control of buttons) control.disabled = true;
    try {
      await call("visual-spotters", { action: "review", id: review.card.id, submission: review.submission, outcome: review.rating });
      if (practice !== review) return;
      el("spotter-ratings").hidden = true;
      message.textContent = "Spotter review saved.";
      await reload();
      if (review.card.topic) updateRevision();
    } catch (error) {
      if (practice === review) {
        message.textContent = error.message;
        for (const control of buttons) control.disabled = control.value !== review.rating;
      }
    } finally { review.saving = false; }
  });

  panel.addEventListener("toggle", () => {
    if (panel.open) void reload();
    else { closeEditor(); closePractice(); message.textContent = ""; }
  });
  classSelect.addEventListener("study-class-changed", () => {
    request++;
    closeEditor();
    closePractice();
    el("spotter-list").replaceChildren();
    message.textContent = "";
    if (panel.open) void reload();
  });
  panel.hidden = false;
  return { openEditor };
}
