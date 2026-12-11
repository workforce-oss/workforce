// Runs the personal engine as a background service of the signed-in user: a
// launchd agent (dev.workforce.engine) on macOS, a systemd user unit on Linux.
// It runs ~/.workforce/personal/releases/current, which deploy-personal.mjs
// builds, starts at login and again after a crash.
//
//   node workforce-server/scripts/personal-service.mjs install|uninstall|restart|status
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const executeFile = promisify(execFile);

export const personalDirectory = join(homedir(), ".workforce", "personal");
export const releasesDirectory = join(personalDirectory, "releases");
export const currentRelease = join(releasesDirectory, "current");
export const engineLog = join(personalDirectory, "engine.log");

const label = "dev.workforce.engine";
const unit = "workforce-engine.service";

const escapeXml = (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const quote = (value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;

/**
 * The engine's service. Its program is the current release's personal.mjs:
 * Node resolves the link when the engine starts, so a running engine keeps
 * its release while the link moves.
 */
export class EngineService {
    constructor() {
        this.platform = process.platform === "darwin" ? "launchd" : process.platform === "linux" ? "systemd" : undefined;
        if (!this.platform) {
            throw new Error("The engine service runs on macOS and Linux. Run npm run start:personal -w workforce-server instead.");
        }
        this.args = [process.execPath, join(currentRelease, "workforce-server", "scripts", "personal.mjs")];
        this.file = this.platform === "launchd"
            ? join(homedir(), "Library", "LaunchAgents", `${label}.plist`)
            : join(homedir(), ".config", "systemd", "user", unit);
    }

    async installed() {
        return access(this.file).then(() => true, () => false);
    }

    async install() {
        await access(join(currentRelease, "workforce-server", "scripts", "personal.mjs")).catch(() => {
            throw new Error(`There's no release in ${currentRelease} yet. Run deploy-personal.mjs first.`);
        });
        if (await this.installed()) {
            await this.stop().catch(() => undefined);
        }
        await mkdir(join(this.file, ".."), { recursive: true });
        await writeFile(this.file, this.contents(), { mode: 0o644 });
        if (this.platform === "launchd") {
            await executeFile("launchctl", ["bootstrap", this.domain(), this.file]);
        } else {
            await executeFile("systemctl", ["--user", "daemon-reload"]);
            await executeFile("systemctl", ["--user", "enable", "--now", unit]);
        }
    }

    async uninstall() {
        await this.stop().catch(() => undefined);
        await rm(this.file, { force: true });
        if (this.platform === "systemd") {
            await executeFile("systemctl", ["--user", "daemon-reload"]);
        }
    }

    // Stops the engine and starts it again from the current release.
    async restart() {
        if (!(await this.installed())) {
            throw new Error("The engine service isn't installed. Run personal-service.mjs install.");
        }
        if (this.platform === "launchd") {
            await executeFile("launchctl", ["kickstart", "-k", `${this.domain()}/${label}`]);
        } else {
            await executeFile("systemctl", ["--user", "restart", unit]);
        }
    }

    // The running engine's process id, if it runs.
    async pid() {
        try {
            if (this.platform === "launchd") {
                const { stdout } = await executeFile("launchctl", ["print", `${this.domain()}/${label}`]);
                return /^\s*pid = (\d+)$/m.exec(stdout)?.[1];
            }
            const { stdout } = await executeFile("systemctl", ["--user", "show", "-p", "MainPID", "--value", unit]);
            return stdout.trim() && stdout.trim() !== "0" ? stdout.trim() : undefined;
        } catch {
            return undefined;
        }
    }

    async status() {
        if (!(await this.installed())) {
            return "not installed";
        }
        const pid = await this.pid();
        let release = "none";
        try {
            release = realpathSync(currentRelease);
        } catch {
            // No release yet.
        }
        return `${pid ? `running (pid ${pid})` : "not running"} · release ${release} · log ${engineLog}`;
    }

    async stop() {
        if (this.platform === "launchd") {
            await executeFile("launchctl", ["bootout", `${this.domain()}/${label}`]);
        } else {
            await executeFile("systemctl", ["--user", "disable", "--now", unit]);
        }
    }

    domain() {
        return `gui/${process.getuid()}`;
    }

    contents() {
        const path = process.env.PATH ?? "/usr/bin:/bin";
        if (this.platform === "systemd") {
            return `[Unit]
Description=Workforce personal engine
After=network-online.target

[Service]
ExecStart=${this.args.map(quote).join(" ")}
Environment=${quote(`PATH=${path}`)}
WorkingDirectory=${personalDirectory}
Restart=always
RestartSec=10
StandardOutput=append:${engineLog}
StandardError=append:${engineLog}

[Install]
WantedBy=default.target
`;
        }
        const strings = this.args.map((value) => `        <string>${escapeXml(value)}</string>`).join("\n");
        return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${label}</string>
    <key>ProgramArguments</key>
    <array>
${strings}
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>${escapeXml(path)}</string>
        <key>HOME</key>
        <string>${escapeXml(homedir())}</string>
    </dict>
    <key>WorkingDirectory</key>
    <string>${escapeXml(personalDirectory)}</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ThrottleInterval</key>
    <integer>10</integer>
    <key>StandardOutPath</key>
    <string>${escapeXml(engineLog)}</string>
    <key>StandardErrorPath</key>
    <string>${escapeXml(engineLog)}</string>
</dict>
</plist>
`;
    }
}

const invoked = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
    const command = process.argv[2];
    const service = new EngineService();
    try {
        if (command === "install") {
            await service.install();
            console.log(`Installed and started the engine service. Log: ${engineLog}`);
        } else if (command === "uninstall") {
            await service.uninstall();
            console.log("Removed the engine service. Its releases and data stay in ~/.workforce/personal.");
        } else if (command === "restart") {
            await service.restart();
            console.log("Restarted the engine.");
        } else if (command === "status") {
            console.log(await service.status());
        } else {
            console.error("Usage: personal-service.mjs install|uninstall|restart|status");
            process.exitCode = 2;
        }
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
