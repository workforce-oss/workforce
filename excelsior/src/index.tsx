import { ThemeProvider } from '@mui/material/styles';
import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource/oswald/400.css';
import './index.css';
import { SignInComponent } from './components/auth/SignIn';
import { InboxComponent } from './components/inbox/Inbox';
import { muiTheme } from './components/_layout/theme';
import { PageStatusComponent } from './components/_layout/TopBar';
import reportWebVitals from './reportWebVitals';

const WorkersComponent = React.lazy(() => import('./components/workers/Workers').then((module) => ({ default: module.WorkersComponent })));
const RepositoriesComponent = React.lazy(() => import('./components/git/Repositories').then((module) => ({ default: module.RepositoriesComponent })));
const CodingComponent = React.lazy(() => import('./components/coding/Coding').then((module) => ({ default: module.CodingComponent })));
const WorkspaceHomeComponent = React.lazy(() => import('./WorkspaceHome').then((module) => ({ default: module.WorkspaceHomeComponent })));

const view = new URLSearchParams(window.location.search).get("view");

const page = (): React.ReactNode => {
  if (/\/login\/?$/.test(window.location.pathname)) {
    return <SignInComponent />;
  }
  switch (view) {
    case "coding":
      return (
        <React.Suspense fallback={<PageStatusComponent message="Loading coding sessions…" />}>
          <CodingComponent />
        </React.Suspense>
      );
    case "workers":
      return (
        <React.Suspense fallback={<PageStatusComponent message="Loading workers…" />}>
          <WorkersComponent />
        </React.Suspense>
      );
    case "repositories":
      return (
        <React.Suspense fallback={<PageStatusComponent message="Loading repositories…" />}>
          <RepositoriesComponent />
        </React.Suspense>
      );
    case "inbox":
      return <InboxComponent />;
    default:
      return (
        <React.Suspense fallback={<PageStatusComponent message="Loading workspace…" />}>
          <WorkspaceHomeComponent />
        </React.Suspense>
      );
  }
};

const root = ReactDOM.createRoot(
  document.getElementById('root') as HTMLElement
);
root.render(
  <React.StrictMode>
    <ThemeProvider theme={muiTheme}>
      {page()}
    </ThemeProvider>
  </React.StrictMode>
);

// If you want to start measuring performance in your app, pass a function
// to log results (for example: reportWebVitals(console.log))
// or send to an analytics endpoint. Learn more: https://bit.ly/CRA-vitals
reportWebVitals();
