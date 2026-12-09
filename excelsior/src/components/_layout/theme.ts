import { createTheme } from "@mui/material/styles";

// Shared components from workforce-ui-core (forms, the workflow builder) are MUI;
// this dark theme matches Excelsior's Tailwind tokens.
export const muiTheme = createTheme({
    palette: {
        mode: "dark",
        primary: {
            main: "hsl(18, 56.8%, 43.5%)",
        },
        error: {
            main: "hsl(5, 79.4%, 70.8%)",
        },
        background: {
            default: "hsl(200, 13.3%, 13.8%)",
            paper: "hsl(200, 10.8%, 15%)",
        },
        text: {
            primary: "hsl(50, 23.1%, 94.9%)",
            secondary: "hsl(48, 9.6%, 69.2%)",
        },
        divider: "hsl(200, 5.8%, 30%)",
    },
    shape: {
        borderRadius: 8,
    },
    typography: {
        fontFamily: "inherit",
        button: {
            textTransform: "none",
            fontWeight: 600,
        },
    },
    components: {
        MuiPaper: {
            styleOverrides: {
                root: {
                    backgroundImage: "none",
                },
            },
        },
    },
});
