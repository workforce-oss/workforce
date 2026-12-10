import type { ReactNode } from "react";
import { sessionStore } from "../../state/store.session";
import { alertClass, navLinkClass } from "./classes";

export const SignOutButtonComponent = () => {
    const signOut = sessionStore((state) => state.signOut);
    const onClick = () => {
        signOut().catch((e: Error) => console.error(`signOut() error=${e.message}`));
    };
    return <button type="button" className={navLinkClass} onClick={onClick}>Sign out</button>;
};

/**
 * The bar across the top of every Excelsior page: wordmark, page title and page actions.
 */
export const TopBarComponent = (props: { title?: ReactNode, home?: string, children?: ReactNode }) => {
    return (
        <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-border-100 bg-bg-100 px-4 py-2 text-sm">
            <a className="font-excelsior text-2xl italic" href={props.home ?? "?"}>Excelsior</a>
            {props.title && <span className="min-w-0 flex-1 truncate text-text-300">{props.title}</span>}
            <nav aria-label="Excelsior" className="ml-auto flex flex-wrap items-center gap-1">
                {props.children}
                <SignOutButtonComponent />
            </nav>
        </header>
    );
};

/**
 * A whole-page loading or error message.
 */
export const PageStatusComponent = (props: { message: string, error?: boolean, children?: ReactNode }) => {
    return (
        <main className="flex min-h-[100dvh] w-full flex-col items-center justify-center gap-4 bg-bg-100 text-text-100">
            <h1 className="font-excelsior text-5xl italic">Excelsior</h1>
            {props.error
                ? <p role="alert" className={alertClass}>{props.message}</p>
                : <p role="status" className="text-text-400">{props.message}</p>}
            {props.children}
        </main>
    );
};
