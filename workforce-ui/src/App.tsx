
import 'reactflow/dist/style.css';

import { BrowserRouter } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import { WorkflowBuilder } from './components/workflow/WorkflowBuilder';
import { ConfigurationState, configurationStore } from './state/store.configuration';
import { LoginPageComponent } from 'workforce-ui-core';

const Shell = lazy(() => import('./components/layout/dashboard/Shell'));

const configSelector = (state: ConfigurationState) => ({
    auth: state.auth,
    setAuth: state.setAuth,
    config: state.config,
});
function App() {

    const { config } = configurationStore(configSelector);

    if (window.location.pathname.replace(/\/$/, "") === "/workforce-ui/build") {
        return <main className="workflow-page"><WorkflowBuilder /></main>;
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
            <Suspense fallback={<p>Loading Workforce…</p>}><Shell /></Suspense>
        </BrowserRouter>
    );
}

export default App;