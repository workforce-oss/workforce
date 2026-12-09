import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { SignInComponent } from './components/auth/SignIn';
import { InboxComponent } from './components/inbox/Inbox';
import reportWebVitals from './reportWebVitals';

const BuilderComponent = React.lazy(() => import('./components/inbox/Builder').then((module) => ({ default: module.BuilderComponent })));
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
        <React.Suspense fallback={<p>Loading coding sessions…</p>}>
          <CodingComponent />
        </React.Suspense>
      );
    case "build":
      return (
        <React.Suspense fallback={<p>Loading builder…</p>}>
          <BuilderComponent />
        </React.Suspense>
      );
    case "inbox":
      return <InboxComponent />;
    default:
      return (
        <React.Suspense fallback={<p>Loading workspace…</p>}>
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
    {page()}
  </React.StrictMode>
);

// If you want to start measuring performance in your app, pass a function
// to log results (for example: reportWebVitals(console.log))
// or send to an analytics endpoint. Learn more: https://bit.ly/CRA-vitals
reportWebVitals();
