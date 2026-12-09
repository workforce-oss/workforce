import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const destinationRoot = path.join(projectRoot, "public", "excalidraw-assets");
const excalidrawRoot = path.join(projectRoot, "..", "node_modules", "@excalidraw", "excalidraw");

const candidateSources = [
    path.join(excalidrawRoot, "dist", "prod"),
    path.join(excalidrawRoot, "dist", "excalidraw-assets"),
    path.join(excalidrawRoot, "dist", "prod", "fonts"),
];

const bundleDirectoriesToPatch = [
    path.join(excalidrawRoot, "dist", "prod"),
    path.join(excalidrawRoot, "dist", "dev"),
];

const roughImportPattern = /roughjs\/bin\/(rough|generator|math)(?:\.js)*/g;

async function exists(targetPath) {
    try {
        await stat(targetPath);
        return true;
    } catch {
        return false;
    }
}

async function main() {
    await patchInstalledExcalidraw();
    const sourceRoot = await findSourceRoot();
    await rm(destinationRoot, { recursive: true, force: true });
    await mkdir(path.dirname(destinationRoot), { recursive: true });
    await cp(sourceRoot, destinationRoot, { recursive: true });
    console.log(`[sync-excalidraw-assets] synced from ${path.relative(projectRoot, sourceRoot)}`);
}

async function findSourceRoot() {
    for (const candidate of candidateSources) {
        if (await exists(candidate)) {
            return candidate;
        }
    }
    throw new Error(
        `Could not find Excalidraw assets. Checked: ${candidateSources
            .map((candidate) => path.relative(projectRoot, candidate))
            .join(", ")}`,
    );
}

async function patchInstalledExcalidraw() {
    for (const directory of bundleDirectoriesToPatch) {
        if (!(await exists(directory))) {
            continue;
        }
        const targetFiles = await findJavaScriptFiles(directory);
        for (const targetFile of targetFiles) {
            const original = await readFile(targetFile, "utf8");
            const patched = original.replace(roughImportPattern, (_match, moduleName) => `roughjs/bin/${moduleName}.js`);
            if (patched !== original) {
                await writeFile(targetFile, patched, "utf8");
            }
        }
    }
}

async function findJavaScriptFiles(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            files.push(...await findJavaScriptFiles(fullPath));
            continue;
        }
        if (entry.isFile() && entry.name.endsWith(".js")) {
            files.push(fullPath);
        }
    }
    return files;
}

main().catch((error) => {
    console.error("[sync-excalidraw-assets] failed", error);
    process.exit(1);
});
