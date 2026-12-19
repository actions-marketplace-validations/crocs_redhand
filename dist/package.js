import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
function findPackageRoot() {
    let dir = path.dirname(fileURLToPath(import.meta.url));
    while (!fs.existsSync(path.join(dir, "package.json"))) {
        const parent = path.dirname(dir);
        if (parent === dir)
            throw new Error("Could not find Redhand's package.json");
        dir = parent;
    }
    return dir;
}
export const packageRoot = findPackageRoot();
export const version = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8")).version;
