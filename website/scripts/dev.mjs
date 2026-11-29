import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import worker from "../src/worker.mjs";

const port = Number(process.env.STUDY_TUTOR_PORT ?? 8787);
const origin = "http://127.0.0.1:" + port;
const localApp = process.argv.includes("--chatgpt") ? await (await import("./local-study.mjs")).createLocalStudy(origin) : null;
const files = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/study-icon.png": ["study-icon.png", "image/png"],
  "/study-icon.svg": ["study-icon.svg", "image/svg+xml"],
  "/study-logo.svg": ["study-logo.svg", "image/svg+xml"],
  "/apple-touch-icon.png": ["apple-touch-icon.png", "image/png"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"],
  "/study-home-192.png": ["study-home-192.png", "image/png"],
  "/study-home-512.png": ["study-home-512.png", "image/png"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/past-exams.js": ["past-exams.js", "text/javascript; charset=utf-8"],
  "/study-tools.js": ["study-tools.js", "text/javascript; charset=utf-8"],
  "/class-search.js": ["class-search.js", "text/javascript; charset=utf-8"],
  "/guided-revision.js": ["guided-revision.js", "text/javascript; charset=utf-8"],
  "/visual-spotters.js": ["visual-spotters.js", "text/javascript; charset=utf-8"],
  "/docx-reader.js": ["docx-reader.js", "text/javascript; charset=utf-8"],
  "/ocr-reader.js": ["ocr-reader.js", "text/javascript; charset=utf-8"],
  "/auth/passkey.js": ["auth/passkey.js", "text/javascript; charset=utf-8"],
  "/auth/appearance.js": ["auth/appearance.js", "text/javascript; charset=utf-8"],
  "/auth/Bungee-Regular.ttf": ["auth/Bungee-Regular.ttf", "font/ttf"],
};
const env = {
  APP_ORIGIN: origin,
  DEMO_MODE: "local",
  DEMO_STATE: {},
  ASSETS: { async fetch(request) {
    const path = new URL(request.url).pathname;
    const assetType = { mjs: "text/javascript", js: "text/javascript", css: "text/css", wasm: "application/wasm" };
    const ocr = /^\/ocr\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.[a-zA-Z0-9]+$/.test(path);
    const file = files[path] ?? (ocr ? [path.slice(1), assetType[path.split(".").at(-1)] ?? "application/octet-stream"] : null);
    if (!file) return new Response(null, { status: 404 });
    const content = request.method === "HEAD" ? null : await readFile(new URL("../public/" + file[0], import.meta.url));
    return new Response(content, { headers: { "content-type": file[1] } });
  } },
};

createServer(async (incoming, outgoing) => {
  if (incoming.headers.host !== "127.0.0.1:" + port) {
    outgoing.writeHead(403).end();
    return;
  }
  try {
    const options = { method: incoming.method, headers: incoming.headers };
    if (!["GET", "HEAD"].includes(incoming.method)) {
      options.body = Readable.toWeb(incoming);
      options.duplex = "half";
    }
    const request = new Request(origin + incoming.url, options);
    const response = (localApp && await localApp(request)) ?? await worker.fetch(request, env);
    const responseHeaders = Object.fromEntries(response.headers);
    if (response.headers.has("set-cookie")) responseHeaders["set-cookie"] = response.headers.getSetCookie();
    outgoing.writeHead(response.status, responseHeaders);
    if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
    else outgoing.end();
  } catch {
    if (!outgoing.headersSent) outgoing.writeHead(500);
    outgoing.end();
  }
}).listen(port, "127.0.0.1", () => process.stdout.write((localApp ? "Local ChatGPT Study Tutor: " : "") + origin + "\n"));
