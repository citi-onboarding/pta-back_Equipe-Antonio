import type { IncomingMessage } from "node:http";

import Busboy from "busboy";
import { PDFDocument } from "pdf-lib";

import { HttpProblem } from "../../shared/http/problem.js";

export const MAX_PDF_BYTES = 10_000_000;

export interface PdfUpload {
  content: Buffer;
  fileName: string;
  pageCount: number | null;
}

function invalidUpload(): HttpProblem {
  return new HttpProblem(400, "Bad Request", "Upload exactly one PDF file.");
}

export function safeFileName(value: string): string {
  const name = Array.from(value.replace(/[\\/"']/g, "_"), (character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 32 || code > 126 ? "_" : character;
  })
    .join("")
    .trim()
    .slice(0, 255);
  return name || "document.pdf";
}

export async function readPdfUpload(
  request: IncomingMessage,
): Promise<PdfUpload> {
  let parser: ReturnType<typeof Busboy>;
  try {
    parser = Busboy({
      headers: request.headers,
      limits: { fileSize: MAX_PDF_BYTES + 1, files: 2, fields: 0, parts: 3 },
    });
  } catch {
    throw invalidUpload();
  }

  let fileCount = 0;
  const state = { malformed: false, tooLarge: false };
  let mimeType = "";
  let fileName = "";
  const chunks: Buffer[] = [];

  await new Promise<void>((resolve, reject) => {
    parser.on("file", (field, stream, info) => {
      fileCount += 1;
      if (field !== "file" || fileCount !== 1) state.malformed = true;
      else {
        mimeType = info.mimeType;
        fileName = safeFileName(info.filename);
      }
      stream.on("data", (chunk: Buffer) => {
        if (fileCount === 1 && field === "file") chunks.push(chunk);
      });
      stream.on("limit", () => {
        state.tooLarge = true;
      });
    });
    parser.on("field", () => {
      state.malformed = true;
    });
    parser.on("fieldsLimit", () => {
      state.malformed = true;
    });
    parser.on("filesLimit", () => {
      state.malformed = true;
    });
    parser.on("partsLimit", () => {
      state.malformed = true;
    });
    parser.once("close", resolve);
    parser.once("error", () => {
      reject(invalidUpload());
    });
    request.once("error", () => {
      reject(invalidUpload());
    });
    request.pipe(parser);
  });

  if (state.malformed || fileCount !== 1) throw invalidUpload();
  const content = Buffer.concat(chunks);
  if (state.tooLarge || content.length > MAX_PDF_BYTES) {
    throw new HttpProblem(413, "Content Too Large", "PDF exceeds 10 MB.");
  }
  if (content.length === 0) throw invalidUpload();
  if (
    mimeType !== "application/pdf" ||
    !content.subarray(0, 5).equals(Buffer.from("%PDF-"))
  ) {
    throw new HttpProblem(
      415,
      "Unsupported Media Type",
      "Only PDF files are accepted.",
    );
  }

  let pageCount: number | null;
  try {
    pageCount = (await PDFDocument.load(content)).getPageCount();
    if (pageCount === 0) pageCount = null;
  } catch {
    pageCount = null;
  }
  if (pageCount !== null && pageCount > 30) {
    throw new HttpProblem(413, "Content Too Large", "PDF exceeds 30 pages.");
  }

  return { content, fileName, pageCount };
}
