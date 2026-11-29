import { unzipSync } from "/ocr/fflate.mjs";

const partName = "word/document.xml";
const wordNamespaces = ["http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main"];

async function wordDocument(response) {
  const version = response.headers.get("x-study-tutor-docx-version");
  if (!response.ok || !version) throw new Error("Could not open the selected Word file. Refresh the lecture and try again.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > 100_000_000) throw new Error("This Word file exceeds the 100 MB limit.");
  let xml;
  try {
    const parts = unzipSync(bytes, { filter: part => part.name === partName && part.originalSize <= 8 * 1024 * 1024 });
    if (!parts[partName]) throw new Error("Missing Word document body");
    xml = new DOMParser().parseFromString(new TextDecoder().decode(parts[partName]), "application/xml");
  } catch {
    throw new Error("Could not read this DOCX. Try saving it again from Word or exporting a searchable PDF.");
  }
  const namespace = xml.documentElement.namespaceURI;
  const body = wordNamespaces.includes(namespace) && xml.getElementsByTagNameNS(namespace, "body")[0];
  if (!body || xml.querySelector("parsererror")) throw new Error("This DOCX has an unreadable Word document body.");
  return { version, namespace, body };
}

export async function readDocxParagraphs(response) {
  const { version, namespace, body } = await wordDocument(response);
  const paragraphs = [];
  let total = 0;
  let truncated = false;
  for (const paragraph of body.getElementsByTagNameNS(namespace, "p")) {
    const text = Array.from(paragraph.getElementsByTagNameNS(namespace, "t"), run => run.textContent).join("").trim();
    if (!text) continue;
    if (total + text.length > 500_000) { truncated = true; break; }
    paragraphs.push(text);
    total += text.length;
  }
  return { version, paragraphs, truncated };
}

export async function readDocx(response) {
  const { version, namespace, body } = await wordDocument(response);
  const lines = [];
  let length = 0;
  for (const paragraph of body.getElementsByTagNameNS(namespace, "p")) {
    const line = Array.from(paragraph.getElementsByTagNameNS(namespace, "t"), run => run.textContent).join("").trim();
    if (!line) continue;
    lines.push(line);
    length += line.length + 1;
    if (length >= 40000) break;
  }
  const text = lines.join("\n").slice(0, 40000).toWellFormed();
  if ((text.match(/\p{L}[\p{L}\p{M}]+/gu) ?? []).length < 3) {
    throw new Error("This Word file has no readable text for Viva. If its pages are images, export it to PDF and use Scanned PDF text.");
  }
  return { text, version };
}
