// backend/services/docTextService.js
// Extracts plain text from allowed remote document URLs (.txt, .pdf, .docx).
// Protects against SSRF by enforcing HTTPS and an explicit hostname allowlist.

const axios = require("axios");
const pdfParse = require("pdf-parse");
const mammoth = require("mammoth");

const DEFAULT_ALLOWED_HOSTS = ["res.cloudinary.com"];

function getAllowedHosts() {
  const extra = (process.env.ALLOWED_DOC_HOSTS || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...DEFAULT_ALLOWED_HOSTS, ...extra]);
}

function assertSafeDocUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    const err = new Error("Invalid document URL");
    err.statusCode = 400;
    throw err;
  }

  if (parsed.protocol !== "https:") {
    const err = new Error("Only HTTPS document URLs are allowed");
    err.statusCode = 400;
    throw err;
  }

  const host = parsed.hostname.toLowerCase();
  const allowed = getAllowedHosts();
  if (!allowed.has(host)) {
    const err = new Error("Document host is not allowed");
    err.statusCode = 400;
    throw err;
  }

  return parsed.toString();
}

async function downloadAsBuffer(url) {
  const res = await axios.get(url, {
    responseType: "arraybuffer",
    timeout: 20000,
    maxContentLength: 25 * 1024 * 1024,
    maxRedirects: 2,
  });
  return Buffer.from(res.data);
}

async function extractPdfText(buffer) {
  const data = await pdfParse(buffer);
  return (data.text || "").trim();
}

async function extractDocxText(buffer) {
  const result = await mammoth.extractRawText({ buffer });
  return (result.value || "").trim();
}

function getCleanUrl(url) {
  const trimmed = String(url || "").trim();
  const qIdx = trimmed.indexOf("?");
  const hIdx = trimmed.indexOf("#");

  let cutAt = trimmed.length;
  if (qIdx !== -1 && hIdx !== -1) cutAt = Math.min(qIdx, hIdx);
  else if (qIdx !== -1) cutAt = qIdx;
  else if (hIdx !== -1) cutAt = hIdx;

  return trimmed.slice(0, cutAt);
}

async function extractTextFromDocUrl(url) {
  if (!url) {
    const err = new Error("Missing document URL");
    err.statusCode = 400;
    throw err;
  }

  const safeUrl = assertSafeDocUrl(url);
  const clean = getCleanUrl(safeUrl).toLowerCase();

  if (clean.endsWith(".txt")) {
    const res = await axios.get(safeUrl, {
      responseType: "text",
      timeout: 15000,
      maxContentLength: 5 * 1024 * 1024,
      maxRedirects: 2,
    });
    return String(res.data || "").trim();
  }

  if (clean.endsWith(".pdf")) {
    const buf = await downloadAsBuffer(safeUrl);
    return await extractPdfText(buf);
  }

  if (clean.endsWith(".docx")) {
    const buf = await downloadAsBuffer(safeUrl);
    return await extractDocxText(buf);
  }

  const err = new Error(
    "Unsupported document type for AI/TTS text extraction. Supported formats: PDF, DOCX, TXT (PPT/PPTX are view-only)."
  );
  err.statusCode = 415;
  throw err;
}

module.exports = {
  extractTextFromDocUrl,
  assertSafeDocUrl,
};
