import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The file at the root of this package, or of the action, that pins the images. */
export const MANIFEST = "images.json";

/** The directory of this package, or of the action, holding the pinned images, the image's build context and the page's assets. */
export function packageRoot(from = path.dirname(fileURLToPath(import.meta.url))): string {
  for (let directory = from; ; directory = path.dirname(directory)) {
    if (existsSync(path.join(directory, MANIFEST))) return directory;
    if (directory === path.dirname(directory)) throw new Error(`no ${MANIFEST} above ${from}`);
  }
}

/** Every file under `directory`, relative to it with forward slashes, sorted. */
export function filesUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

/** A hash of each of `files` under `root`, with its path, or with the content `contentOf` gives. */
export function filesHash(root: string, files: string[], contentOf: (file: string) => string | Buffer = (file) => readFileSync(path.join(root, file))): string {
  const hash = createHash("sha256");
  for (const file of files) hash.update(file).update("\0").update(contentOf(file)).update("\0");
  return hash.digest("hex");
}
