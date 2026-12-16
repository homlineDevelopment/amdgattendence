// Photos (cropped to 3:4) and the ID card PDF (54 x 85.6 mm, portrait). Port of rust/src/card.rs.

import { PDFDocument, rgb, StandardFonts, type PDFFont } from "pdf-lib";
import QRCode from "qrcode";
import sharp from "sharp";
import { bail } from "./errors.js";
import { LOGO_PNG_BASE64 } from "./logo.js";
import type { Staff } from "./types.js";

const W_MM = 54;
const H_MM = 85.6;
const PHOTO_W = 24;
const PHOTO_H = 32; // 3:4 with PHOTO_W
const QR_MM = 16;
const PHOTO_PX_W = 300;
const PHOTO_PX_H = 400;

// AMDG logo colours. The deeper amber is for text, since the logo's own amber is too light to read on white.
const AMBER = rgb(0.976, 0.651, 0.102); // #F9A61A
const AMBER_TEXT = rgb(0.851, 0.541, 0); // #D98A00
const GREY = rgb(0.655, 0.663, 0.675); // #A7A9AC
const INK = rgb(0.15, 0.15, 0.15);

const mm = (v: number): number => (v * 72) / 25.4;

/**
 * Turns an uploaded JPG or PNG into a 3:4 portrait JPEG (at most 300 x 400 px) for storage and the card.
 * The largest 3:4 area is cut out of the photo, centred sideways and nearer the top so faces stay in frame.
 */
export async function normalizePhoto(raw: Uint8Array): Promise<Buffer> {
  try {
    const oriented = await sharp(raw).rotate().toBuffer({ resolveWithObject: true });
    const { width: w, height: h } = oriented.info;
    if (w < 3 || h < 4) throw new Error("too small");
    const [cw, ch] = w * 4 >= h * 3 ? [Math.floor((h * 3) / 4), h] : [w, Math.floor((w * 4) / 3)];
    let img = sharp(oriented.data).extract({
      left: Math.floor((w - cw) / 2),
      top: Math.floor((h - ch) / 4),
      width: cw,
      height: ch,
    });
    if (cw > PHOTO_PX_W) img = img.resize(PHOTO_PX_W, PHOTO_PX_H, { fit: "fill" });
    return await img.flatten({ background: "#ffffff" }).jpeg({ quality: 85 }).toBuffer();
  } catch {
    bail("Photo must be a JPG or PNG image.");
  }
}

/** Replaces characters the standard PDF font cannot draw, so a name in another script does not break the card. */
function safe(font: PDFFont, text: string): string {
  const ok = new Set(font.getCharacterSet());
  return [...text].map((c) => (ok.has(c.codePointAt(0) as number) ? c : "?")).join("");
}

/** The ID card as a PDF: logo, photo and a QR code that opens `verifyUrl`, then name, role, department and ID. */
export async function buildCard(staff: Staff, photoJpeg: Uint8Array | null, verifyUrl: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle("AMDG ID Card");
  const page = doc.addPage([mm(W_MM), mm(H_MM)]);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);

  const centred = (text: string, y: number, size: number, font: PDFFont, color = INK): void => {
    const t = safe(font, text);
    const x = Math.max((mm(W_MM) - font.widthOfTextAtSize(t, size)) / 2, mm(2));
    page.drawText(t, { x, y: mm(y), size, font, color });
  };

  // Logo at the top
  const logo = await doc.embedPng(Buffer.from(LOGO_PNG_BASE64, "base64"));
  const logoW = 26;
  const logoH = (logoW * logo.height) / logo.width;
  let y = H_MM - 4 - logoH;
  page.drawImage(logo, { x: mm((W_MM - logoW) / 2), y: mm(y), width: mm(logoW), height: mm(logoH) });

  y -= 3;
  centred("Staff & Intern ID Card", y, 6.5, regular);
  y -= 2;

  // Row: photo on the left, verification QR code on the right (centred if there is no photo)
  y -= PHOTO_H;
  const rowBottom = y;
  let qrX = (W_MM - QR_MM) / 2;
  if (photoJpeg) {
    const photo = await doc.embedJpg(photoJpeg);
    page.drawImage(photo, { x: mm(5), y: mm(rowBottom), width: mm(PHOTO_W), height: mm(PHOTO_H) });
    qrX = 32;
  }
  drawQr(page, verifyUrl, qrX, rowBottom + 4, QR_MM);
  const caption = "Scan to verify";
  const capSize = 4.5;
  const capX = qrX + (QR_MM - regular.widthOfTextAtSize(caption, capSize) / (72 / 25.4)) / 2;
  page.drawText(caption, { x: mm(Math.max(capX, 0.5)), y: mm(rowBottom + 1), size: capSize, font: regular, color: INK });

  y -= 3;
  y -= 4;
  centred(staff.name, y, 11, bold);
  y -= 3.5;
  centred(staff.role === "" ? staff.position : `${staff.position} \u00b7 ${staff.role}`, y, 8, regular);
  y -= 3;
  centred(staff.department, y, 8, regular);
  y -= 3.5;
  centred(`ID: ${staff.id}`, y, 8.5, bold, AMBER_TEXT);
  y -= 3;
  centred(`Joined: ${staff.join_date}`, y, 7, regular, rgb(0.4, 0.41, 0.42));

  // Amber strip along the bottom edge, with a thin grey line above it
  page.drawRectangle({ x: 0, y: 0, width: mm(W_MM), height: mm(2.5), color: AMBER });
  page.drawRectangle({ x: mm(5), y: mm(3.4), width: mm(W_MM - 10), height: mm(0.2), color: GREY });

  return doc.save();
}

/** A QR code drawn as black squares on white, with a 4-module quiet zone, inside a box of `size` mm at (x, y) mm. */
function drawQr(page: ReturnType<PDFDocument["addPage"]>, data: string, x: number, y: number, size: number): void {
  const qr = QRCode.create(data, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const quiet = 4;
  const cell = size / (n + 2 * quiet);
  page.drawRectangle({ x: mm(x), y: mm(y), width: mm(size), height: mm(size), color: rgb(1, 1, 1) });
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      if (!qr.modules.get(col, row)) continue;
      page.drawRectangle({
        x: mm(x + (col + quiet) * cell),
        y: mm(y + size - (row + quiet + 1) * cell),
        width: mm(cell),
        height: mm(cell),
        color: rgb(0, 0, 0),
      });
    }
  }
}
