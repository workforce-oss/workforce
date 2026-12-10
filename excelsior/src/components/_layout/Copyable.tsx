import { useState } from "react";
import { HiCheck, HiOutlineClipboard } from "react-icons/hi2";
import { iconButtonClass } from "./classes";

const preClass = "block select-all whitespace-pre-wrap break-all font-mono text-sm";

/**
 * A command, URL or code to copy, with a copy button.
 */
export const CopyableComponent = (props: { text: string, label: string }) => {
    const [copied, setCopied] = useState(false);
    const copy = () => {
        navigator.clipboard.writeText(props.text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        }).catch((e: Error) => console.error(`copy() error=${e.message}`));
    };
    return (
        <div className="flex items-start gap-2 rounded-md bg-bg-200 py-1.5 pl-3 pr-1.5">
            <code className={preClass + " min-w-0 flex-1 py-1.5"}>{props.text}</code>
            <button type="button" className={iconButtonClass} aria-label={copied ? "Copied" : "Copy " + props.label} title={copied ? "Copied" : "Copy"} onClick={copy}>
                {copied ? <HiCheck aria-hidden="true" size={16} /> : <HiOutlineClipboard aria-hidden="true" size={16} />}
            </button>
        </div>
    );
};
