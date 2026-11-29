function csvRows(text) {
  text = text.replace(/^\uFEFF/, "");
  const firstLine = text.split(/\r?\n/, 1)[0];
  const delimiter = !firstLine.includes(",") && firstLine.includes(";") ? ";" : ",";
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && (quoted || !value)) {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (char === delimiter || char === "\n")) {
      row.push(value.replace(/\r$/, ""));
      value = "";
      if (char === "\n") { rows.push(row); row = []; }
    } else value += char;
  }
  if (quoted) throw new Error("This CSV contains an unclosed quoted cell.");
  rows.push([...row, value.replace(/\r$/, "")]);
  return rows;
}

function normalized(text) {
  return String(text ?? "").normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
}

function fromRows(rows) {
  const headers = rows.shift()?.map(normalized) ?? [];
  const question = headers.findIndex(value => /^(question|stem|pregunta|enunciado)$/.test(value));
  if (question < 0) throw new Error("Add a Question column to the spreadsheet.");
  const answer = headers.findIndex(value => /^(answer|correct answer|respuesta|solucion|clave)$/.test(value));
  const choices = headers.findIndex(value => /^(choices|options|opciones)$/.test(value));
  const optionColumns = headers.flatMap((value, index) => /^(?:(?:option|choice|opcion|respuesta)[ _-]*)?[a-h]$/.test(value) ? [index] : []);
  return rows.filter(row => row[question]?.trim()).map(row => ({
    question: row[question].trim(),
    options: (optionColumns.length ? optionColumns.map(index => row[index]) : (row[choices] ?? "").split(/\n|\|/))
      .map(value => value?.trim()).filter(Boolean),
    answer: row[answer]?.trim() ?? "",
  }));
}

async function workbookRows(file) {
  const { unzipSync } = await import("/ocr/fflate.mjs");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const entries = unzipSync(bytes, { filter: part => /^xl\/(?:sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels)$/.test(part.name)
    && part.originalSize <= 8 * 1024 * 1024 });
  const decoder = new TextDecoder();
  function xml(path) {
    if (!entries[path]) return null;
    const parsed = new DOMParser().parseFromString(decoder.decode(entries[path]), "application/xml");
    if (parsed.querySelector("parsererror")) throw new Error("This Excel workbook is unreadable.");
    return parsed;
  }
  const shared = [...(xml("xl/sharedStrings.xml")?.getElementsByTagNameNS("*", "si") ?? [])].map(item => item.textContent);
  const sheet = xml("xl/workbook.xml")?.getElementsByTagNameNS("*", "sheet")[0];
  const sheetId = sheet?.getAttribute("r:id");
  const relation = [...(xml("xl/_rels/workbook.xml.rels")?.getElementsByTagNameNS("*", "Relationship") ?? [])].find(row => row.getAttribute("Id") === sheetId);
  const target = relation?.getAttribute("Target") ?? "worksheets/sheet1.xml";
  const path = target.startsWith("/") ? target.slice(1) : "xl/" + target;
  if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(path)) throw new Error("This Excel workbook has an unsupported worksheet path.");
  Object.assign(entries, unzipSync(bytes, { filter: part => part.name === path && part.originalSize <= 8 * 1024 * 1024 }));
  const workbook = xml(path);
  if (!workbook) throw new Error("This Excel workbook has no readable first worksheet.");
  return [...workbook.getElementsByTagNameNS("*", "row")].map(item => {
    const row = [];
    for (const cell of item.getElementsByTagNameNS("*", "c")) {
      const reference = cell.getAttribute("r")?.match(/^[A-Z]{1,3}/)?.[0];
      if (!reference) continue;
      const index = [...reference].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0) - 1;
      const value = cell.getElementsByTagNameNS("*", "v")[0]?.textContent ?? "";
      const type = cell.getAttribute("t");
      row[index] = type === "s" ? shared[Number(value)] ?? "" :
        type === "inlineStr" ? cell.getElementsByTagNameNS("*", "is")[0]?.textContent ?? "" : value;
    }
    return row;
  });
}

export function parsePastExamText(text) {
  const lines = text.replace(/\r\n?/g, "\n").trim().split("\n");
  const numbered = lines.filter(line => /^\s*(?:\d{1,3}[.)]|(?:Question|Pregunta)\s+\d+[:.)])\s+/i.test(line)).length;
  const blocks = [];
  if (!numbered) return text.trim() ? [{ question: text.trim(), options: [], answer: "" }] : [];
  let current = [];
  for (const line of lines) {
    const start = line.match(/^\s*(?:\d{1,3}[.)]|(?:Question|Pregunta)\s+\d+[:.)])\s+(.+)$/i);
    if (start) {
      if (current.length) blocks.push(current);
      current = [start[1]];
    } else if (current.length) current.push(line.trimEnd());
  }
  if (current.length) blocks.push(current);
  return blocks.map(([head, ...tail]) => {
    const question = [head];
    const options = [];
    let answer = "";
    for (const line of tail) {
      const key = line.match(/^\s*(?:answer|respuesta|clave|soluci[oó]n)\s*:\s*(.*)$/i);
      const option = line.match(/^\s*[A-Ha-h][.)]\s+(.*)$/);
      if (key) answer = key[1];
      else if (option) options.push(option[1]);
      else if (!options.length) question.push(line);
      else if (line.trim()) options[options.length - 1] += "\n" + line;
    }
    return { question: question.join("\n").trim(), options, answer };
  });
}

export async function readPastExam(file, paste, { report, language }) {
  if (!file) return parsePastExamText(paste);
  if (!file.size || file.size > 100_000_000) throw new Error("Choose a non-empty exam file up to 100 MB.");
  const ext = file.name.split(".").at(-1).toLowerCase();
  if (ext === "csv") return fromRows(csvRows(await file.text()));
  if (ext === "xlsx") return fromRows(await workbookRows(file));
  if (ext === "docx") {
    const { readDocx } = await import("/docx-reader.js");
    const { text } = await readDocx(new Response(file, { headers: { "x-study-tutor-docx-version": "1" } }));
    return parsePastExamText(text);
  }
  if (ext === "pdf") {
    const { scanPdf } = await import("/ocr-reader.js");
    const entry = await scanPdf({}, { language, signal: new AbortController().signal, onProgress: report, cache: false,
      fetchPdf: async () => new Response(file, { headers: { "content-type": "application/pdf", "x-study-tutor-pdf-version": "1" } }) });
    return parsePastExamText(entry.pages.map(page => page.text).join("\n"));
  }
  if (ext === "txt") return parsePastExamText(await file.text());
  throw new Error("Choose CSV, XLSX, PDF, DOCX, or text.");
}
