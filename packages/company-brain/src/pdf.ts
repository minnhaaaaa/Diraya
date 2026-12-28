import { execFile } from "node:child_process";

export const MAX_BYTES = 32 * 1024 * 1024;

export async function checkPdfTools() {
  await run("pdftotext", ["-v"], new Uint8Array());
  await run("pdftoppm", ["-v"], new Uint8Array());
  const languages = (await run("tesseract", ["--list-langs"], new Uint8Array())).toString().split(/\r?\n/);
  if (!["ara", "eng"].every((lang) => languages.includes(lang)))
    throw new Error("Tesseract requires ara and eng");
}

function run(command: string, args: string[], input: Uint8Array) {
  return new Promise<Buffer>((resolve, reject) => {
    // Never echo a subprocess error containing document data. Run in an isolated worker.
    const child = execFile(
      command,
      args,
      {
        encoding: "buffer",
        timeout: 30_000,
        maxBuffer: MAX_BYTES,
        env: { PATH: process.env.PATH, TESSDATA_PREFIX: process.env.TESSDATA_PREFIX, OMP_THREAD_LIMIT: "1" },
      },
      (error, stdout) => {
        if (error) reject(new Error(`${command} failed`));
        else resolve(stdout);
      },
    );
    child.stdin!.on("error", () => reject(new Error("Could not stream PDF data")));
    child.stdin!.end(input);
  });
}

export async function extractPages(pdf: Uint8Array) {
  if (pdf.byteLength > MAX_BYTES || Buffer.from(pdf.subarray(0, 5)).toString() !== "%PDF-") {
    throw new Error("Unsupported PDF");
  }
  const result = await run("pdftotext", ["-enc", "UTF-8", "-", "-"], pdf);
  const pages = result.toString().split("\f");
  if (!pages.at(-1)?.trim()) pages.pop();
  if (pages.length > 300) throw new Error("PDF page limit exceeded");
  for (const [index, text] of pages.entries()) {
    if (/[\p{L}\p{N}]/u.test(text)) continue;
    const page = String(index + 1);
    const png = await run(
      "pdftoppm",
      ["-f", page, "-l", page, "-singlefile", "-scale-to", "2200", "-png", "-"],
      pdf,
    );
    pages[index] = (await run("tesseract", ["stdin", "stdout", "-l", "ara+eng"], png)).toString();
  }
  return pages;
}
