import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";

import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { readPdfUpload, safeFileName } from "./document-triage.upload.js";

async function syntheticPdf(
  pageCount: number,
  bytes?: number,
): Promise<Buffer> {
  const document = await PDFDocument.create();
  for (let index = 0; index < pageCount; index += 1) document.addPage();
  const pdf = Buffer.from(await document.save());
  if (bytes === undefined) return pdf;
  if (pdf.length > bytes) throw new Error("Synthetic PDF exceeds test size.");
  return Buffer.concat([pdf, Buffer.alloc(bytes - pdf.length, 0x20)]);
}

function multipartRequest(content: Buffer): IncomingMessage {
  const boundary = "synthetic-triage-boundary";
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="synthetic.pdf"\r\nContent-Type: application/pdf\r\n\r\n`,
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return Object.assign(Readable.from([body]), {
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  }) as IncomingMessage;
}

describe("PDF admission and page count", () => {
  it("preserves safe Unicode and removes header controls and separators", () => {
    expect(safeFileName('São João/2026\\"\r\n.pdf')).toBe(
      "São João_2026__.pdf",
    );
    expect(Array.from(safeFileName("á".repeat(250))).length).toBe(200);
  });
  it("accepts exactly 10,000,000 bytes and 30 pages", async () => {
    const pdf = await syntheticPdf(30, 10_000_000);

    const upload = await readPdfUpload(multipartRequest(pdf));

    expect(upload.content.length).toBe(10_000_000);
    expect(upload.pageCount).toBe(30);
  });

  it("rejects a valid PDF with 31 pages", async () => {
    const pdf = await syntheticPdf(31);

    await expect(readPdfUpload(multipartRequest(pdf))).rejects.toMatchObject({
      status: 413,
    });
  });

  it("keeps a PDF-signed file with an unreadable page tree", async () => {
    const upload = await readPdfUpload(
      multipartRequest(Buffer.from("%PDF-1.7\ncorrupt synthetic pages")),
    );

    expect(upload.pageCount).toBeNull();
  });
});
