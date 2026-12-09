import { Box, Paper } from "@mui/material";
import { WorkflowBuilderComponent } from "workforce-ui-core";

export const WorkflowBuilderPageComponent = () => {
	return (
		<Box component="main" sx={{ minHeight: "100vh", bgcolor: "grey.100", p: { xs: 1.5, sm: 6 } }}>
			<Paper variant="outlined" sx={{ mx: "auto", maxWidth: 740, borderRadius: 3 }}>
				<WorkflowBuilderComponent />
			</Paper>
		</Box>
	);
};
