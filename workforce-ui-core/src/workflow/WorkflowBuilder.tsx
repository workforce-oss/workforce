import { ArrowDownward, ArrowUpward } from "@mui/icons-material";
import { Alert, Box, Button, IconButton, Paper, Stack, TextField, Typography } from "@mui/material";
import { FormEvent, useRef, useState } from "react";
import { FlowConfig } from "workforce-core/model";
import { buildWorkflow } from "workforce-core/workflow";
import YAML from "yaml";
import { uuidv4 } from "../util/util.js";

type WorkflowStep = {
    key: string;
    name: string;
    instruction: string;
};

const createEmptyStep = (): WorkflowStep => ({ key: uuidv4(), name: "", instruction: "" });

const downloadYaml = (yaml: string, flowName: string): string => {
    const fileName = `${flowName.replace(/[^\w.-]+/g, "-") || "workflow"}.yaml`;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([yaml], { type: "application/yaml" }));
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    return fileName;
};

export const WorkflowBuilderComponent = (props: {
    existingNames?: string[];
    onSaveDraft?: (flow: FlowConfig) => Promise<void>;
    onCreate?: (yaml: string) => void;
}) => {
    const { existingNames = [], onSaveDraft, onCreate } = props;
    const formRef = useRef<HTMLFormElement>(null);
    const [name, setName] = useState("");
    const [goal, setGoal] = useState("");
    const [steps, setSteps] = useState<WorkflowStep[]>(() => [createEmptyStep()]);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);

    const resetStatus = () => {
        setNotice("");
        setSaved(false);
    };

    const updateSteps = (nextSteps: WorkflowStep[]) => {
        resetStatus();
        setSteps(nextSteps);
    };

    const updateStep = (key: string, changes: Partial<WorkflowStep>) => {
        setSteps(steps.map((step) => (step.key === key ? { ...step, ...changes } : step)));
    };

    const moveStep = (index: number, delta: number) => {
        const nextSteps = steps.slice();
        [nextSteps[index], nextSteps[index + delta]] = [nextSteps[index + delta], nextSteps[index]];
        updateSteps(nextSteps);
    };

    const buildFlow = (): FlowConfig | undefined => {
        setError("");
        try {
            const flow = buildWorkflow({ name, description: goal, steps });
            if (existingNames.includes(flow.name)) {
                throw new Error("A workflow with this name already exists.");
            }
            return flow;
        } catch (err) {
            setError((err as Error).message);
            return undefined;
        }
    };

    const handleSaveDraft = async () => {
        if (saving || saved || !formRef.current?.reportValidity()) {
            return;
        }
        const flow = buildFlow();
        if (!flow) {
            return;
        }
        setSaving(true);
        try {
            await onSaveDraft(flow);
            setSaved(true);
            setNotice("Saved inactive workflow draft");
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setSaving(false);
        }
    };

    const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const flow = buildFlow();
        if (!flow) {
            return;
        }
        const yaml = YAML.stringify({ flows: [flow] });
        if (onCreate) {
            onCreate(yaml);
        } else {
            setNotice(`Downloaded ${downloadYaml(yaml, flow.name)}`);
        }
    };

    return (
        <Box
            component="form"
            ref={formRef}
            onSubmit={handleSubmit}
            onChange={resetStatus}
            sx={{ mx: "auto", maxWidth: 740, p: { xs: 2.5, sm: 5 } }}
        >
            <Typography variant="h4" component="h1" sx={{ fontWeight: 600 }}>
                Build a workflow
            </Typography>
            <Typography color="text.secondary" sx={{ mb: 2 }}>
                Define what arrives in chat, the steps a worker takes, and the result to return.
            </Typography>
            <TextField
                label="Workflow name"
                required
                fullWidth
                margin="normal"
                disabled={saving}
                value={name}
                placeholder="Weekly release brief"
                inputProps={{ maxLength: 255 }}
                onChange={(e) => setName(e.target.value)}
            />
            <TextField
                label="Goal"
                required
                fullWidth
                multiline
                minRows={2}
                margin="normal"
                disabled={saving}
                value={goal}
                placeholder="Turn release notes into a brief for the support team."
                inputProps={{ maxLength: 2048 }}
                onChange={(e) => setGoal(e.target.value)}
            />
            <Typography variant="h6" component="h2" sx={{ mt: 3, mb: 1 }}>
                Steps
            </Typography>
            <Stack component="ol" spacing={1.5} sx={{ listStyle: "none", m: 0, p: 0 }}>
                {steps.map((step, index) => (
                    <Paper component="li" variant="outlined" key={step.key} sx={{ px: 2.5, pt: 2, pb: 0.5 }}>
                        <Stack direction="row" alignItems="center" spacing={1}>
                            <Typography sx={{ fontWeight: 600, mr: "auto" }}>Step {index + 1}</Typography>
                            <IconButton
                                size="small"
                                aria-label={`Move step ${index + 1} up`}
                                disabled={saving || index === 0}
                                onClick={() => moveStep(index, -1)}
                            >
                                <ArrowUpward fontSize="small" />
                            </IconButton>
                            <IconButton
                                size="small"
                                aria-label={`Move step ${index + 1} down`}
                                disabled={saving || index === steps.length - 1}
                                onClick={() => moveStep(index, 1)}
                            >
                                <ArrowDownward fontSize="small" />
                            </IconButton>
                            <Button
                                size="small"
                                aria-label={`Remove step ${index + 1}`}
                                disabled={saving || steps.length === 1}
                                onClick={() => updateSteps(steps.filter((s) => s.key !== step.key))}
                            >
                                Remove
                            </Button>
                        </Stack>
                        <TextField
                            label="Step name"
                            required
                            fullWidth
                            margin="normal"
                            disabled={saving}
                            value={step.name}
                            placeholder="Extract changes"
                            inputProps={{ maxLength: 255 }}
                            onChange={(e) => updateStep(step.key, { name: e.target.value })}
                        />
                        <TextField
                            label="Instructions"
                            required
                            fullWidth
                            multiline
                            minRows={2}
                            margin="normal"
                            disabled={saving}
                            value={step.instruction}
                            placeholder="What should this step produce?"
                            inputProps={{ maxLength: 2048 }}
                            onChange={(e) => updateStep(step.key, { instruction: e.target.value })}
                        />
                    </Paper>
                ))}
            </Stack>
            <Button
                variant="outlined"
                sx={{ mt: 1.5 }}
                disabled={saving}
                onClick={() => updateSteps([...steps, createEmptyStep()])}
            >
                Add step
            </Button>
            {error && (
                <Alert severity="error" sx={{ mt: 2 }}>
                    {error}
                </Alert>
            )}
            <Stack
                direction="row"
                alignItems="center"
                flexWrap="wrap"
                spacing={1}
                sx={{ mt: 3, pt: 2, borderTop: 1, borderColor: "divider" }}
            >
                <Typography role="status" variant="body2" color="text.secondary" sx={{ mr: "auto" }}>
                    {notice || "Chat request → ordered steps → chat reply"}
                </Typography>
                {onSaveDraft && (
                    <Button variant="outlined" disabled={saving || saved} onClick={handleSaveDraft}>
                        {saving ? "Saving…" : "Save draft"}
                    </Button>
                )}
                <Button type="submit" variant="contained" disabled={saving}>
                    {onCreate ? "Open in designer" : "Download workflow"}
                </Button>
            </Stack>
        </Box>
    );
};
