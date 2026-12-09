import { PiArrowSquareOut, PiClipboard, PiDownloadSimple } from "react-icons/pi";
import { iconButtonClass } from "../_layout/classes";

export const ToolOutputFooterComponent = (props: { modifiedTime?: string, clipboardEnabled?: boolean, downloadUrl?: string, openUrl?: string }) => {
    return (
        <div className="flex items-center justify-between gap-2 border-t border-border-100 bg-bg-200 px-2 py-1.5 text-xs text-text-500">
            <span className="px-2">{props.modifiedTime}</span>
            <div className="flex items-center">
                {props.clipboardEnabled && (
                    <button type="button" aria-label="Copy" title="Copy" className={iconButtonClass}>
                        <PiClipboard aria-hidden="true" size={16} />
                    </button>
                )}
                {props.downloadUrl && (
                    <button type="button" aria-label="Download" title="Download" className={iconButtonClass}>
                        <PiDownloadSimple aria-hidden="true" size={16} />
                    </button>
                )}
                {props.openUrl && (
                    <a href={props.openUrl} target="_blank" rel="noreferrer" aria-label="Open in a new tab" title="Open in a new tab" className={iconButtonClass}>
                        <PiArrowSquareOut aria-hidden="true" size={16} />
                    </a>
                )}
            </div>
        </div>
    );
};
