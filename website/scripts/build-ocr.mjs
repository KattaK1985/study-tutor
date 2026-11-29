import { cp, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const assets = join(root, "public", "ocr");
async function copy(source, target) {
  const output = join(assets, target);
  await mkdir(dirname(output), { recursive: true });
  await cp(join(root, "node_modules", source), output, { recursive: true });
}

await Promise.all([
  copy("pdfjs-dist/build/pdf.min.mjs", "pdf.mjs"),
  copy("pdfjs-dist/build/pdf.worker.min.mjs", "pdf.worker.mjs"),
  ...["cmaps", "standard_fonts", "wasm"].map(dir => copy(`pdfjs-dist/${dir}`, dir)),
  copy("pdfjs-dist/LICENSE", "PDF-JS-LICENSE"),
  copy("fflate/esm/browser.js", "fflate.mjs"),
  copy("fflate/LICENSE", "FFLATE-LICENSE"),
  copy("minisearch/dist/es/index.js", "minisearch.mjs"),
  copy("minisearch/LICENSE.txt", "MINISEARCH-LICENSE"),
  copy("ts-fsrs/dist/index.mjs", "fsrs.mjs"),
  copy("ts-fsrs/LICENSE", "FSRS-LICENSE"),
  copy("cropperjs/dist/cropper.esm.js", "cropper.mjs"),
  copy("cropperjs/dist/cropper.min.css", "cropper.css"),
  copy("cropperjs/LICENSE", "CROPPER-LICENSE"),
  copy("tesseract.js/dist/tesseract.min.js", "tesseract.min.js"),
  copy("tesseract.js/dist/worker.min.js", "worker.min.js"),
  copy("tesseract.js/LICENSE.md", "TESSERACT-JS-LICENSE"),
  copy("tesseract.js-core/LICENSE", "TESSERACT-CORE-LICENSE"),
  ...["lstm", "simd-lstm", "relaxedsimd-lstm"].map(variant =>
    copy(`tesseract.js-core/tesseract-core-${variant}.wasm.js`, `core/tesseract-core-${variant}.wasm.js`)),
  ...["spa", "cat", "eng"].map(language =>
    copy(`@tesseract.js-data/${language}/4.0.0_best_int/${language}.traineddata.gz`, `lang/${language}.traineddata.gz`)),
]);
