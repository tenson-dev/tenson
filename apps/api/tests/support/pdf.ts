// Build a real cross-reference table and a CJK font without embedding a font file.
// Empty pages contain vector graphics, so a scan has no extractable text.
export function samplePdf(pages: number, textPages: number[], size = 0, prefix = "中文测试") {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${6 + i * 2} 0 R`).join(" ")}] /Count ${pages} >>`,
    "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [4 0 R] >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor 5 0 R /DW 1000 >>",
    "<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>",
  ];
  for (let i = 0; i < pages; i++) {
    const phrase = Buffer.from(prefix + (i + 1), "utf16le")
      .swap16()
      .toString("hex");
    const data = textPages.includes(i + 1)
      ? `BT /F1 12 Tf 30 40 Td <${phrase}> Tj ET\n`
      : "10 15 50 10 re f\n";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${Math.max(200, 12 * (prefix.length + 6))} 200] /Contents ${7 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${data.length} >>\nstream\n${data}endstream`,
    );
  }
  let body = "%PDF-1.4\n";
  const table = objects.map((value, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${value}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  const count = objects.length + 1;
  const xref = `xref\n0 ${count}\n0000000000 65535 f \n${table.join("")}trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n`;
  // Pad before xref so even a 20 MiB boundary sample has a valid startxref.
  if (size) {
    const space = size - xref.length - "\n%%EOF\n".length;
    body = body.padEnd(space - String(space).length, " ");
  }
  return Buffer.from(`${body}${xref}${body.length}\n%%EOF\n`);
}
