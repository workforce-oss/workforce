import { Stream } from "stream";
import { StorageEngine } from "multer";

export type StreamingEngineFileData = {
    path: string,
    originalName: string,
    stream: Stream,
    callback: (error: Error | null, info: { path: string, size: number }) => void
}

type HandleFileArgs = Parameters<StorageEngine["_handleFile"]>;
type RemoveFileArgs = Parameters<StorageEngine["_removeFile"]>;

export class MulterStreamingEngine implements StorageEngine {

    public _handleFile(req: HandleFileArgs[0], file: HandleFileArgs[1], cb: HandleFileArgs[2]) {
        // Headers are strings; report a size only when the client sent a valid one (including 0).
        const size = Number(req.headers['content-length']);
        if (Number.isFinite(size)) {
            cb(null, { size });
        } else {
            cb(null, {});
        }
    }

    public _removeFile(req: RemoveFileArgs[0], file: RemoveFileArgs[1], cb: RemoveFileArgs[2]) {
        cb(null);
    }
}
