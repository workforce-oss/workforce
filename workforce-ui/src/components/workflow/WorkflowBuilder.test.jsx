import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import YAML from "yaml";
import { WorkflowBuilderComponent } from "workforce-ui-core";

test("edits and reorders steps, validates names, and hands a draft to the designer", () => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    const root = createRoot(host);
    const create = jest.fn();
    try {
        act(() => root.render(<WorkflowBuilderComponent onCreate={create} />));
        const change = (field, value) => act(() => {
            field.value = value;
            Simulate.change(field);
        });
        const inputs = () => Array.from(host.querySelectorAll("input"));
        // MUI multiline fields render a hidden sizing textarea alongside the editable one
        const areas = () => Array.from(host.querySelectorAll("textarea:not([aria-hidden])"));
        const button = (label) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);
        change(inputs()[0], "Weekly review");
        change(areas()[0], "Prepare a review");
        change(inputs()[1], "Draft");
        change(areas()[1], "Write a draft");
        act(() => button("Add step").click());
        change(inputs()[2], "Draft");
        change(areas()[2], "Check the facts");
        act(() => Simulate.submit(host.querySelector("form")));
        expect(host.querySelector("[role=alert]").textContent).toMatch(/distinct step name/);
        expect(create).not.toHaveBeenCalled();
        change(inputs()[2], "Check");
        act(() => host.querySelector('[aria-label="Move step 2 up"]').click());
        act(() => Simulate.submit(host.querySelector("form")));
        const [flow] = YAML.parse(create.mock.calls[0][0]).flows;
        expect(flow.tasks[0].subtasks).toEqual([{name: "Check"}, {name: "Draft"}]);
        expect(flow.tasks[1].variables.system_message_template).toBe("Check the facts");
    } finally {
        act(() => root.unmount());
    }
});
