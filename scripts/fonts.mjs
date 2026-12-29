// Only the explicit setup command may fetch fonts. A Pages build stays offline.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const faces = [
  ["Supreme", "Regular", "576e4a7cf7037e39e9cbdf688ccbca0b0087cbf58829fd3e2b35533da7657edc"],
  ["Chubbo", "Bold", "ce830675488dbe4f30865f3e284de0b222e743d005e2cf3d31cf874797c96851"],
];

const root = "public/fonts";

function checkBytes(file, bytes, digest) {
  if (createHash("sha256").update(bytes).digest("hex") !== digest)
    throw new Error(file + " changed. Review the official release and license before updating.");
}

function checkLocalPair() {
  // Next copies everything under public, including files the layout doesn't reference.
  const directory = lstatSync(root, {throwIfNoEntry:false});
  if (directory && !directory.isDirectory()) throw new Error("Expected a local public/fonts directory.");
  const entries = directory ? readdirSync(root, {withFileTypes:true}) : [];
  if (entries.length === 0) {
    console.log("Building with system fonts.");
    return;
  }
  for (const [family, weight, digest] of faces) {
    const file = family + "-" + weight + ".woff2";
    if (!entries.some(entry => entry.name === file && entry.isFile()))
      throw new Error("Supply both original webfonts or leave public/fonts empty.");
    checkBytes(file, readFileSync(join(root, file)), digest);
  }
  if (entries.length !== faces.length) throw new Error("Unexpected files in public/fonts. Check before publishing.");
  console.log("Checked the local Fontshare pair.");
}

function download() {
  console.log("Fetching original webfonts under https://www.fontshare.com/licenses/itf-ffl");
  const dir = mkdtempSync(join(tmpdir(), "aligator-fonts-"));
  try {
    const assets = faces.map(([family, weight, digest]) => {
      const file = family + "-" + weight + ".woff2";
      const url = "https://api.fontshare.com/v2/fonts/download/" + family.toLowerCase();
      const zip = join(dir, family + ".zip");
      execFileSync("curl", ["--proto", "=https", "-fsSL", "--max-time", "60", "-o", zip, url]);
      const bytes = execFileSync("unzip", ["-p", zip, family + "_Complete/Fonts/WEB/fonts/" + file]);
      checkBytes(file, bytes, digest);
      return {file, bytes};
    });
    mkdirSync(root, {recursive:true});
    for (const {file, bytes} of assets) writeFileSync(join(root, file), bytes);
    console.log("Font pair ready for the next build. Keep public/fonts out of Git.");
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
}

if (process.argv[2] === "--check") checkLocalPair();
else if (process.argv[2] === "--download") download();
else throw new Error("Choose --check or --download.");
