import { execFile } from "child_process";
import { createHash } from "crypto";
import { mkdir, rm, stat, writeFile } from "fs/promises";
import { homedir } from "os";
import { dirname, join } from "path";
import { promisify } from "util";
import { RegistrationFile } from "./registration.js";

const executeFile = promisify(execFile);

export type ServicePlatform = "launchd" | "systemd";

// Runs a program and returns its output; replaced in tests.
export type Executor = (file: string, args: string[]) => Promise<string>;

export interface ServiceDefinition {
    platform: ServicePlatform;
    // launchd label or systemd unit name.
    name: string;
    // The plist or unit file.
    file: string;
    contents: string;
    log: string;
}

const defaultExecutor: Executor = async (file, args) => {
    const { stdout } = await executeFile(file, args);
    return stdout;
};

/**
 * Runs `workforce-agent start` as a background service of the signed-in
 * user: a launchd agent on macOS, a systemd user unit on Linux. It starts at
 * login and again after a crash. One service per registration file.
 */
export class AgentService {
    private readonly execute: Executor;
    private readonly platform: ServicePlatform | undefined;
    private readonly home: string;

    constructor(options: { execute?: Executor, platform?: ServicePlatform, home?: string } = {}) {
        this.execute = options.execute ?? defaultExecutor;
        this.platform = options.platform ?? AgentService.platform();
        this.home = options.home ?? homedir();
    }

    static platform(): ServicePlatform | undefined {
        if (process.platform === "darwin") {
            return "launchd";
        }
        if (process.platform === "linux") {
            return "systemd";
        }
        return undefined;
    }

    /**
     * The service for a registration file. The default registration's
     * service has a fixed name; another's is named after its path.
     */
    static define(platform: ServicePlatform, config: string, environment: { node: string, script: string, path: string, home: string }): ServiceDefinition {
        const suffix = config === RegistrationFile.path() ? "" : `-${createHash("sha256").update(config).digest("hex").slice(0, 8)}`;
        const log = join(dirname(config), "logs", `agent${suffix}.log`);
        const args = [environment.node, environment.script, "start", "--config", config];
        if (platform === "launchd") {
            const name = `dev.workforce.agent${suffix}`;
            return {
                platform,
                name,
                file: join(environment.home, "Library", "LaunchAgents", `${name}.plist`),
                log,
                contents: launchdPlist(name, args, environment, log),
            };
        }
        const name = `workforce-agent${suffix}.service`;
        return {
            platform,
            name,
            file: join(environment.home, ".config", "systemd", "user", name),
            log,
            contents: systemdUnit(args, environment, log),
        };
    }

    definition(config: string): ServiceDefinition {
        if (!this.platform) {
            throw new Error("Background services are supported on macOS and Linux. Run workforce-agent start in a terminal instead.");
        }
        return AgentService.define(this.platform, config, {
            node: process.execPath,
            script: process.argv[1],
            path: process.env.PATH ?? "/usr/bin:/bin",
            home: this.home,
        });
    }

    async installed(config: string): Promise<boolean> {
        if (!this.platform) {
            return false;
        }
        return stat(this.definition(config).file).then(() => true, () => false);
    }

    async install(config: string): Promise<ServiceDefinition> {
        await RegistrationFile.read(config);
        const service = this.definition(config);
        await mkdir(dirname(service.file), { recursive: true });
        await mkdir(dirname(service.log), { recursive: true, mode: 0o700 });
        if (await this.installed(config)) {
            await this.stop(service).catch(() => undefined);
        }
        await writeFile(service.file, service.contents, { mode: 0o644 });
        if (service.platform === "launchd") {
            await this.execute("launchctl", ["bootstrap", this.domain(), service.file]);
        } else {
            await this.execute("systemctl", ["--user", "daemon-reload"]);
            await this.execute("systemctl", ["--user", "enable", "--now", service.name]);
        }
        return service;
    }

    async uninstall(config: string): Promise<ServiceDefinition> {
        const service = this.definition(config);
        await this.stop(service).catch(() => undefined);
        await rm(service.file, { force: true });
        if (service.platform === "systemd") {
            await this.execute("systemctl", ["--user", "daemon-reload"]);
        }
        return service;
    }

    // Stops the running agent and starts it again, with whatever is installed now.
    async restart(config: string): Promise<ServiceDefinition> {
        const service = this.definition(config);
        if (!(await this.installed(config))) {
            throw new Error("No service is installed for this registration. Run workforce-agent service install.");
        }
        if (service.platform === "launchd") {
            await this.execute("launchctl", ["kickstart", "-k", `${this.domain()}/${service.name}`]);
        } else {
            await this.execute("systemctl", ["--user", "restart", service.name]);
        }
        return service;
    }

    async status(config: string): Promise<string> {
        const service = this.definition(config);
        if (!(await this.installed(config))) {
            return "not installed";
        }
        try {
            if (service.platform === "launchd") {
                const output = await this.execute("launchctl", ["print", `${this.domain()}/${service.name}`]);
                const state = /^\s*state = (.+)$/m.exec(output)?.[1] ?? "unknown";
                const pid = /^\s*pid = (\d+)$/m.exec(output)?.[1];
                return pid ? `${state} (pid ${pid})` : state;
            }
            return (await this.execute("systemctl", ["--user", "is-active", service.name])).trim();
        } catch {
            return "installed, not loaded";
        }
    }

    private async stop(service: ServiceDefinition): Promise<void> {
        if (service.platform === "launchd") {
            await this.execute("launchctl", ["bootout", `${this.domain()}/${service.name}`]);
        } else {
            await this.execute("systemctl", ["--user", "disable", "--now", service.name]);
        }
    }

    private domain(): string {
        return `gui/${process.getuid?.() ?? 0}`;
    }
}

function escapeXml(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function launchdPlist(label: string, args: string[], environment: { path: string, home: string }, log: string): string {
    const strings = (values: string[]) => values.map((value) => `        <string>${escapeXml(value)}</string>`).join("\n");
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${escapeXml(label)}</string>
    <key>ProgramArguments</key>
    <array>
${strings(args)}
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>${escapeXml(environment.path)}</string>
        <key>HOME</key>
        <string>${escapeXml(environment.home)}</string>
    </dict>
    <key>WorkingDirectory</key>
    <string>${escapeXml(environment.home)}</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ThrottleInterval</key>
    <integer>10</integer>
    <key>StandardOutPath</key>
    <string>${escapeXml(log)}</string>
    <key>StandardErrorPath</key>
    <string>${escapeXml(log)}</string>
</dict>
</plist>
`;
}

function systemdUnit(args: string[], environment: { path: string, home: string }, log: string): string {
    const quote = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
    return `[Unit]
Description=Workforce agent
After=network-online.target

[Service]
ExecStart=${args.map(quote).join(" ")}
Environment=${quote(`PATH=${environment.path}`)}
WorkingDirectory=${environment.home}
Restart=always
RestartSec=10
StandardOutput=append:${log}
StandardError=append:${log}

[Install]
WantedBy=default.target
`;
}
