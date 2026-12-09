import { createReadStream, createWriteStream, type Stats } from "node:fs";
import { mkdir, readdir, rename, rm, stat, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { Readable, Transform, type Stream } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { StorageClient } from "./storage_client.js";
import type { UploadResult } from "../../model/internal.js";

export class LocalStorageClient implements StorageClient {
    constructor(private readonly basePath = "/tmp") {}

    private location(orgId: string, repositoryId?: string, name?: string): string {
        const parts = [orgId];
        if (repositoryId !== undefined) parts.push(repositoryId);
        if (name !== undefined) parts.push(...name.split("/"));
        if (parts.some(part => !part || part === "." || part === ".." || /[\\/\\\\\0]/.test(part))) {
            throw new Error("Invalid storage path.");
        }
        return join(this.basePath, ...parts);
    }

    async uploadFile(orgId: string, repositoryId: string, name: string, fileStream: Stream, size?: number): Promise<UploadResult> {
        const destination = this.location(orgId, repositoryId, name);
        await mkdir(dirname(destination), { recursive: true });
        const staging = join(dirname(destination), `.upload-${randomUUID()}`);
        const hash = createHash("sha1");
        if (size !== undefined) hash.update(`blob ${size}\0`);
        const digest = new Transform({ transform(chunk, _encoding, callback) {
            hash.update(chunk);
            callback(null, chunk);
        } });
        try {
            await pipeline(fileStream as Readable, digest, createWriteStream(staging, { flags: "wx" }));
            await rename(staging, destination);
            return { success: true, hash: hash.digest("hex") };
        } finally {
            await rm(staging, { force: true });
        }
    }

    async deleteFile(orgId: string, repositoryId: string, name: string): Promise<boolean> {
        await unlink(this.location(orgId, repositoryId, name));
        return true;
    }

    async downloadFile(orgId: string, repositoryId: string, name: string): Promise<{stats: Stats; stream: Stream}> {
        const location = this.location(orgId, repositoryId, name);
        const stats = await stat(location);
        return { stats, stream: createReadStream(location) };
    }

    listRepositories(orgId: string): Promise<string[]> {
        return readdir(this.location(orgId));
    }

    listFiles(orgId: string, repositoryId: string): Promise<string[]> {
        return readdir(this.location(orgId, repositoryId));
    }
}
