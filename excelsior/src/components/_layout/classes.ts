// Shared Tailwind class lists for Excelsior's form controls, cards and navigation.
const focusRing = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-main-100";

export const inputClass = "block w-full rounded-md border border-border-100 bg-bg-000 px-2.5 py-2 text-text-100 focus:border-text-400 focus:outline-none disabled:opacity-60";
export const buttonClass = "rounded-md px-3 py-1.5 font-medium text-accent-main-000 hover:bg-bg-200 disabled:cursor-default disabled:opacity-50 " + focusRing;
export const primaryButtonClass = "rounded-md bg-accent-main-100 px-4 py-2 font-medium text-oncolor-100 hover:bg-accent-main-200 disabled:cursor-default disabled:opacity-50 " + focusRing;
export const iconButtonClass = "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-300 transition-colors hover:bg-bg-200 hover:text-text-100 disabled:pointer-events-none disabled:opacity-50 " + focusRing;
export const linkClass = "font-medium text-accent-main-000 underline-offset-2 hover:underline " + focusRing;
export const navLinkClass = "rounded-md px-2.5 py-1.5 text-text-300 transition-colors hover:bg-bg-200 hover:text-text-100 " + focusRing;
export const cardClass = "mt-2 max-w-3xl rounded-xl border border-border-100 bg-bg-000 p-4";
export const cardTitleClass = "my-1 font-excelsior text-2xl";
export const panelClass = "rounded-lg border border-border-100 bg-bg-000 p-5";
export const panelTitleClass = "font-excelsior text-2xl";
export const sidebarClass = "overflow-auto border-border-100 bg-bg-200";
export const sidebarTitleClass = "mb-2 px-2 text-xs font-semibold uppercase tracking-wider text-text-500";
// A selectable row in a sidebar list; mark the selected row with aria-current.
export const sidebarItemClass = "grid w-full rounded-md px-2.5 py-2 text-left transition-colors hover:bg-bg-000 aria-[current]:bg-bg-000 aria-[current]:shadow-[inset_3px_0_theme(colors.accent-main.100)] " + focusRing;
export const alertClass = "text-danger-100";
export const mutedClass = "text-xs text-text-400";
