import { AppError } from "./oauth.mjs";
import { PDFDocument } from "pdf-lib";

const graph = "https://graph.microsoft.com/v1.0/me/onenote";
const drive = "https://www.googleapis.com/drive/v3";
const upload = "https://www.googleapis.com/upload/drive/v3";
const folderType = "application/vnd.google-apps.folder";
const maxPdf = 5 * 1024 * 1024;
const maxPrintout = 15 * 1024 * 1024;
const maxAttachment = 100_000_000;
const driveUploadChunk = 8 * 1024 * 1024;
const maxPrintoutPages = 50;
const attachmentTypes = new Map([
  ["pdf", "application/pdf"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["ppt", "application/vnd.ms-powerpoint"], ["doc", "application/msword"], ["xls", "application/vnd.ms-excel"],
  ["png", "image/png"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["txt", "text/plain"],
]);
const wordFormats = new Map([["application/msword", "doc"], [attachmentTypes.get("docx"), "docx"]]);
const importedPage = `CASE WHEN imports.source LIKE 'attachment:%'
  THEN substr(imports.source, 12 + instr(substr(imports.source, 12), ':'))
  ELSE substr(imports.source, instr(imports.source, ':') + 1) END`;

async function providerFetch(url, token, options = {}) {
  const headers = new Headers(options.headers);
  headers.set("authorization", "Bearer " + token);
  return fetch(url, { ...options, headers, redirect: "manual" });
}

async function checked(response) {
  if (response.status === 401) throw new AppError(401, "Your provider connection expired. Connect again.");
  if (response.status === 403) throw new AppError(403, "The provider denied access to this item.");
  if (response.status === 429) throw new AppError(429, "The provider is limiting requests. Wait a moment and run the sync again.");
  if (!response.ok) throw new AppError(502, "The provider could not complete the request.");
  return response;
}

const get = async (url, token) => (await checked(await providerFetch(url, token))).json();
const id = (value) => {
  if (typeof value !== "string" || value.length > 500 || !/^[A-Za-z0-9._!~-]+$/.test(value)) throw new AppError(400, "Invalid source reference.");
  return encodeURIComponent(value);
};

export async function browseMicrosoft(token, kind, parent, cursor = null) {
  const path = {
    notebooks: () => "/notebooks",
    sections: () => "/notebooks/" + id(parent) + "/sections",
    groups: () => "/notebooks/" + id(parent) + "/sectionGroups",
    "group-sections": () => "/sectionGroups/" + id(parent) + "/sections",
    "group-groups": () => "/sectionGroups/" + id(parent) + "/sectionGroups",
    pages: () => "/sections/" + id(parent) + "/pages",
  }[kind];
  if (!path) throw new AppError(404, "Unknown OneNote level.");
  const endpoint = graph + path();
  const query = kind === "pages" ? "?$select=id,title,lastModifiedDateTime&$orderby=lastModifiedDateTime%20desc" : "?$select=id,displayName";
  // A continuation is just the query string from Graph's next-link. The host and collection are fixed above.
  if (cursor !== null && (cursor.length > 4096 || !cursor.startsWith("?") || cursor.includes("#"))) {
    throw new AppError(400, "Invalid OneNote continuation.");
  }
  const list = await get(endpoint + (cursor ?? query), token);
  const next = list["@odata.nextLink"] ? new URL(list["@odata.nextLink"], endpoint).search : null;
  return { items: list.value.map(item => ({ id: item.id, title: item.displayName ?? item.title })), next };
}

export async function readMicrosoftPage(token, pageId, metadata) {
  const base = graph + "/pages/" + id(pageId);
  const page = metadata ?? await get(base + "?$expand=parentSection,parentNotebook", token);
  const document = await checked(await providerFetch(base + "/content", token));
  const attachments = [];
  const images = [];
  let unsupportedAttachments = 0;
  const chunks = [];
  let chars = 0;
  const parser = new HTMLRewriter()
    .on("object[data]", { element(element) {
      const declaredPdf = element.getAttribute("type")?.split(";")[0].trim().toLowerCase() === "application/pdf";
      const name = element.getAttribute("data-attachment") || (declaredPdf ? "Lecture.pdf" : "");
      const extension = name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
      const mimeType = attachmentTypes.get(extension);
      const resource = resourceId(element.getAttribute("data"));
      if (resource && mimeType) attachments.push({ id: resource, name, mimeType });
      else if (name) unsupportedAttachments += 1;
    } })
    .on("img", { element(element) {
      const resource = resourceId(element.getAttribute("data-fullres-src")) || resourceId(element.getAttribute("src"));
      if (resource) images.push(resource);
    } })
    .on("script, style, template", { element(element) { element.remove(); } })
    .on("div, p, h1, h2, h3, h4, h5, h6, li, td, th", { element(element) {
      element.onEndTag(() => { if (chars < 80000) { chunks.push("\n"); chars += 1; } });
    } })
    .on("br", { element() { if (chars < 80000) { chunks.push("\n"); chars += 1; } } })
    .on("body", { text(chunk) {
      if (chars < 80000) {
        chunks.push(chunk.text);
        chars += chunk.text.length;
      }
    } });
  await parser.transform(document).text();
  const text = chunks.join("").replace(/\u00a0|&nbsp;|&#160;|&#xA0;/gi, " ").trim().slice(0, 80000);
  let link = page.links?.oneNoteWebUrl?.href;
  if (typeof link !== "string" || !link.startsWith("https://")) link = null;
  return { title: page.title, link, section: page.parentSection, notebook: page.parentNotebook, text, attachments, images, unsupportedAttachments };
}

function resourceId(value) {
  if (!value) return null;
  try {
    const source = new URL(value, "https://graph.microsoft.com");
    if (source.origin !== "https://graph.microsoft.com" || source.username || source.password) return null;
    const match = source.pathname.match(/^\/v1\.0\/(?:me|users\/[^/]+|users\((?:'|%27)[^/'%]+(?:'|%27)\))\/onenote\/resources\/([^/]+)\/(?:content|\$value)$/);
    if (!match) return null;
    const resource = decodeURIComponent(match[1]);
    id(resource);
    return resource;
  } catch { return null; }
}

async function resourceBytes(token, resource, limit = maxPdf) {
  const response = await checked(await providerFetch(graph + "/resources/" + id(resource) + "/content", token));
  return boundedBytes(response, limit);
}

async function boundedBytes(response, limit = maxPdf) {
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new AppError(413, "The selected file is too large to process here.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new AppError(502, "The selected file had no readable content.");
  const pieces = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new AppError(413, "The selected file exceeds the " + limit / (1024 * 1024) + " MB limit.");
    }
    pieces.push(value);
  }
  return new Blob(pieces);
}

async function* attachmentChunks(reader) {
  let buffer = new Uint8Array(driveUploadChunk);
  let position = 0;
  let total = 0;
  let complete = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        complete = true;
        yield { bytes: buffer.subarray(0, position), last: true };
        return;
      }
      total += value.length;
      if (total > maxAttachment) throw new AppError(413, "The attachment exceeds the 100 MB import limit.");
      let offset = 0;
      while (offset < value.length) {
        if (position === buffer.length) {
          yield { bytes: buffer, last: false };
          buffer = new Uint8Array(driveUploadChunk);
          position = 0;
        }
        const count = Math.min(buffer.length - position, value.length - offset);
        buffer.set(value.subarray(offset, offset + count), position);
        position += count;
        offset += count;
      }
    }
  } finally {
    if (!complete) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function openOriginalAttachment(token, attachment) {
  const response = await checked(await providerFetch(graph + "/resources/" + id(attachment.id) + "/content", token));
  const length = Number(response.headers.get("content-length"));
  if (length > maxAttachment) {
    await response.body?.cancel();
    throw new AppError(413, "The attachment exceeds the 100 MB import limit.");
  }
  if (!response.body) throw new AppError(422, "OneNote returned an empty attachment.");
  const chunks = attachmentChunks(response.body.getReader());
  const { value: first } = await chunks.next();
  if (!first.bytes.length || (attachment.mimeType === "application/pdf" &&
      new TextDecoder().decode(first.bytes.subarray(0, 5)) !== "%PDF-")) {
    await chunks.return();
    throw new AppError(422, "OneNote returned an empty or unreadable attachment.");
  }
  if (first.last && first.bytes.length <= 5 * 1024 * 1024) {
    await chunks.return();
    return new Blob([first.bytes]);
  }
  const encoding = response.headers.get("content-encoding");
  return { first, chunks, length: (!encoding || encoding === "identity") && Number.isSafeInteger(length) && length > 0 ? length : null };
}

async function uploadOriginalAttachment(url, token, method, details, mimeType, content) {
  const headers = { "content-type": "application/json", "x-upload-content-type": mimeType };
  if (content.length) headers["x-upload-content-length"] = String(content.length);
  const start = await providerFetch(url, token, { method, headers, body: JSON.stringify(details) });
  if (start.status === 409) return start;
  await checked(start);
  const target = new URL(start.headers.get("location") || "/", upload);
  if (target.origin !== new URL(upload).origin || target.username || target.password ||
      !target.pathname.startsWith("/upload/drive/v3/files") || !target.searchParams.get("upload_id")) {
    throw new AppError(502, "Google Drive did not return a valid upload session.");
  }
  let current = content.first;
  let offset = 0;
  for (;;) {
    const end = offset + current.bytes.length;
    if (content.length && (end > content.length || (current.last && end !== content.length))) {
      throw new AppError(502, "OneNote returned an incomplete attachment. Run the sync again.");
    }
    const response = await providerFetch(target, token, { method: "PUT", headers: {
      "content-type": mimeType, "content-range": `bytes ${offset}-${end - 1}/${current.last ? end : content.length ?? "*"}`,
    }, body: current.bytes });
    if (current.last) return response;
    if (response.status !== 308 || response.headers.get("range") !== `bytes=0-${end - 1}`) {
      await response.body?.cancel();
      throw new AppError(502, "Google Drive interrupted the attachment upload. Run the sync again.");
    }
    await response.body?.cancel();
    offset = end;
    ({ value: current } = await content.chunks.next());
  }
}

async function printoutPdf(microsoft, images) {
  if (images.length > maxPrintoutPages) throw new AppError(413, "This OneNote printout has more than 50 images. Import a shorter section or attach the original PDF.");
  const document = await PDFDocument.create();
  let byteCount = 0;
  for (const resource of images) {
    const content = await resourceBytes(microsoft, resource);
    byteCount += content.size;
    if (byteCount > maxPrintout) throw new AppError(413, "The OneNote printout exceeds the 15 MB import limit.");
    const data = new Uint8Array(await content.arrayBuffer());
    const jpeg = data[0] === 0xff && data[1] === 0xd8;
    const png = data.length >= 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => data[index] === value);
    if (!jpeg && !png) throw new AppError(422, "The page contains an image format Study Tutor cannot convert. Attach the original PDF or use JPEG or PNG images.");
    if (png) {
      const header = new DataView(data.buffer);
      if (header.getUint32(16) * header.getUint32(20) > 8000000) {
        throw new AppError(413, "A OneNote image is too large to convert. Attach the original PDF or reduce the image size.");
      }
    }
    let image;
    try {
      image = jpeg ? await document.embedJpg(data) : await document.embedPng(data);
      await image.embed();
    }
    catch { throw new AppError(422, "An image in the OneNote printout could not be read. Try attaching the original PDF."); }
    const { width, height } = image.scale(Math.min(1, 1080 / Math.max(image.width, image.height)));
    const page = document.addPage([width, height]);
    page.drawImage(image, { x: 0, y: 0, width, height });
  }
  const pdf = await document.save();
  if (pdf.byteLength > maxPrintout) throw new AppError(413, "The converted printout exceeds the 15 MB import limit.");
  return new Blob([pdf]);
}

export async function saveDriveFile(env, owner, token, source, metadata, content) {
  const lookup = () => env.DB.prepare("SELECT drive_id FROM imports WHERE owner=? AND source=?").bind(owner, source).first();
  let existing = await lookup();
  let reserved = false;
  if (!existing) {
    const { ids } = await get(drive + "/files/generateIds?count=1&space=drive", token);
    const result = await env.DB.prepare("INSERT INTO imports VALUES (?, ?, ?) ON CONFLICT(owner,source) DO NOTHING").bind(owner, source, ids[0]).run();
    reserved = result.meta.changes === 1;
    existing = reserved ? { drive_id: ids[0] } : await lookup();
  }
  const fileId = id(existing.drive_id);
  const filePath = "/files/" + fileId;
  const fields = "?fields=id,webViewLink,mimeType,name,parents,trashed";
  const prior = reserved ? null : await providerFetch(drive + filePath + fields, token);
  if (prior && !prior.ok && prior.status !== 404) await checked(prior);
  let current = prior?.ok ? await prior.json() : null;
  const createMetadata = { ...metadata, id: fileId };
  if (!content) {
    if (current) {
      if (!current.trashed && (!source.startsWith("section:") || current.name === metadata.name)) return current;
      const response = await providerFetch(drive + filePath + fields, token, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...(source.startsWith("section:") ? { name: metadata.name } : {}), trashed: false }),
      });
      return (await checked(response)).json();
    }
    const response = await providerFetch(drive + "/files" + fields, token, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(createMetadata) });
    if (response.status === 409) return get(drive + filePath + fields, token);
    return (await checked(response)).json();
  }
  async function write(create) {
    const boundary = crypto.randomUUID();
    const details = create ? createMetadata : {
      name: metadata.name, description: metadata.description, appProperties: metadata.appProperties, trashed: false,
    };
    const params = new URLSearchParams({ uploadType: content.chunks ? "resumable" : "multipart", fields: "id,webViewLink,mimeType" });
    const parent = metadata.parents?.[0];
    if (!create && parent && !current?.parents?.includes(parent)) {
      params.set("addParents", parent);
      if (current?.parents?.length) params.set("removeParents", current.parents.join(","));
    }
    const url = upload + (create ? "/files" : filePath) + "?" + params;
    if (content.chunks) return uploadOriginalAttachment(url, token, create ? "POST" : "PATCH", details, metadata.mimeType, content);
    const blob = new Blob([
      "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + JSON.stringify(details),
      "\r\n--" + boundary + "\r\nContent-Type: " + metadata.mimeType + "\r\n\r\n",
      content, "\r\n--" + boundary + "--\r\n",
    ]);
    return providerFetch(url, token, {
      method: create ? "POST" : "PATCH", headers: { "content-type": "multipart/related; boundary=" + boundary }, body: blob,
    });
  }
  let response = await write(!current);
  if (response.status === 409 && !current) {
    current = await get(drive + filePath + fields, token);
    response = await write(false);
  }
  return (await checked(response)).json();
}

export async function importPage(env, owner, microsoft, google, pageId, { sync = false, sectionId, groupPath } = {}) {
  const lease = crypto.randomUUID();
  const snapshot = await env.DB.prepare(`INSERT INTO lecture_sources (owner,page_id,lease,lease_until)
    VALUES (?,?,?,unixepoch()+600) ON CONFLICT(owner,page_id) DO UPDATE SET lease=excluded.lease, lease_until=excluded.lease_until
    WHERE lecture_sources.lease_until <= unixepoch() RETURNING revision, subject_id, active_files`)
    .bind(owner, pageId, lease).first();
  if (!snapshot) throw new AppError(409, "This lecture is already syncing. Try it again after the current import.");
  try {
    const metadata = await get(graph + "/pages/" + id(pageId) + "?$expand=parentSection,parentNotebook", microsoft);
    // A page can move after the class was listed. Its current section from Graph takes precedence.
    const path = sectionId === metadata.parentSection?.id && typeof groupPath === "string" ? groupPath.slice(0, 250) : "";
    const revision = JSON.stringify([metadata.lastModifiedDateTime, metadata.title, metadata.parentSection?.id,
      metadata.parentSection?.displayName, metadata.parentNotebook?.id, metadata.parentNotebook?.displayName, path]);
    const lectureKey = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pageId))),
      byte => byte.toString(16).padStart(2, "0")).join("");
    if (sync && metadata.lastModifiedDateTime && revision === snapshot.revision &&
        await completeDriveCopy(google, snapshot, lectureKey)) return { outcome: "unchanged", subjectId: snapshot.subject_id };
    const result = await writeLecture(env, owner, microsoft, google, pageId, metadata, lectureKey, path);
    await env.DB.prepare(`UPDATE lecture_sources SET revision=?, subject_id=?, active_files=?
      WHERE owner=? AND page_id=? AND lease=?`)
      .bind(revision, result.subjectId, JSON.stringify(result.files.map(file => file.fileId)), owner, pageId, lease).run();
    return { ...result, outcome: snapshot.revision ? "updated" : "saved" };
  } finally {
    await env.DB.prepare("UPDATE lecture_sources SET lease=NULL, lease_until=0 WHERE owner=? AND page_id=? AND lease=?")
      .bind(owner, pageId, lease).run();
  }
}

async function completeDriveCopy(token, snapshot, lectureKey) {
  const files = JSON.parse(snapshot.active_files ?? "[]");
  if (!files.length) return false;
  const params = new URLSearchParams({
    q: "'" + id(snapshot.subject_id) + "' in parents and trashed = false and appProperties has { key='lecture' and value='" + lectureKey + "' }",
    fields: "nextPageToken,files(id)", pageSize: "100",
  });
  const remaining = new Set(files);
  do {
    const page = await get(drive + "/files?" + params, token);
    for (const file of page.files ?? []) remaining.delete(file.id);
    if (!page.nextPageToken) break;
    params.set("pageToken", page.nextPageToken);
  } while (remaining.size);
  return remaining.size === 0;
}

async function writeLecture(env, owner, microsoft, google, pageId, metadata, lectureKey, groupPath) {
  const page = await readMicrosoftPage(microsoft, pageId, metadata);
  if (!page.section?.id || !page.notebook?.id) throw new AppError(422, "Could not verify the lecture’s class and notebook.");
  const attachments = [...new Map(page.attachments.map(file => [file.id, file])).values()];
  const originalPdf = attachments.find(file => file.mimeType === "application/pdf");
  if (!attachments.length && !page.text && !page.images.length) {
    throw new AppError(422, "OneNote did not provide readable text, a supported attachment, or images for this page. Try attaching a PDF export in OneNote.");
  }
  if (attachments.length > 12) throw new AppError(413, "This page has more than 12 supported attachments. Split them across OneNote pages before importing.");
  const printout = !attachments.length && page.images.length ? await printoutPdf(microsoft, page.images) : null;
  const root = await saveDriveFile(env, owner, google, "root", { name: "Study Tutor", mimeType: folderType });
  const subjectTitle = page.notebook.displayName + " – " + (groupPath ? groupPath + " / " : "") + page.section.displayName;
  const folder = await saveDriveFile(env, owner, google, "section:" + page.section.id, {
    name: subjectTitle, mimeType: folderType, parents: [root.id],
  });
  const title = (page.title || "OneNote lecture").slice(0, 150);
  const description = (page.link ? "OneNote source: " + page.link : "Imported from OneNote") +
    "\nStudy Tutor lecture: " + title.replace(/\s+/g, " ").trim();
  const write = (kind, name, mimeType, content) => saveDriveFile(env, owner, google, kind + ":" + pageId, {
    name, mimeType, description, parents: [folder.id], appProperties: { lecture: lectureKey },
  }, content);
  const files = [];
  async function save(kind, name, mimeType, content) {
    const file = await write(kind, name, mimeType, content);
    files.push({ name, mimeType, fileId: file.id, link: file.webViewLink ?? "https://drive.google.com/open?id=" + id(file.id) });
  }
  for (const attachment of attachments) {
    const content = await openOriginalAttachment(microsoft, attachment);
    const kind = attachment === originalPdf ? "pdf" : "attachment:" + attachment.id;
    try { await save(kind, attachment.name, attachment.mimeType, content); }
    finally { await content.chunks?.return(); }
  }
  if (printout) await save("pdf", title + ".pdf", "application/pdf", printout);
  if (page.text) await save("text", title + ".txt", "text/plain", new Blob([page.text]));
  const primary = files.find(file => file.mimeType === "application/pdf") ?? files[0];
  return { title, fileId: primary.fileId, link: primary.link, sourceLink: page.link, files, subjectId: folder.id, subjectTitle,
    skippedAttachments: page.unsupportedAttachments,
    canPractice: Boolean(originalPdf || printout || page.text || attachments.some(file => wordFormats.has(file.mimeType))) };
}

async function libraryParent(env, owner, token, subject) {
  const root = await env.DB.prepare("SELECT drive_id FROM imports WHERE owner=? AND source='root'").bind(owner).first();
  if (!root && subject !== null) throw new AppError(404, "This class is unavailable.");
  if (!root) return null;
  if (subject !== null) {
    id(subject);
    const known = await env.DB.prepare("SELECT 1 FROM imports WHERE owner=? AND drive_id=? AND source LIKE 'section:%'")
      .bind(owner, subject).first();
    if (!known) throw new AppError(404, "This subject is unavailable.");
    const response = await providerFetch(drive + "/files/" + id(subject) + "?fields=id,parents,mimeType,trashed", token);
    if (response.status === 404) throw new AppError(404, "This subject folder is no longer available in Drive.");
    const folder = await (await checked(response)).json();
    if (folder.trashed || folder.mimeType !== folderType || !folder.parents?.includes(root.drive_id)) {
      throw new AppError(404, "This subject folder is no longer in your Study Tutor folder.");
    }
  }
  return subject ?? root.drive_id;
}

export async function writeStudyProgress(env, owner, token, version, content) {
  const root = await saveDriveFile(env, owner, token, "root", { name: "Study Tutor", mimeType: folderType });
  const folder = await saveDriveFile(env, owner, token, "study-progress", {
    name: "Study Progress", mimeType: folderType, parents: [root.id],
  });
  if (!folder.parents?.includes(root.id)) throw new AppError(409, "Move Study Progress back into the Study Tutor folder to sync.");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  const fingerprint = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return saveDriveFile(env, owner, token, `study-progress:${version.revision}:${fingerprint}`, {
    name: `${version.record === "quiz" ? "Quiz draft" : version.record.startsWith("decks:") ? "Flashcard decks" :
      version.record.startsWith("guide:") ? "Lecture guide" : "Exam bank"} - ${version.revision}.json`,
    mimeType: "application/json", parents: [folder.id],
  }, new Blob([content]));
}

export async function readStudyProgress(token, fileId) {
  const response = await providerFetch(drive + "/files/" + id(fileId) + "?alt=media", token);
  if (response.status === 404) throw new AppError(404, "This saved version is unavailable in Drive.");
  return (await checked(response)).json();
}

export async function savedLibrary(env, owner, token, subject, cursor) {
  if (cursor !== null && (typeof cursor !== "string" || cursor.length > 2048)) throw new AppError(400, "Invalid library page.");
  const parent = await libraryParent(env, owner, token, subject);
  if (!parent) return { items: [], next: null };
  id(parent);
  const q = "'" + parent + "' in parents and trashed = false and mimeType " +
    (subject === null ? "=" : "!=") + " '" + folderType + "'";
  const params = new URLSearchParams({
    q, spaces: "drive", pageSize: "90", orderBy: subject === null ? "name_natural" : "modifiedTime desc,name_natural",
    fields: "nextPageToken,files(id,name,mimeType,description,version)",
  });
  if (cursor) params.set("pageToken", cursor);
  const page = await get(drive + "/files?" + params, token);
  let files = page.files ?? [];
  const imported = new Map();
  if (subject === null) {
    const { results } = await env.DB.prepare("SELECT drive_id FROM imports WHERE owner=? AND source LIKE 'section:%'").bind(owner).all();
    const known = new Set(results.map(row => row.drive_id));
    files = files.filter(file => known.has(file.id));
  } else if (files.length) {
    const parameters = files.map(() => "?").join(",");
    const { results } = await env.DB.prepare(`SELECT imports.source, imports.drive_id, lecture_sources.active_files
      FROM imports LEFT JOIN lecture_sources ON lecture_sources.owner=imports.owner
        AND lecture_sources.page_id = ${importedPage}
      WHERE imports.owner=? AND imports.drive_id IN (${parameters})
      AND (source LIKE 'pdf:%' OR source LIKE 'text:%' OR source LIKE 'attachment:%')`)
      .bind(owner, ...files.map(file => file.id)).all();
    for (const row of results) imported.set(row.drive_id, row);
    files = files.filter(file => isActiveCopy(imported.get(file.id), file.id));
  }
  return {
    items: files.map(file => {
      if (subject === null) return { id: file.id, title: file.name };
      const source = imported.get(file.id)?.source;
      const recordedTitle = source && file.description?.match(/^Study Tutor lecture: (.+)$/m)?.[1];
      const priority = recordedTitle ? 2 : source?.startsWith("text:") ? 1 : 0;
      return { id: file.id, title: file.name,
        group: source ? "page:" + source.split(":").at(-1) : "file:" + file.id,
        lectureTitle: recordedTitle || file.name.replace(/\.[^.]+$/, ""), titlePriority: priority,
        mimeType: file.mimeType, version: file.version, practiceRank: practiceRank(file.mimeType), preview: previewType(file.mimeType) };
    }),
    next: page.nextPageToken ?? null,
  };
}

function isActiveCopy(record, fileId) {
  return !record?.active_files || JSON.parse(record.active_files).includes(fileId);
}

function practiceRank(mimeType) {
  if (mimeType === "application/pdf") return 1;
  if (wordFormats.has(mimeType)) return 2;
  if (mimeType === "text/plain") return 3;
  return null;
}

function previewType(mimeType) {
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType === "text/plain") return "text";
  if (mimeType === "image/jpeg" || mimeType === "image/png") return "image";
  return null;
}

async function savedFile(env, owner, token, subject, fileId) {
  const parent = await libraryParent(env, owner, token, subject);
  const record = await env.DB.prepare(`SELECT lecture_sources.active_files FROM imports JOIN lecture_sources
    ON lecture_sources.owner=imports.owner AND lecture_sources.page_id = ${importedPage}
    WHERE imports.owner=? AND imports.drive_id=?`).bind(owner, fileId).first();
  if (!isActiveCopy(record, fileId)) throw new AppError(404, "This file was replaced during a OneNote sync.");
  const url = drive + "/files/" + id(fileId);
  const response = await providerFetch(url + "?fields=id,name,parents,mimeType,trashed,version", token);
  if (response.status === 404) throw new AppError(404, "This file is no longer available in Drive.");
  const file = await (await checked(response)).json();
  if (file.trashed || file.mimeType === folderType || !file.parents?.includes(parent)) {
    throw new AppError(404, "This file is no longer in the selected class.");
  }
  return { ...file, url };
}

export async function verifyOcrPdf(env, owner, token, { subject, fileId }, version, staleMessage) {
  const file = await savedFile(env, owner, token, subject, fileId);
  if (file.mimeType !== "application/pdf" || file.version !== version) {
    throw new AppError(409, staleMessage ?? "The saved PDF changed. Read the scanned pages again before starting Viva.");
  }
  return file;
}

export async function verifyExtractedDocx(env, owner, token, { subject, fileId }, version) {
  const file = await savedFile(env, owner, token, subject, fileId);
  if (file.mimeType !== attachmentTypes.get("docx") || file.version !== version) {
    throw new AppError(409, "The saved Word file changed. Refresh the lecture and try again.");
  }
}

export async function lectureDocuments(env, owner, token, subject, fileId) {
  const selected = await savedFile(env, owner, token, subject, fileId);
  const origin = await env.DB.prepare(`SELECT ${importedPage} AS page_id FROM imports
    WHERE owner=? AND drive_id=? AND (source LIKE 'pdf:%' OR source LIKE 'text:%' OR source LIKE 'attachment:%')`)
    .bind(owner, fileId).first();
  let files = [selected];
  if (origin?.page_id) {
    const snapshot = await env.DB.prepare("SELECT active_files FROM lecture_sources WHERE owner=? AND page_id=?")
      .bind(owner, origin.page_id).first();
    const { results } = await env.DB.prepare(`SELECT drive_id FROM imports WHERE owner=? AND ${importedPage}=?
      AND (source LIKE 'pdf:%' OR source LIKE 'text:%' OR source LIKE 'attachment:%')`).bind(owner, origin.page_id).all();
    const ids = [...new Set(results.map(row => row.drive_id))].filter(candidate => candidate !== fileId && isActiveCopy(snapshot, candidate));
    const siblings = await Promise.all(ids.map(async candidate => {
      const response = await providerFetch(drive + "/files/" + id(candidate) + "?fields=id,name,parents,mimeType,trashed", token);
      if (response.status === 404) return null;
      const file = await (await checked(response)).json();
      return !file.trashed && file.mimeType !== folderType && file.parents?.includes(subject) ? file : null;
    }));
    files = files.concat(siblings.filter(Boolean));
  }
  return files.map(file => ({ id: file.id, title: file.name, mimeType: file.mimeType,
    practiceRank: practiceRank(file.mimeType), preview: previewType(file.mimeType) }));
}

export async function currentReviewSource(env, owner, token, source) {
  let snapshot;
  if (source.fileId) {
    snapshot = await env.DB.prepare(`SELECT lecture_sources.subject_id, lecture_sources.active_files FROM imports JOIN lecture_sources
      ON lecture_sources.owner=imports.owner AND lecture_sources.page_id = ${importedPage}
      WHERE imports.owner=? AND imports.drive_id=? AND (source LIKE 'pdf:%' OR source LIKE 'text:%' OR source LIKE 'attachment:%')`)
      .bind(owner, source.fileId).first();
  } else if (source.pageId) {
    snapshot = await env.DB.prepare("SELECT subject_id, active_files FROM lecture_sources WHERE owner=? AND page_id=?")
      .bind(owner, source.pageId).first();
  }
  if (!snapshot?.active_files || !snapshot.subject_id) return source;
  const ids = JSON.parse(snapshot.active_files);
  if (ids.includes(source.fileId)) return { ...source, subject: snapshot.subject_id };
  if (source.exact) throw new AppError(404, "The document used for this review was replaced. Open the lecture and choose the current document.");
  let best;
  for (const fileId of ids) {
    const response = await providerFetch(drive + "/files/" + id(fileId) + "?fields=mimeType,trashed,parents", token);
    if (response.status === 404) continue;
    const file = await (await checked(response)).json();
    if (file.trashed || !file.parents?.includes(snapshot.subject_id)) continue;
    const rank = practiceRank(file.mimeType) ?? 4;
    if (!best || rank < best.rank) best = { fileId, rank };
    if (rank === 1) break;
  }
  if (!best) throw new AppError(404, "This lecture has no current Drive copy. Sync it from OneNote and try again.");
  return { subject: snapshot.subject_id, fileId: best.fileId };
}

export async function savedContent(env, owner, token, subject, fileId, download) {
  const file = await savedFile(env, owner, token, subject, fileId);
  const preview = previewType(file.mimeType);
  if (!download && !preview) throw new AppError(415, "Download this attachment to read it.");
  const response = await driveMedia(token, file.url);
  const contentType = download ? "application/octet-stream" : preview === "text" ? "text/plain; charset=utf-8" : file.mimeType;
  const filename = encodeURIComponent(file.name.toWellFormed()).replace(/['()*]/g, char => "%" + char.charCodeAt(0).toString(16));
  const text = !download && preview === "text" ? await lectureText(response) : null;
  return new Response(text ? text.content : response.body, { headers: {
    "content-type": contentType,
    "content-disposition": download ? "attachment; filename*=UTF-8''" + filename : "inline",
    ...(file.version ? { "x-study-tutor-file-version": file.version } : {}),
    ...(preview === "pdf" && file.version ? { "x-study-tutor-pdf-version": file.version } : {}),
    ...(file.mimeType === attachmentTypes.get("docx") && file.version ? { "x-study-tutor-docx-version": file.version } : {}),
    ...(text?.truncated ? { "x-study-tutor-truncated": "true" } : {}),
  } });
}

async function readStudyFile(env, token, file) {
  if (file.mimeType === "text/plain") return studyText(token, file.url);
  const extension = file.mimeType === "application/pdf" ? "pdf" : wordFormats.get(file.mimeType);
  if (extension) return studyFile(env, token, file.url, file.mimeType, extension);
  throw new AppError(415, "Choose a PDF, Word document, or text file for viva.");
}

function tryAnotherSource(error) {
  return [404, 413, 415, 422].includes(error.status);
}

export async function savedStudyMaterial(env, owner, token, subject, fileId, prepare, exact = false) {
  const file = await savedFile(env, owner, token, subject, fileId);
  if (!prepare) return readStudyFile(env, token, file);
  try {
    return await prepare(await readStudyFile(env, token, file));
  } catch (error) {
    if (exact || !tryAnotherSource(error)) throw error;
    const origin = await env.DB.prepare(`SELECT ${importedPage} AS page_id FROM imports
      WHERE owner=? AND drive_id=? AND (source LIKE 'pdf:%' OR source LIKE 'text:%' OR source LIKE 'attachment:%')`)
      .bind(owner, fileId).first();
    if (!origin?.page_id) throw error;
    return studyMaterial(env, owner, token, origin.page_id, { prepare, subject, skipFile: fileId, sourceError: error });
  }
}

export async function studyMaterial(env, owner, google, pageId, { prepare, subject, skipFile, sourceError } = {}) {
  const suffix = ":" + pageId;
  const snapshot = await env.DB.prepare("SELECT active_files FROM lecture_sources WHERE owner=? AND page_id=?")
    .bind(owner, pageId).first();
  const { results } = await env.DB.prepare(`SELECT drive_id, source FROM imports WHERE owner=?
    AND (source IN (?,?) OR (source LIKE 'attachment:%' AND substr(source, -length(?))=?))
    ORDER BY CASE WHEN source LIKE 'pdf:%' THEN 0 WHEN source LIKE 'text:%' THEN 2 ELSE 1 END, rowid`)
    .bind(owner, "pdf:" + pageId, "text:" + pageId, suffix, suffix).all();
  for (const file of results) {
    if (file.drive_id === skipFile || !isActiveCopy(snapshot, file.drive_id)) continue;
    const url = drive + "/files/" + id(file.drive_id);
    try {
      if (prepare) {
        const metadata = subject ? await savedFile(env, owner, google, subject, file.drive_id) :
          { url, mimeType: file.source.startsWith("pdf:") ? "application/pdf" : file.source.startsWith("text:") ? "text/plain" :
            (await get(url + "?fields=mimeType", google)).mimeType };
        return await prepare(await readStudyFile(env, google, metadata));
      }
      if (file.source.startsWith("pdf:")) return await studyFile(env, google, url, "application/pdf", "pdf");
      if (file.source.startsWith("text:")) return await studyText(google, url);
      const metadata = await providerFetch(url + "?fields=mimeType", google);
      if (metadata.status === 404) continue;
      const { mimeType } = await (await checked(metadata)).json();
      const extension = wordFormats.get(mimeType);
      if (extension) return await studyFile(env, google, url, mimeType, extension);
    } catch (error) {
      if (prepare && tryAnotherSource(error)) {
        if (error.status !== 404) sourceError ??= error;
        continue;
      }
      if (error.status !== 404) throw error;
    }
  }
  if (sourceError) throw sourceError;
  throw new AppError(404, "Import a PDF, Word attachment, or readable OneNote text to practice.");
}

async function driveMedia(token, url) {
  const response = await providerFetch(url + "?alt=media", token);
  if (response.status === 404) throw new AppError(404, "This file is no longer available in Drive.");
  return checked(response);
}

async function lectureText(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new AppError(502, "The selected file had no readable content.");
  const decoder = new TextDecoder();
  let content = "";
  const limit = 80000;
  while (content.length <= limit) {
    const { done, value } = await reader.read();
    if (done) {
      content += decoder.decode();
      break;
    }
    content += decoder.decode(value, { stream: true });
    if (content.length > limit) await reader.cancel();
  }
  return { content: content.slice(0, limit).toWellFormed(), truncated: content.length > limit };
}

async function studyText(token, url) {
  const { content } = await lectureText(await driveMedia(token, url));
  if (!content.trim()) throw new AppError(422, "This text file has no readable lecture content.");
  return { type: "input_text", text: content };
}

async function studyFile(env, google, url, mimeType, extension) {
  const response = await driveMedia(google, url);
  let blob;
  try { blob = await boundedBytes(response, maxPrintout); }
  catch (error) {
    if (extension === "pdf" && error.status === 413) {
      throw Object.assign(new AppError(422, "This PDF is too large for direct AI processing. Read the pages in your browser to continue."), { code: "pdf_needs_ocr" });
    }
    throw error;
  }
  if (extension === "pdf" && await blob.slice(0, 5).text() !== "%PDF-") throw new AppError(422, "The Drive copy is no longer a PDF.");
  if (env.WORKERS_AI_MODEL) return { type: "input_file", filename: "Lecture." + extension, blob: blob.slice(0, blob.size, mimeType) };
  const data = new Uint8Array(await blob.arrayBuffer());
  const chunks = [];
  for (let offset = 0; offset < data.length; offset += 24576) {
    chunks.push(btoa(String.fromCharCode(...data.subarray(offset, offset + 24576))));
  }
  return { type: "input_file", filename: "Lecture." + extension, file_data: "data:" + mimeType + ";base64," + chunks.join("") };
}
