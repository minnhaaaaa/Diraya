// Fills in the manifest and writes the app package that Teams accepts for upload.
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const guid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const template = await readFile(here("manifest.json"), "utf8");
const filled = template.replace(/\$\{([A-Z_]+)\}/g, (_, name: string) => {
  const value = process.env[name] ?? "";
  if (name.endsWith("_ID") ? !guid.test(value) : !/^https:\/\/[^\s"\\]+$/.test(value))
    throw new Error(`Set ${name} to a valid ${name.endsWith("_ID") ? "GUID" : "https URL"}`);
  return value;
});
JSON.parse(filled);

const out = here("../dist/");
await mkdir(out, { recursive: true });
await writeFile(out + "manifest.json", filled);
for (const icon of ["color.png", "outline.png"]) await copyFile(here(icon), out + icon);
await rm(out + "diraya.zip", { force: true });
execFileSync("zip", ["-q", "-X", "diraya.zip", "manifest.json", "color.png", "outline.png"], { cwd: out });
console.log("Wrote " + out + "diraya.zip");
