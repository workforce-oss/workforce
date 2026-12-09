import { useEffect, useState } from "react";
import { WorkforceAPIClient } from "workforce-api-client";
import type { Form } from "workforce-core/model";
import { ChatFormComponent } from "workforce-ui-core";
import { alertClass, cardClass, mutedClass } from "../_layout/classes";

/**
 * A form opened from the inbox or an Excelsior link, submitted over REST.
 */
export const FormCardComponent = (props: { orgId: string, formId: string }) => {
    const { orgId, formId } = props;
    const [form, setForm] = useState<Form>();
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let cancelled = false;
        WorkforceAPIClient.FormAPI.get(formId, { orgId }).then((loaded) => {
            if (!cancelled) {
                setForm(loaded);
            }
        }).catch((e: Error) => {
            if (!cancelled) {
                setError(e.message);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [orgId, formId]);

    const submit = async (values: Record<string, string>, privateFields: string[]) => {
        if (busy || !form) {
            return;
        }
        setBusy(true);
        setError("");
        try {
            const saved = await WorkforceAPIClient.FormAPI.submit(form.id, values, privateFields, { orgId });
            setForm(saved);
        } catch {
            setError("Submission failed. Check the fields and try again.");
        } finally {
            setBusy(false);
        }
    };

    if (!form) {
        return (
            <section className={cardClass}>
                {error ? <p role="alert" className={alertClass}>{error}</p> : <p role="status">Loading form…</p>}
            </section>
        );
    }

    return (
        <section className={cardClass}>
            <small className={mutedClass}>Data entry · {form.status}</small>
            <ChatFormComponent
                form={form}
                submitting={busy}
                error={error}
                onSubmit={submit}
            />
        </section>
    );
};
