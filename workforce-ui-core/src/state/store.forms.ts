import { create } from "zustand";
import type { NativeChannelFormEvent } from "workforce-core/model";
import { ChatForm } from "../model/form.js";

export type ChatFormStatus = {
	submitting: boolean;
	error?: string;
	// The form as the server returned it after a submission.
	form?: ChatForm;
};

export type ChatFormState = {
	forms: Record<string, ChatFormStatus>;

	startSubmit: (formId: string) => void;
	failSubmit: (formId: string, error: string) => void;
	applyFormEvent: (event: NativeChannelFormEvent) => void;
	clearForms: () => void;
};

/**
 * Tracks the forms a person answers in a conversation: whether a submission
 * is in flight, the server's error, and the submitted form.
 */
export const chatFormStore = create<ChatFormState>()(
	(set, get: () => ChatFormState) => ({
		forms: {},
		startSubmit: (formId: string) => {
			const current = get().forms[formId];
			set({
				forms: {
					...get().forms,
					[formId]: {
						...current,
						submitting: true,
						error: undefined,
					},
				},
			});
		},
		failSubmit: (formId: string, error: string) => {
			const current = get().forms[formId];
			set({
				forms: {
					...get().forms,
					[formId]: {
						...current,
						submitting: false,
						error,
					},
				},
			});
		},
		applyFormEvent: (event: NativeChannelFormEvent) => {
			if (event.type === "form-error") {
				get().failSubmit(event.formId, event.message || "The form could not be submitted.");
				return;
			}
			const current = get().forms[event.formId];
			set({
				forms: {
					...get().forms,
					[event.formId]: {
						...current,
						submitting: false,
						error: undefined,
						form: event.form,
					},
				},
			});
		},
		clearForms: () => {
			set({ forms: {} });
		},
	})
);
