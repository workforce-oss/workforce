import test from "node:test";
import assert from "node:assert/strict";
import { chatFormFromToolCalls, isFormEvent, isPrivateAnswer } from "../dist/model/form.js";
import { chatFormStore } from "../dist/state/store.forms.js";

const form = {
    id: "form-1",
    title: "Account",
    status: "open",
    fields: [
        { key: "project", label: "Project", type: "text", required: true },
        { key: "token", label: "Token", type: "secret", required: true },
    ],
};

test("finds the form in a message's tool calls", () => {
    const toolCalls = [
        { name: "other", arguments: {} },
        { name: "request_form", arguments: {}, humanState: { type: "workforce-form", name: "Account", data: { form } } },
    ];
    assert.equal(chatFormFromToolCalls(toolCalls)?.id, "form-1");
    assert.equal(chatFormFromToolCalls([{ name: "x", arguments: {}, humanState: { type: "workforce-workflow" } }]), undefined);
    assert.equal(chatFormFromToolCalls(undefined), undefined);
});

test("tells form events from chat messages", () => {
    assert.ok(isFormEvent({ type: "form-submitted", formId: "form-1", form }));
    assert.ok(isFormEvent({ type: "form-error", formId: "form-1", message: "Nope" }));
    assert.ok(!isFormEvent({ messageId: "m", senderId: "s", text: "hello" }));
    assert.ok(!isFormEvent(undefined));
});

test("treats secret fields and references as private answers", () => {
    const submitted = { ...form, status: "submitted", answers: { project: "{{secret:abc}}", token: "{{secret:def}}" }, secretFields: ["token"] };
    assert.ok(isPrivateAnswer(submitted, "token"));
    assert.ok(isPrivateAnswer(submitted, "project"));
    assert.ok(!isPrivateAnswer({ ...submitted, answers: { project: "Example" } }, "project"));
});

test("tracks a submission until the server answers", () => {
    const state = () => chatFormStore.getState();
    state().clearForms();
    state().startSubmit("form-1");
    assert.equal(state().forms["form-1"].submitting, true);
    state().applyFormEvent({ type: "form-error", formId: "form-1", message: "Invalid" });
    assert.deepEqual(state().forms["form-1"], { submitting: false, error: "Invalid" });
    state().startSubmit("form-1");
    state().applyFormEvent({ type: "form-submitted", formId: "form-1", form: { ...form, status: "submitted" } });
    assert.equal(state().forms["form-1"].submitting, false);
    assert.equal(state().forms["form-1"].form.status, "submitted");
    state().clearForms();
});
