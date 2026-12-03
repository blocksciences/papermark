const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  cp = require("node:child_process");
require("tsx/cjs");
const { PDFDocument } = require("pdf-lib"),
  { stampRoomFile } = require("../watermark.ts");
const config = {
    text: "Confidential",
    isTiled: false,
    position: "top-left",
    rotation: 0,
    color: "#222222",
    fontSize: 12,
    opacity: 0.5,
  },
  timestamp = "2026-12-03T15:00:00.000Z";
test("every cropped page retains content and a readable personalized identity", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-watermark-"));
  try {
    const pdf = await PDFDocument.create();
    for (let i = 1; i <= 2; i++) {
      const page = pdf.addPage([612, 792]);
      page.setCropBox(200, 300, 250, 200);
      page.drawText("Original page " + i, { x: 220, y: 400, size: 12 });
    }
    const original = await pdf.save(),
      proofs = [];
    for (const email of ["first@example.invalid", "second@example.invalid"]) {
      const bytes = await stampRoomFile({
        bytes: original,
        fileType: "pdf",
        config,
        email,
        timestamp,
        numPages: 2,
      });
      const file = path.join(dir, email + ".pdf");
      fs.writeFileSync(file, bytes);
      const text = cp.execFileSync("pdftotext", [file, "-"], {
        encoding: "utf8",
      });
      assert.ok(text.includes("Original page 1"));
      assert.ok(text.includes("Original page 2"));
      for (let page = 1; page <= 2; page++) {
        const pageText = cp.execFileSync(
          "pdftotext",
          ["-f", String(page), "-l", String(page), file, "-"],
          { encoding: "utf8" },
        );
        assert.ok(pageText.includes(email));
        assert.ok(pageText.includes(timestamp));
      }
      proofs.push(text);
    }
    assert.ok(!proofs[0].includes("second@example.invalid"));
    assert.ok(!proofs[1].includes("first@example.invalid"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("a page too small for a legible identity fails closed", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([40, 20]);
  await assert.rejects(
    stampRoomFile({
      bytes: await pdf.save(),
      fileType: "pdf",
      config,
      email: "viewer@example.invalid",
      timestamp,
      numPages: 1,
    }),
    /too small/,
  );
});
