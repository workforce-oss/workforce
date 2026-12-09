
import 'reactflow/dist/style.css';

import { lazy, Suspense } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { LoginPageComponent } from 'workforce-ui-core';
import { ConfigurationState, configurationStore } from './state/store.configuration';

// Split the dashboard and the standalone builder out of the entry bundle
const Shell = lazy(() => import('./components/layout/dashboard/Shell'));
const WorkflowBuilderPageComponent = lazy(() =>
    import('./components/workflow/WorkflowBuilderPage').then((module) => ({ default: module.WorkflowBuilderPageComponent }))
);

const configSelector = (state: ConfigurationState) => ({
    auth: state.auth,
    setAuth: state.setAuth,
    config: state.config,
});
function App() {

    const { config } = configurationStore(configSelector);

    // if it's /workforce-ui/build, show the standalone workflow builder
    if (window.location.pathname.replace(/\/$/, "") === "/workforce-ui/build") {
        return (
            <Suspense fallback={<p>Loading Workforce…</p>}>
                <WorkflowBuilderPageComponent />
            </Suspense>
        );
    }

    const searchParams = new URLSearchParams(window.location.search);
    const state = searchParams.get("state");

    // if it's /workforce-ui/login, then we're in the login page
    if (window.location.pathname === "/workforce-ui/login") {
        return (
            <LoginPageComponent
                baseUrl={config.authIssuerUri}
                // get state from the URL
                state={state ?? ""}
            />
        )
    }

    return (
        <BrowserRouter basename='/workforce-ui'>
            <Suspense fallback={<p>Loading Workforce…</p>}>
                <Shell />
            </Suspense>
        </BrowserRouter>
    );
}

export default App;