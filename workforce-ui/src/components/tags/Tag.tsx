import { ExpandMore } from "@mui/icons-material";
import { Accordion, AccordionDetails, AccordionSummary } from "@mui/material";
import { useState } from "react";
import { Tag } from "workforce-core/model";

export const TagComponent = (props: { tag: Tag }) => {
	const { tag } = props;
	const [expanded, setExpanded] = useState(false);

	return (
		<Accordion expanded={expanded} onChange={() => setExpanded(!expanded)}>
			<AccordionSummary expandIcon={<ExpandMore />}>
				<b>{tag.name}</b>
			</AccordionSummary>
			<AccordionDetails>
				<pre style={{ whiteSpace: "pre-wrap" }}>{tag.description}</pre>
			</AccordionDetails>
		</Accordion>
	);
};
