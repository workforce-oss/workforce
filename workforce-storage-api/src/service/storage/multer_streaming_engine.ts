import type { StorageEngine } from "multer";

export type StreamingEngineFileData = {
    path: string;
    originalName: string;
    stream: import("node:stream").Stream;
    callback: (error: Error | null, info: { path: string; size: number }) => void;
};

export class MulterStreamingEngine implements StorageEngine {
    public _handleFile: StorageEngine["_handleFile"] = (req, file, callback) => {
        const size = Number(req.headers["content-length"]);
        callback(null, Number.isFinite(size) ? { size } : {});
    };

    public _removeFile: StorageEngine["_removeFile"] = (req, file, callback) => {
        callback(null);
    };
}
