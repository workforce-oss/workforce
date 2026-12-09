export const ToolOutputHeaderComponent = (props: { outputName: string, type: string }) => {
    return (
        <div className="border-border-400   sticky   flex   items-center   gap-1   border-b   px-2   py-2">
        <div className="flex flex-auto items-center gap-1 overflow-hidden">
            <h3 className="text-text-100 font-tiempos truncate text-sm">{props.outputName}
            </h3>
        </div>
        <div className="flex shrink-0 items-center justify-end gap-1">
             {props.type === "code" &&(
            <div role="group" dir="ltr" className="bg-bg-300 border-bg-300 inline-flex rounded-full border" tabIndex={0} style={{ outline: "none" }}>
                <button type="button" data-state="on" role="radio" aria-checked="true" className="text-text-500 data-[state=&quot;on&quot;]:text-text-100 border-0.5 data-[state=&quot;on&quot;]:bg-bg-100 data-[state=&quot;on&quot;]:border-border-300 flex items-center rounded-full border-transparent font-medium gap-1 py-1 pl-2.5 pr-2.5 text-xs" data-testid="undefined-normal" tabIndex={-1} data-radix-collection-item="">
                    Preview
                </button>
                <button type="button" data-state="off" role="radio" aria-checked="false" className="text-text-500 data-[state=&quot;on&quot;]:text-text-100 border-0.5 data-[state=&quot;on&quot;]:bg-bg-100 data-[state=&quot;on&quot;]:border-border-300 flex items-center rounded-full border-transparent font-medium gap-1 py-1 pl-2.5 pr-2.5 text-xs" data-testid="undefined-code" tabIndex={-1} data-radix-collection-item="">
                    Code
                </button>
            </div>
             )}
        </div>
    </div>
    );
}