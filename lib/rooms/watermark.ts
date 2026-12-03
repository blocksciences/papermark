import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

import {
  type WatermarkConfig,
  buildWatermarkedPdf,
} from "@/lib/utils/watermark-pdf";

export async function stampRoomFile(input: {
  bytes: Uint8Array;
  fileType: "pdf" | "image";
  config: WatermarkConfig;
  email: string;
  timestamp: string;
  numPages: number;
}) {
  const text = `${input.config.text} | ${input.email} | ${input.timestamp}`;
  const stamped = await buildWatermarkedPdf({
    fileBytes: input.bytes,
    fileType: input.fileType,
    watermarkConfig: { ...input.config, text },
    viewerData: {
      email: input.email,
      date: input.timestamp.slice(0, 10),
      time: input.timestamp.slice(11, 19) + " UTC",
    },
    flatten: true,
    numPages: input.numPages,
  });
  // Angled/tiled text can be clipped and extracted in fragments. Burn an additional readable identity line into every page.
  const pdf = await PDFDocument.load(stamped),
    font = await pdf.embedFont(StandardFonts.Helvetica);
  const identity = input.email + " | " + input.timestamp;
  for (const page of pdf.getPages()) {
    const media = page.getMediaBox(),
      crop = page.getCropBox();
    const left = Math.max(media.x, crop.x),
      bottom = Math.max(media.y, crop.y);
    const width = Math.min(media.x + media.width, crop.x + crop.width) - left;
    const height =
      Math.min(media.y + media.height, crop.y + crop.height) - bottom;
    const size = Math.min(
      10,
      (10 * (width - 24)) / font.widthOfTextAtSize(identity, 10),
    );
    if (size < 3 || height < 30)
      throw new Error("Page is too small for a legible identity stamp.");
    page.drawText(identity, {
      x: left + (width - font.widthOfTextAtSize(identity, size)) / 2,
      y: bottom + Math.min(14, height / 10),
      size,
      font,
      color: rgb(0.2, 0.2, 0.2),
      opacity: Math.max(0.35, input.config.opacity),
    });
  }
  return pdf.save();
}
