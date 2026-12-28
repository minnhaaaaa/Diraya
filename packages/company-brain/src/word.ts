import { createHash } from "node:crypto";
import { zipSync, strToU8 } from "fflate";

export type DocumentContent = Readonly<{
  title: string;
  paragraphs: readonly { text: string; quote: string; source: string }[];
}>;
export const checksum = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function xml(text: string) {
  if (!text.trim() || /[\p{Bidi_Control}\x00-\x08\x0b-\x1f\x7f\ufffe\uffff]/u.test(text))
    throw new Error("Invalid document text");
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
const rels = "http://schemas.openxmlformats.org/package/2006/relationships";
function paragraph(text: string, kind: "body" | "heading" | "reference") {
  const rtl = /\p{Script=Arabic}/u.test(text.match(/\p{L}/u)?.[0] ?? "");
  const size = kind === "heading" ? 36 : kind === "body" ? 24 : 20;
  const color = kind === "reference" ? "465862" : kind === "heading" ? "08554C" : "17282F";
  return (
    "<w:p><w:pPr>" +
    (kind === "heading" ? "<w:keepNext/>" : "") +
    (rtl ? "<w:bidi/>" : "") +
    '<w:spacing w:after="' +
    (kind === "body" ? 90 : 240) +
    '" w:line="330" w:lineRule="auto"/></w:pPr>' +
    '<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Arial"/>' +
    (kind === "heading" ? "<w:b/><w:bCs/>" : "") +
    '<w:color w:val="' +
    color +
    '"/><w:sz w:val="' +
    size +
    '"/><w:szCs w:val="' +
    size +
    '"/>' +
    (rtl ? "<w:rtl/>" : "") +
    '</w:rPr><w:t xml:space="preserve">' +
    xml(text).replaceAll("\n", "</w:t><w:br/><w:t>") +
    "</w:t></w:r></w:p>"
  );
}

// No embedded HTML, linked files, macros, external relationships or mailbox IDs.
// Fixed ZIP timestamps let a recovered worker rebuild the exact approved bytes.
export function wordDocument(operation: string, body: DocumentContent) {
  const content =
    paragraph(body.title, "heading") +
    body.paragraphs
      .map((p) => paragraph(p.text, "body") + paragraph(p.source + " · “" + p.quote + "”", "reference"))
      .join("");
  return zipSync(
    {
      "[Content_Types].xml": strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
      ),
      "_rels/.rels": strToU8(
        '<Relationships xmlns="' +
          rels +
          '"><Relationship Id="main" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="props" Type="' +
          rels +
          '/metadata/core-properties" Target="docProps/core.xml"/></Relationships>',
      ),
      "docProps/core.xml": strToU8(
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier>' +
          checksum(strToU8(operation)) +
          "</dc:identifier></cp:coreProperties>",
      ),
      "word/document.xml": strToU8(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
          content +
          '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>',
      ),
    },
    { mtime: new Date(2000, 0, 1), level: 6 },
  );
}
