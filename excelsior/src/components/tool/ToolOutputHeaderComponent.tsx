export const ToolOutputHeaderComponent = (props: { outputName: string }) => {
    return (
        <div className="flex items-center gap-1 border-b border-border-100 px-4 py-2.5">
            <h3 className="min-w-0 flex-1 truncate text-sm font-medium text-text-100">{props.outputName}</h3>
        </div>
    );
};
