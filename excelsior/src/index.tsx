import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import Inbox from './components/inbox/Inbox';
import SignIn from './components/auth/SignIn';
const Builder = React.lazy(() => import('./components/inbox/Builder'));
const view = new URLSearchParams(window.location.search).get("view");
const Coding = React.lazy(() => import("./components/coding/Coding"));
const Workspace = React.lazy(() => import('./WorkspaceHome'));
import reportWebVitals from './reportWebVitals';

const root = ReactDOM.createRoot(
  document.getElementById('root') as HTMLElement
);
root.render(
  <React.StrictMode>
    {/\/login\/?$/.test(window.location.pathname) ? <SignIn /> : view === "coding" ? <React.Suspense fallback={<p>Loading coding sessions…</p>}><Coding /></React.Suspense> : view === "build" ? <React.Suspense fallback={<p>Loading builder…</p>}><Builder /></React.Suspense>  : view === "inbox" ? <Inbox /> : <React.Suspense fallback={<p>Loading workspace…</p>}><Workspace /></React.Suspense>}
  </React.StrictMode>
);

// If you want to start measuring performance in your app, pass a function
// to log results (for example: reportWebVitals(console.log))
// or send to an analytics endpoint. Learn more: https://bit.ly/CRA-vitals
reportWebVitals();
