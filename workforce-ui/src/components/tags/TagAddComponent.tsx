import { shallow } from "zustand/shallow";
import { TagState, tagStore } from "../../state/store.tags";
import { useState } from "react";
import { Card, CardContent, Grid, IconButton, TextField, Typography } from "@mui/material";
import { AddCard, Cancel, Save } from "@mui/icons-material";
import { ContextState, contextStore } from "../../state/store.context";

const selector = (state: TagState) => ({
	addTag: state.addTag,
});

const contextSelector = (state: ContextState) => ({
    currentOrg: state.currentOrg,
});


export const TagAddComponent = () => {
	const { addTag } = tagStore(selector, shallow);
	const { currentOrg } = contextStore(contextSelector, shallow);
	const [editting, setEditting] = useState(false);
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");


	return editting ? (
		<Card
			style={{
				maxWidth: 800,
			}}
		>
			<CardContent>
				<Grid container spacing={2}>
					<Grid item xs={6}>
						<TextField
							placeholder="Name"
							value={name}
							onChange={(e) => {
								setName(e.target.value);
							}}
						/>
					</Grid>
					<Grid item xs={6}>
						<div className="flex flex-row justify-between items-center">
							<div className="flex-grow"></div>

							<IconButton
								onClick={() => {
									addTag({
										name: name,
										orgId: currentOrg.id,
										description: description,
									});
									setEditting(false);
								}}
							>
								<Save />
							</IconButton>
							<IconButton onClick={() => setEditting(false)}>
								<Cancel />
							</IconButton>
						</div>
					</Grid>
					<Grid item xs={12}>
						<TextField
							placeholder="Description"
							multiline
                            rows={4}
                            fullWidth
							value={description}
							onChange={(e) => {
								setDescription(e.target.value);
							}}
						/>
					</Grid>
				</Grid>
			</CardContent>
		</Card>
	) : (
		<div
			className="flex flex-row justify-between items-center"
			style={{
				maxWidth: 800,
				paddingLeft: "16px",
				paddingTop: "8px",
				paddingRight: "8px",
			}}
		>
			<Typography variant="h6" component="div">
				Add Tag
			</Typography>
			<IconButton
				onClick={() => {
					setName("");
					setDescription("");
					setEditting(true);
				}}
			>
				<AddCard />
			</IconButton>
		</div>
	);
};
