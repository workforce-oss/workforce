import fs from 'fs';
import { mkdir, readdir, rename, rm, stat, unlink } from 'fs/promises';
import path from 'path';
import { Readable, Stream, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { StorageClient } from './storage_client.js';
import { UploadResult } from '../../model/internal.js';
import { createHash, randomUUID } from 'crypto';

export class LocalStorageClient implements StorageClient {
  private basePath: string;

  constructor(basePath: string = "/tmp") {
    this.basePath = basePath;
  }

  // Every path segment comes from the request, so reject anything that could escape basePath.
  private location(orgId: string, repositoryId?: string, name?: string): string {
    const parts = [orgId];
    if (repositoryId !== undefined) {
      parts.push(repositoryId);
    }
    if (name !== undefined) {
      parts.push(...name.split('/'));
    }
    const invalid = parts.some((part) => {
      return !part || part === '.' || part === '..' || /[\\/\0]/.test(part);
    });
    if (invalid) {
      throw new Error('Invalid storage path.');
    }
    return path.join(this.basePath, ...parts);
  }

  async uploadFile(orgId: string, repositoryId: string, name: string, fileStream: Stream, size?: number): Promise<UploadResult> {
    const destination = this.location(orgId, repositoryId, name);
    await mkdir(path.dirname(destination), { recursive: true });

    // Write to a staging file and rename it into place, so a failed upload keeps the previous file.
    const staging = path.join(path.dirname(destination), `.upload-${randomUUID()}`);

    // this is a git hash
    const hash = createHash('sha1');
    if (size !== undefined) {
      hash.update(`blob ${size}\0`);
    }
    const digest = new Transform({
      transform(chunk, encoding, callback) {
        hash.update(chunk);
        callback(null, chunk);
      },
    });

    try {
      await pipeline(fileStream as Readable, digest, fs.createWriteStream(staging, { flags: 'wx' }));
      await rename(staging, destination);
      return {
        success: true,
        hash: hash.digest('hex'),
      };
    } finally {
      await rm(staging, { force: true });
    }
  }

  async deleteFile(orgId: string, repositoryId: string, name: string): Promise<boolean> {
    await unlink(this.location(orgId, repositoryId, name));
    return true;
  }

  async downloadFile(orgId: string, repositoryId: string, name: string): Promise<{stats: fs.Stats, stream: Stream}> {
    const location = this.location(orgId, repositoryId, name);
    const stats = await stat(location);
    const readStream = fs.createReadStream(location);
    return { stats: stats, stream: readStream };
  }

  async listRepositories(orgId: string): Promise<string[]> {
    return readdir(this.location(orgId));
  }

  async listFiles(orgId: string, repositoryId: string): Promise<string[]> {
    return readdir(this.location(orgId, repositoryId));
  }
}
