import { Alert, Box, Button, Checkbox, FormControlLabel, Stack, TextField, Typography } from "@mui/material";
import { FormEvent, useEffect, useState } from "react";
import type { FormField } from "workforce-core/model";
import { ChatForm, isPrivateAnswer } from "../model/form.js";

// Inputs follow the surrounding text colour so the form fits light and dark chats.
const inputSx = {
	"& .MuiInputBase-root": {
		color: "inherit",
	},
	"& .MuiInputLabel-root": {
		color: "inherit",
		opacity: 0.8,
	},
	"& .MuiOutlinedInput-notchedOutline": {
		borderColor: "currentColor",
		opacity: 0.35,
	},
	"& .MuiFormHelperText-root": {
		color: "inherit",
		opacity: 0.7,
	},
	"& .MuiFormHelperText-root.Mui-error": {
		color: "error.main",
		opacity: 1,
	},
	"& select option": {
		color: "#0f172a",
	},
};

const fieldError = (field: FormField, value: string): string | undefined => {
	const trimmed = value.trim();
	if (field.required && !trimmed) {
		return "Required";
	}
	if (field.type === "number" && trimmed && !Number.isFinite(Number(trimmed))) {
		return "Enter a number";
	}
	if (field.type === "select" && trimmed && !field.options?.includes(value)) {
		return "Choose one of the options";
	}
	return undefined;
};

const FieldInputComponent = (props: {
	field: FormField,
	value: string,
	error?: string,
	disabled: boolean,
	onChange: (value: string) => void,
}) => {
	const { field, value, error, disabled, onChange } = props;
	const secret = field.type === "secret";
	const helperText = error ?? (secret ? "Stored as a secret. The worker never sees this value." : undefined);
	const common = {
		name: "value-" + field.key,
		label: field.label,
		value,
		required: field.required,
		disabled,
		error: !!error,
		helperText,
		fullWidth: true,
		size: "small" as const,
		sx: inputSx,
		onChange: (event: { target: { value: string } }) => onChange(event.target.value),
	};

	if (field.type === "select") {
		return (
			<TextField
				{...common}
				select
				SelectProps={{ native: true }}
				InputLabelProps={{ shrink: true }}
			>
				<option value="">Choose…</option>
				{field.options?.map((option) => (
					<option key={option} value={option}>{option}</option>
				))}
			</TextField>
		);
	}

	return (
		<TextField
			{...common}
			type={secret ? "password" : field.type === "number" ? "number" : "text"}
			autoComplete={secret ? "new-password" : "off"}
			inputProps={{
				maxLength: 16384,
				step: field.type === "number" ? "any" : undefined,
			}}
		/>
	);
};

const SubmittedFormComponent = (props: { form: ChatForm }) => {
	const { form } = props;
	const answer = (field: FormField): string => {
		// Private answers hold a secret reference, never the value: don't show it.
		if (field.type === "secret" || isPrivateAnswer(form, field.key)) {
			return "Stored as a secret";
		}
		return form.answers?.[field.key] || "—";
	};

	return (
		<Box component="dl" sx={{ m: 0 }}>
			{form.fields.map((field) => (
				<Box key={field.key} sx={{ mb: 1 }}>
					<Typography component="dt" variant="body2" sx={{ fontWeight: 600 }}>
						{field.label}
					</Typography>
					<Typography component="dd" variant="body2" sx={{ m: 0, opacity: isPrivateAnswer(form, field.key) || field.type === "secret" ? 0.7 : 1 }}>
						{answer(field)}
					</Typography>
				</Box>
			))}
		</Box>
	);
};

/**
 * A form a worker sent into a conversation. Secret fields, and fields the
 * person keeps private, are stored by the server as secrets; the worker gets
 * references to them.
 */
export const ChatFormComponent = (props: {
	form: ChatForm,
	disabled?: boolean,
	submitting?: boolean,
	error?: string,
	onSubmit: (values: Record<string, string>, privateFields: string[]) => void,
}) => {
	const { form, disabled, submitting, error, onSubmit } = props;
	const [values, setValues] = useState<Record<string, string>>({});
	const [privateKeys, setPrivateKeys] = useState<string[]>([]);
	const [errors, setErrors] = useState<Record<string, string>>({});
	const locked = !!disabled || !!submitting;
	const submitted = form.status === "submitted";

	// Drop the typed values once the server has them.
	useEffect(() => {
		if (submitted) {
			setValues({});
		}
	}, [submitted]);

	const setValue = (key: string, value: string) => {
		setValues((current) => ({ ...current, [key]: value }));
		setErrors((current) => {
			const { [key]: _removed, ...rest } = current;
			return rest;
		});
	};

	const togglePrivate = (key: string, checked: boolean) => {
		setPrivateKeys((current) => {
			const others = current.filter((candidate) => candidate !== key);
			return checked ? [...others, key] : others;
		});
	};

	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (locked) {
			return;
		}
		const found: Record<string, string> = {};
		for (const field of form.fields) {
			const message = fieldError(field, values[field.key] ?? "");
			if (message) {
				found[field.key] = message;
			}
		}
		setErrors(found);
		if (Object.keys(found).length > 0) {
			return;
		}

		const answers: Record<string, string> = {};
		const privateFields: string[] = [];
		for (const field of form.fields) {
			answers[field.key] = values[field.key] ?? "";
			if (field.type === "secret" || privateKeys.includes(field.key)) {
				privateFields.push(field.key);
			}
		}
		onSubmit(answers, privateFields);
	};

	return (
		<Box data-form-id={form.id} sx={{ color: "inherit" }}>
			<Typography component="h3" variant="h6" sx={{ mb: 1 }}>
				{form.title}
			</Typography>
			{submitted ? <SubmittedFormComponent form={form} /> : (
				<Box component="form" noValidate autoComplete="off" onSubmit={submit}>
					<Stack spacing={1.5}>
						{form.fields.map((field) => (
							<Box key={field.key}>
								<FieldInputComponent
									field={field}
									value={values[field.key] ?? ""}
									error={errors[field.key]}
									disabled={locked}
									onChange={(value) => setValue(field.key, value)}
								/>
								{field.type !== "secret" && (
									<FormControlLabel
										label="Keep private"
										disabled={locked}
										sx={{ ml: 0, "& .MuiFormControlLabel-label": { fontSize: "0.8125rem" } }}
										control={(
											<Checkbox
												size="small"
												name={"private-" + field.key}
												checked={privateKeys.includes(field.key)}
												onChange={(event) => togglePrivate(field.key, event.target.checked)}
												sx={{ color: "inherit", py: 0.5 }}
											/>
										)}
									/>
								)}
							</Box>
						))}
						{error && <Alert severity="error" role="alert">{error}</Alert>}
						<Box>
							<Button type="submit" variant="contained" disabled={locked}>
								{submitting ? "Submitting…" : "Submit"}
							</Button>
						</Box>
					</Stack>
				</Box>
			)}
		</Box>
	);
};
