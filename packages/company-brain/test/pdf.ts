// Isolated in-memory test PDF for real Poppler extraction. Tagged text also
// exercises Arabic extraction without a system font or an external document.
function stream(text: string) {
  if (/^[ -~]*$/u.test(text)) {
    const literal = text.replace(/[()\\]/gu, "\\$&");
    return "BT /F1 10 Tf 24 100 Td (" + literal + ") Tj ET";
  }
  // Poppler expects visual order. Keep a trailing record code left-to-right.
  const suffix = text.match(/ [A-Z]+(?:-[0-9٠-٩]+)+$/u)?.[0] ?? "";
  const rtl = text.slice(0, text.length - suffix.length);
  if (!/^[\p{Script=Arabic} .]+$/u.test(rtl) || /\p{N}/u.test(rtl))
    throw new Error("Unsupported fixture text");
  const visual = (suffix ? suffix.trim() + " " : "") + Array.from(rtl).reverse().join("");
  const tag = Buffer.from("\uFEFF" + visual, "utf16le")
    .swap16()
    .toString("hex");
  return "/Span << /ActualText <" + tag + "> >> BDC\nBT /F1 10 Tf 24 100 Td (text) Tj ET\nEMC";
}

export function pdf(...pages: string[]) {
  const kids = pages.map((_, i) => 4 + 2 * i + " 0 R").join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [" + kids + "] /Count " + pages.length + " >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const text of pages) {
    const content = stream(text);
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 200] /Contents " +
        (objects.length + 2) +
        " 0 R /Resources << /Font << /F1 3 0 R >> >> >>",
      "<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream",
    );
  }
  let data = "%PDF-1.4\n";
  const size = objects.length + 1;
  let xref = "xref\n0 " + size + "\n0000000000 65535 f \n";
  for (const [i, obj] of objects.entries()) {
    xref += String(data.length).padStart(10, "0") + " 00000 n \n";
    data += i + 1 + " 0 obj\n" + obj + "\nendobj\n";
  }
  return Buffer.from(
    data + xref + "trailer\n<< /Size " + size + " /Root 1 0 R >>\nstartxref\n" + data.length + "\n%%EOF",
  );
}
