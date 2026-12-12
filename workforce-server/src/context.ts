import cors from "cors";
import dotenv from "dotenv";
import express, { Application, RequestHandler } from "express";
import { auth } from "express-oauth2-jwt-bearer";
import expressWs from "express-ws";
import { Transaction } from "sequelize";
import { ModelCtor, Sequelize } from "sequelize-typescript";
import { fileURLToPath } from "url";
import { BrokerManager, Configuration, EncryptionService, LocalIdentityDb, Logger, MapFactory, MetricsHandlers, SchemaManager, SubjectFactory, WorkforceClient, collectMetrics } from "workforce-core";
import { BaseComponent } from "./components/base.js";
import { ComponentFactory } from "./components/factory.js";
import { WorkforceComponent, workforceComponentTypes } from "./components/model.js";
import bcrypt from "bcryptjs";
import { join } from "path";

export class ServerContext {
    __dirname: string;

    componentNames: WorkforceComponent[];
    components: BaseComponent[];
    publicKeys: Map<WorkforceClient, string>;
    httpRoutes: Record<string, RequestHandler[]>;
    wsRoutes: Record<string, expressWs.WebsocketRequestHandler>;
    sequelize: Sequelize;
    server?: expressWs.WithWebsocketMethod & Application;
    logger: Logger = Logger.getInstance("workforce-server");
    models: ModelCtor[] = [];

    constructor(componentNames: WorkforceComponent[], rootDir?: string) {
        if (!rootDir) {
            this.__dirname = import.meta.dirname;
        } else {
            this.__dirname = rootDir;
        }
        dotenv.config({ path: `${this.__dirname}/../.env.${Configuration.NodeEnv}` });

        this.componentNames = componentNames;
        this.components = this.componentNames.flatMap((componentName) => {
            if (!workforceComponentTypes.includes(componentName as WorkforceComponent)) {
                throw new Error(`Invalid component name: ${componentName}`);
            }
            return ComponentFactory.createComponent(componentName as WorkforceComponent);
        });

        this.publicKeys = new Map();
        this.components.forEach((component) => {
            component.publicKeys().forEach((value, key) => {
                this.publicKeys.set(key, value);
            });
        });

        this.httpRoutes = {};
        this.components.forEach((component) => {
            this.httpRoutes = {
                ...this.httpRoutes, ...component.httpRoutes(auth({
                    issuerBaseURL: Configuration.OAuth2IssuerUri,
                    jwksUri: Configuration.OAuth2JwksUri ? Configuration.OAuth2JwksUri : undefined,
                    audience: [
                        Configuration.OAuth2Audience,
                        "workforce-cli",
                    ]
                }), cors())
            };
        });

        this.wsRoutes = {};
        this.components.forEach((component) => {
            this.wsRoutes = {
                ...this.wsRoutes, ...component.wsRoutes({
                    issuerBaseURL: Configuration.OAuth2IssuerUri,
                    jwksUri: Configuration.OAuth2JwksUri ? Configuration.OAuth2JwksUri : undefined,
                    audience: [
                        Configuration.OAuth2Audience,
                        "workforce-cli"
                    ]
                })
            };
        });

        const uniqueModels: ModelCtor[] = [];
        this.components.forEach((component) => {
            component.dbModels().forEach((model) => {
                if (!uniqueModels.some((uniqueModel) => uniqueModel.name === model.name)) {
                    uniqueModels.push(model);
                }
            });
        });

        console.log(uniqueModels);
        uniqueModels.reverse();

        const sqlite = Configuration.DbConnectionString.includes("sqlite");
        this.sequelize = new Sequelize(Configuration.DbConnectionString, {
            logging: false,
            transactionType: sqlite ? Transaction.TYPES.IMMEDIATE : Transaction.TYPES.DEFERRED,
            pool: {
                max: sqlite ? 1 : 20,
                min: sqlite ? 1 : 5,
                acquire: 30000,
                idle: 120000,
            },
            models: uniqueModels,
        });
    }

    async init(): Promise<void> {
        if (Configuration.EnvName === "e2e") {
            await this.sequelize.sync({ force: true });
        } else {
            await SchemaManager.upgrade(this.sequelize);
            await this.sequelize.sync({ });
        }

        await this.ensureLocalClient();

        if (!this.publicKeys.has("secret-service")) {
            this.publicKeys.set("secret-service", Configuration.SecretServicePublicKey);
        }

        console.log(this.publicKeys);

        await EncryptionService.init(Configuration.EncryptionPrivateKey, Configuration.EncryptionPublicKey, Configuration.EncryptionKeyPassword,
            this.publicKeys).catch((e) => {
                this.logger.error(`Error initializing encryption service: ${e}`);
                throw e;
            });

        const app = expressWs(express() as unknown as expressWs.Application).app as unknown as Application & expressWs.WithWebsocketMethod;

        if (Configuration.ExcelsiorBuildPath) {
            this.hostExcelsior(app, Configuration.ExcelsiorBuildPath);
        }

        for (const [key, value] of Object.entries(this.httpRoutes)) {
            this.logger.info(`Adding route: ${key}`);
            app.use(key, value);
        }

        for (const [key, value] of Object.entries(this.wsRoutes)) {
            this.logger.info(`Adding ws route: ${key}`);
            app.ws(key, value);
        }

        collectMetrics();

        app.use(
            "/metrics",
            cors(),
            MetricsHandlers
        );

        app.use("/health", (req, res) => {
            res.status(200).send("OK");
        });

        for (const component of this.components) {
            await component.init(app, this.wsRoutes);
        }

        process.on("SIGTERM", async () => {
            this.logger.info("Received SIGTERM. Shutting down.");
            SubjectFactory.completeAll();
            MapFactory.destroy();
            await this.sequelize.close();
            process.exit(0);
        });

        app.listen({ port: Configuration.Port, host: Configuration.BindHost || undefined }, () => {
            Logger.getInstance("WorkforceServer").info(`Workforce Server listening on port ${Configuration.Port}`);
        });

        this.server = app;
    }

    async ensureLocalClient(): Promise<boolean> {
        if (!Configuration.EnableLocalAuth) {
            return true;
        }
    
        const localOauth2ClientIdenity = await LocalIdentityDb.findOne({
            where: {
                username: Configuration.OAuth2ClientId
            }
        }).catch((err) => {
            this.logger.error(`Error finding local identity: ${err}`);
            return null;
        });
    
        if (!localOauth2ClientIdenity) {
            const passwordHash = await bcrypt.hash(Configuration.OAuth2ClientSecret, 12);
            const result = await LocalIdentityDb.create({
                username: Configuration.OAuth2ClientId,
                passwordHash 
            }).catch((err) => {
                this.logger.error(`Error creating local identity: ${err}`);
                return false;
            });
            if (!result) {
                return false;
            }
        }
    
        return true;
    }


    /*
     * Serves an Excelsior build and the API on the same public paths as the
     * local reverse proxy (/excelsior and /workforce-api), for single-machine
     * installs that run without one.
     */
    private hostExcelsior(app: Application, buildPath: string): void {
        this.logger.info(`Hosting Excelsior from ${buildPath}`);
        app.use((req, _res, next) => {
            if (req.url.startsWith("/workforce-api/")) {
                req.url = req.url.slice("/workforce-api".length);
            }
            next();
        });
        app.use("/excelsior", express.static(buildPath));
        app.get("/excelsior/*", (_req, res) => {
            res.sendFile(join(buildPath, "index.html"));
        });
        app.get("/", (_req, res) => {
            res.redirect("/excelsior/");
        });
    }
}