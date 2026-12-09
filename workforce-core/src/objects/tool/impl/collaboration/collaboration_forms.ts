import { boundedText } from "../../../../util/util.js";
import { ChannelBroker } from "../../../channel/broker.js";
import { SecretReferenceHelper } from "../../../credential/secret_reference_helper.js";
import { FormDb } from "../../db.form.js";
import { Form, FormField, formFieldTypes } from "../../model.js";

const MAX_FIELDS = 32;
const MAX_OPTIONS = 50;
const MAX_LABEL_LENGTH = 160;
const MAX_VALUE_LENGTH = 16384;

export type FormSubmissionResult =
    | { form: Form }
    | { status: 400 | 404 | 409; message: string };

/**
 * Forms a worker sends into a conversation with the collaboration tool.
 * People answer them inline in chat, or in Excelsior for Slack and Discord channels.
 */
export class CollaborationForms {
    /**
     * Validates a form definition from a worker's tool call.
     * Throws an Error with a message the worker can act on.
     */
    static parseDefinition(title: unknown, fields: unknown): { title: string; fields: FormField[] } {
        const parsedTitle = boundedText(title, MAX_LABEL_LENGTH);
        if (!parsedTitle) {
            throw new Error(`Give the form a title of up to ${MAX_LABEL_LENGTH} characters.`);
        }
        if (!Array.isArray(fields) || fields.length === 0 || fields.length > MAX_FIELDS) {
            throw new Error(`Use 1 to ${MAX_FIELDS} form fields.`);
        }
        const keys = new Set<string>();
        const parsedFields = fields.map((field: Partial<FormField> | undefined): FormField => {
            const key = boundedText(field?.key, 48);
            if (!key || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key) || key in Object.prototype || keys.has(key)) {
                throw new Error(`Use a distinct field key that starts with a letter: ${String(field?.key)}`);
            }
            keys.add(key);
            const label = boundedText(field?.label, MAX_LABEL_LENGTH);
            if (!label) {
                throw new Error(`Give field ${key} a label of up to ${MAX_LABEL_LENGTH} characters.`);
            }
            const type = field?.type;
            if (!type || !formFieldTypes.includes(type)) {
                throw new Error(`Field ${key} must be one of: ${formFieldTypes.join(", ")}.`);
            }
            const parsed: FormField = {
                key,
                label,
                type,
                required: field?.required === true,
            };
            if (parsed.type === "select") {
                const options = Array.isArray(field?.options) ? field.options.map((option) => boundedText(option, MAX_LABEL_LENGTH)) : [];
                if (options.length === 0 || options.length > MAX_OPTIONS || options.some((option) => !option)) {
                    throw new Error(`Give select field ${key} 1 to ${MAX_OPTIONS} options.`);
                }
                parsed.options = options as string[];
            }
            return parsed;
        });
        return {
            title: parsedTitle,
            fields: parsedFields,
        };
    }

    /**
     * Records the answers to an open form and lets the task that asked for it
     * continue. Secret fields, fields the person marks private, and any answer
     * that repeats a private value go to the secret manager; the form keeps a
     * {{secret:<id>}} reference in their place.
     */
    static async submit(args: {
        orgId: string;
        formId: string;
        values: unknown;
        privateFields: unknown;
        userId: string;
        channelId?: string;
    }): Promise<FormSubmissionResult> {
        const { orgId, formId, values, privateFields, userId, channelId } = args;
        if (!values || typeof values !== "object" || Array.isArray(values) || !Array.isArray(privateFields)) {
            return { status: 400, message: "Invalid submission" };
        }
        const result = await FormDb.sequelize!.transaction(async (transaction): Promise<FormSubmissionResult> => {
            const db = await FormDb.findOne({
                where: {
                    id: formId,
                    orgId,
                    ...(channelId ? { channelId } : {}),
                },
                transaction,
                lock: transaction.LOCK.UPDATE,
            });
            if (!db) {
                return { status: 404, message: "Not Found" };
            }
            if (db.status !== "open") {
                return { status: 409, message: "This form has already been submitted" };
            }
            const form = db.toModel();
            const answers = this.validate(form, values as Record<string, unknown>, privateFields as unknown[]);
            if ("status" in answers) {
                return answers;
            }

            const references: Record<string, string> = {};
            for (const key of answers.private) {
                const field = form.fields.find((candidate) => candidate.key === key)!;
                references[key] = await SecretReferenceHelper.instance.store({
                    orgId,
                    flowId: form.flowId,
                    label: `${form.title}: ${field.label}`,
                    value: answers.values[key],
                    formId,
                    transaction,
                });
            }
            form.answers = {
                ...answers.values,
                ...references,
            };
            form.secretFields = Object.keys(references);
            form.status = "submitted";
            form.submittedBy = userId;
            db.loadModel(form);
            await db.save({ transaction });
            return { form: db.toModel() };
        });

        if ("form" in result) {
            const form = result.form;
            // The worker that asked for the form continues with the answers.
            await ChannelBroker.publishInboxEvent({
                type: "notify",
                channelId: form.channelId,
                taskExecutionId: form.taskExecutionId,
                threadId: form.threadId,
                senderId: userId,
                messageId: form.id,
                text: JSON.stringify({
                    formId: form.id,
                    title: form.title,
                    answers: form.answers,
                    secretFields: form.secretFields,
                }),
            });
        }
        return result;
    }

    /*
     * Checks the answers against the form's fields. Returns the non-empty
     * answers and the keys of those that must be kept private.
     */
    private static validate(form: Form, input: Record<string, unknown>, privateFields: unknown[]):
        { values: Record<string, string>; private: string[] } | { status: 400; message: string } {
        const known = new Set(form.fields.map((field) => field.key));
        const requested = [...Object.keys(input), ...privateFields];
        if (requested.some((key) => typeof key !== "string" || !known.has(key))) {
            return { status: 400, message: "Unknown form field" };
        }

        const values: Record<string, string> = {};
        const secret = new Set<string>();
        for (const field of form.fields) {
            const value = input[field.key] ?? "";
            if (typeof value !== "string" || value.length > MAX_VALUE_LENGTH || (field.required && !value.trim())) {
                return { status: 400, message: "Check required fields and value lengths" };
            }
            if (!value) {
                continue;
            }
            if (field.type === "select" && !field.options?.includes(value)) {
                return { status: 400, message: `Choose one of the options for ${field.label}` };
            }
            if (field.type === "number" && !Number.isFinite(Number(value))) {
                return { status: 400, message: `Enter a number for ${field.label}` };
            }
            values[field.key] = value;
            if (field.type === "secret" || privateFields.includes(field.key)) {
                secret.add(field.key);
            }
        }
        // An answer that repeats a private value would reveal it.
        const privateValues = [...secret].map((key) => values[key]);
        for (const [key, value] of Object.entries(values)) {
            if (!secret.has(key) && privateValues.some((privateValue) => value.includes(privateValue))) {
                secret.add(key);
            }
        }
        return { values, private: [...secret] };
    }
}
