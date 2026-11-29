const cacheKey = "study-tutor-ocr";
const root = new URL("/ocr/", location.origin).href;
let tesseractReady;

export function savedScan(reference) {
  try {
    const entry = JSON.parse(sessionStorage.getItem(cacheKey));
    if (entry?.subject === reference.subject && entry?.fileId === reference.fileId && Array.isArray(entry.pages)) return entry;
  } catch { /* Storage may be disabled. */ }
  return null;
}

function rememberScan(entry) {
  try { sessionStorage.setItem(cacheKey, JSON.stringify(entry)); } catch { /* Keep running without a checkpoint. */ }
}

function loadTesseract() {
  tesseractReady ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = root + "tesseract.min.js";
    script.onload = () => resolve(globalThis.Tesseract);
    script.onerror = () => reject(new Error("Could not load the browser OCR engine. Refresh and try again."));
    document.head.append(script);
  }).catch(error => { tesseractReady = undefined; throw error; });
  return tesseractReady;
}

const words = text => text.match(/\p{L}[\p{L}\p{M}]{1,}/gu) ?? [];

function nativeText(items, viewport) {
  const lines = items.filter(item => typeof item.str === "string");
  const text = lines.map(item => item.str + (item.hasEOL ? "\n" : " ")).join("").trim();
  const body = lines.filter(item => {
    const [, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    return y > viewport.height * 0.08 && y < viewport.height * 0.91;
  }).map(item => item.str).join(" ");
  const tokens = words(body);
  return { text, enough: tokens.length >= 12 && new Set(tokens.map(word => word.toLowerCase())).size >= 7 };
}

export async function openSavedPdf(response) {
  const version = response.headers.get("x-study-tutor-pdf-version");
  if (!response.ok || !version || !response.headers.get("content-type")?.startsWith("application/pdf")) {
    throw new Error("Could not read this saved PDF. Refresh the library and try again.");
  }
  const pdfjs = await import(root + "pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = root + "pdf.worker.mjs";
  const loading = pdfjs.getDocument({ data: await response.arrayBuffer(), isEvalSupported: false,
    cMapUrl: root + "cmaps/", cMapPacked: true, wasmUrl: root + "wasm/", standardFontDataUrl: root + "standard_fonts/" });
  return { version, loading };
}

export async function scanPdf(reference, { language, retryPage, rotation = 0, signal, onProgress, fetchPdf, cache = true, recognize = true }) {
  const { version, loading } = await openSavedPdf(await fetchPdf());
  let worker;
  let rendering;
  const cancel = () => rendering?.cancel();
  signal.addEventListener("abort", cancel);
  try {
    signal.throwIfAborted();
    const pdf = await loading.promise;
    const cached = cache ? savedScan(reference) : null;
    const entry = cached?.version === version && cached.language === language && cached.count === pdf.numPages ? cached :
      { ...reference, version, language, count: pdf.numPages, pages: [] };
    const sequence = retryPage && entry === cached ? [retryPage] : Array.from({ length: entry.count }, (_, index) => index + 1);
    for (const number of sequence) {
      signal.throwIfAborted();
      if (!retryPage && entry.pages[number - 1]) continue;
      onProgress(`Reading page ${number} of ${entry.count}…`);
      const page = await pdf.getPage(number);
      let canvas;
      try {
        const base = page.getViewport({ scale: 1 });
        const native = nativeText((await page.getTextContent()).items, base);
        if (native.enough && !retryPage) {
          entry.pages[number - 1] = { text: native.text.slice(0, 8000), uncertain: false };
        } else if (!recognize) {
          entry.pages[number - 1] = { text: "", uncertain: true };
        } else {
          const lib = await loadTesseract();
          worker ??= await lib.createWorker(language, 1, { workerPath: root + "worker.min.js", corePath: root + "core/",
            langPath: root + "lang/", workerBlobURL: false });
          signal.throwIfAborted();
          const scale = Math.min(2.7, Math.sqrt(2_500_000 / (base.width * base.height)));
          const adjustment = number === retryPage && entry === cached ? rotation : 0;
          const viewport = page.getViewport({ scale, rotation: (page.rotate + adjustment) % 360 });
          canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const canvasContext = canvas.getContext("2d");
          rendering = page.render({ canvas, canvasContext, viewport, background: "white" });
          await rendering.promise;
          rendering = null;
          signal.throwIfAborted();
          const { data } = await worker.recognize(canvas);
          signal.throwIfAborted();
          const recovered = data.text.trim();
          const useOcr = words(recovered).length > words(native.text).length;
          entry.pages[number - 1] = { text: (useOcr ? recovered : native.text).slice(0, 8000),
            uncertain: !useOcr || data.confidence < 70 || words(recovered).length < 6 };
        }
        if (cache) rememberScan(entry);
      } finally {
        if (canvas) canvas.width = canvas.height = 0;
        page.cleanup();
      }
    }
    return entry;
  } finally {
    signal.removeEventListener("abort", cancel);
    await Promise.allSettled([worker?.terminate(), loading.destroy()]);
  }
}
