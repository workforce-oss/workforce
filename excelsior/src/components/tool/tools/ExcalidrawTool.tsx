import { Excalidraw, convertToExcalidrawElements, exportToBlob } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { useEffect, useRef, useState } from "react";
import type { ToolProps } from "../ToolProps";
import { NativeChatSocketAPI } from "workforce-api-client";
import { Auth, ChatBoxState, ToolState, chatStore, toolStore, uuidv4 } from "workforce-ui-core";
import { shallow } from "zustand/shallow";

type ExcalidrawElementSkeleton = Record<string, any> & {
    id: string;
    type: string;
    x: number;
    y: number;
    width?: number;
    height?: number;
};

type ValidLinearElement = ExcalidrawElementSkeleton & {
    end?: {
        id: string;
    };
};

type ExcalidrawElement = Record<string, any> & {
    id: string;
    type: string;
    x: number;
    y: number;
    width?: number;
    height?: number;
    isDeleted?: boolean;
};

type ExcalidrawTextElement = ExcalidrawElement & {
    text: string;
};

type ExcalidrawImperativeAPI = {
    getAppState: () => any;
    getFiles: () => any;
    getSceneElements: () => readonly ExcalidrawElement[];
    scrollToContent: (elements: ExcalidrawElement[], options?: { animate?: boolean }) => void;
    updateScene: (scene: { elements: ExcalidrawElement[] }) => void;
};


const chatSelector = (state: ChatBoxState) => {
    return {
        selectedSession: state.selectedSession,
    }
}

const selector = (state: ToolState) => {
    return {
        selectedToolSessionId: state.selectedToolSessionId,
        selectedToolCalls: state.selectedToolCalls,
        selectedMachineState: state.selectedMachineState,
        addToolCalls: state.addToolCalls,
        updateMachineState: state.updateMachineState,
    }
}

const ExcalidrawCanvasComponent = (props: {
    chatSocketAPI: NativeChatSocketAPI,
}) => {
    const { chatSocketAPI } = props;
    const [excalidrawApi, setExcalidrawApi] = useState<any>(null);
    const [ apiReady, setApiReady ] = useState(false);
    const { selectedToolSessionId, selectedToolCalls, selectedMachineState, updateMachineState, addToolCalls } = toolStore(selector, shallow);
    const { selectedSession } = chatStore(chatSelector, shallow);
    const localState = useRef<ExcalidrawElementSkeleton[]>(cloneMachineState(selectedMachineState));
    const hasAppliedInitialScene = useRef(false);
    const isApplyingScene = useRef(false);
    const scrollTimeoutRef = useRef<number | undefined>(undefined);

    const onChange = (elements, state, files) => {
        if (!hasAppliedInitialScene.current || isApplyingScene.current) {
            return;
        }
        const currentStateById = new Map(localState.current.map((element) => [element.id, element]));
        const labelIds = [];
        const stateElements = elements.filter((element: ExcalidrawElement) => element && element.isDeleted !== true).map((element: ExcalidrawElement) => {
            const transformedElement: Record<string, any> = {
                type: element.type,
                id: element.id,
                x: element.x,
                y: element.y,
            }

            if (element.strokeColor) {
                transformedElement.strokeColor = element.strokeColor;
            }
            if (element.strokeWidth) {
                transformedElement.strokeWidth = element.strokeWidth;
            }
            if (element.backgroundColor) {
                transformedElement.backgroundColor = element.backgroundColor;
            }
            if (element.width) {
                transformedElement.width = element.width;
            }
            if (element.height) {
                transformedElement.height = element.height;
            }
            if (element.boundElements) {
                for (const boundElement of element.boundElements) {
                    if (boundElement.type === "text") {
                        const textElement = elements.find((e) => e.id === boundElement.id) as ExcalidrawTextElement | undefined;
                        if (textElement) {
                            labelIds.push(textElement.id);
                            transformedElement.label = {
                                text: textElement.text,
                            }
                            if (textElement.fontSize) {
                                transformedElement.label.fontSize = textElement.fontSize;
                            }
                            if (textElement.strokeColor) {
                                transformedElement.label.strokeColor = textElement.strokeColor;
                            }
                            if (textElement.textAlign) {
                                transformedElement.label.textAlign = textElement.textAlign;
                            }
                            if (textElement.verticalAlign) {
                                transformedElement.label.verticalAlign = textElement.verticalAlign;
                            }
                        }
                    }
                }
            }
            if (element.type === "text") {
                transformedElement.text = element.text;
                if (element.fontSize) {
                    transformedElement.fontSize = element.fontSize;
                }
            }
            if (element.type === "frame" || element.type === "magicframe") {
                const childIds = elements
                    .filter((candidate) => candidate && candidate.isDeleted !== true && candidate.frameId === element.id)
                    .map((candidate) => candidate.id);
                transformedElement.name = element.name ?? currentStateById.get(element.id)?.name ?? null;
                transformedElement.children = childIds.length > 0
                    ? childIds
                    : Array.isArray(currentStateById.get(element.id)?.children)
                        ? [...currentStateById.get(element.id).children]
                        : [];
            }
            if (element.type === "arrow" || element.type === "line") {
                if (element.startBinding) {
                    const startElement = elements.find((e) => e.id === element.startBinding.elementId);
                    if (startElement) {
                        transformedElement.start = {
                            id: startElement.id,
                        }
                    }
                }
                if (element.endBinding) {
                    const endElement = elements.find((e) => e.id === element.endBinding.elementId);
                    if (endElement) {
                        transformedElement.end = {
                            id: endElement.id,
                        }
                        transformedElement.width = element.points[1][0] - element.points[0][0];
                        transformedElement.height = element.points[1][1] - element.points[0][1];
                    }
                }
            }

            return transformedElement;
        });
        const stateElementsFiltered = stateElements.filter((element) => !labelIds.includes(element.id));
        localState.current = stateElementsFiltered;
    }

    useEffect(() => {
        localState.current = cloneMachineState(selectedMachineState);
        hasAppliedInitialScene.current = false;
    }, [selectedToolSessionId, selectedMachineState]);

    useEffect(() => {
        if (!apiReady || !excalidrawApi) {
            return;
        }

        const elements = convertElements(localState.current);
        isApplyingScene.current = true;
        excalidrawApi.updateScene({
            elements,
        });
        if (scrollTimeoutRef.current) {
            window.clearTimeout(scrollTimeoutRef.current);
        }
        scrollTimeoutRef.current = window.setTimeout(() => {
            excalidrawApi.scrollToContent(elements, {
                animate: false,
            });
            isApplyingScene.current = false;
            hasAppliedInitialScene.current = true;
        }, 0);

        return () => {
            if (scrollTimeoutRef.current) {
                window.clearTimeout(scrollTimeoutRef.current);
                scrollTimeoutRef.current = undefined;
            }
        };
    }, [apiReady, excalidrawApi, selectedToolSessionId, selectedMachineState]);

    useEffect(() => {
        if (!apiReady) {
            return;
        }
        if (!selectedToolSessionId) {
            console.log("no selected tool session");
            return;
        }
        if (!excalidrawApi) {
            console.log("no excalidrawApi");
            return;
        }
        if (!selectedToolCalls) {
            console.log("no tool calls");
            return;
        }
        if (selectedToolCalls.length === 0) {
            console.log("selected tool calls empty");
            return;
        }

        const toolCallsToProcess = selectedToolCalls.filter((toolCall) => !toolCall.result).filter((toolCall) => toolCall.toolType === "excalidraw-tool");
        if (toolCallsToProcess.length === 0) {
            console.log("no tool calls to process");
            return;
        }

        toolCallsToProcess.sort((a, b) => a.timestamp - b.timestamp);

        let machineState = cloneMachineState(localState.current);

        for (const toolCall of toolCallsToProcess) {
            console.log("processing tool call", toolCall);
            if (toolCall.name === "get_excalidraw_elements") {
                toolCall.result = JSON.stringify({
                    status: "success",
                    machineState: machineState,
                });

                // updateMachineState(selectedToolSession.sessionId, machineState);
                console.log("get_excalidraw_elements", Date.now().toLocaleString());
                exportToBlob({
                    elements: excalidrawApi.getSceneElements(),
                    appState: excalidrawApi.getAppState(),
                    files: excalidrawApi.getFiles(),
                    mimeType: "image/png",

                }).then((blob) => {
                    console.log("exportToBlob", Date.now().toLocaleString());
                    const reader = new FileReader();
                    reader.onloadend = () => {
                        console.log("onloadend", Date.now().toLocaleString());
                        let b64 = reader.result as string;
                        b64 = b64.substring(b64.indexOf(",") + 1);
                    
                        NativeChatSocketAPI.instance?.sendChatMessage({
                            messageId: uuidv4(),
                            senderId: Auth.getUserId(),
                            text: "",
                            threadId: selectedSession.sessionId,
                            timestamp: Date.now(),
                            toolCalls: [{
                                ...toolCall,
                                image: b64,
                                result: JSON.stringify({
                                    status: "success",
                                    machineState: machineState,
                                }),
                            }],
                        });
                    };
                    reader.readAsDataURL(blob);
                }).catch((err) => {
                    console.error("Error exporting to blob", err);
                });
                addToolCalls([toolCall]);
                return;
            } else if (toolCall.name === "post_excalidraw_elements") {
                if (machineState) {
                    const element = toolCall.arguments as ExcalidrawElementSkeleton;
                    for (const e of machineState) {
                        if (e.id === element.id) {
                            toolCall.result = JSON.stringify({
                                status: "error",
                                message: "Element with id already exists",
                            });
                            break;
                        }
                    }
                    if (!toolCall.result) {
                        machineState = [...machineState, cloneElement(element)];
                        toolCall.result = JSON.stringify({
                            status: "success",
                            machineState: machineState,
                        });
                    }
                }
            } else if (toolCall.name === "put_excalidraw_elements") {
                if (machineState) {
                    const elements = toolCall.arguments.elements as ExcalidrawElementSkeleton[];
                    for (const element of elements) {
                        const index = machineState.findIndex((e) => e.id === element.id);
                        if (index > -1) {
                            machineState[index] = cloneElement(element);
                        } else {
                            machineState = [...machineState, cloneElement(element)];
                        }
                    }
                    toolCall.result = JSON.stringify({
                        status: "success",
                        machineState: machineState,
                    });
                }
            } else if (toolCall.name === "put_excalidraw_elements_by_elementId") {
                if (machineState) {
                    const element = toolCall.arguments.element as ExcalidrawElementSkeleton;
                    const index = machineState.findIndex((e) => e.id === toolCall.arguments.id);
                    if (index > -1) {
                        machineState[index] = cloneElement(element);
                    } else {
                        machineState = [...machineState, cloneElement(element)];
                    }
                    toolCall.result = JSON.stringify({
                        status: "success",
                        machineState: machineState,
                    });
                }
            } else if (toolCall.name === "delete_excalidraw_elements_by_elementId") {
                if (machineState) {
                    machineState = machineState.filter((e) => e.id !== toolCall.arguments.elementId);
                    toolCall.result = JSON.stringify({
                        status: "success",
                        machineState: machineState,
                    });
                }
            }
        }

        localState.current = cloneMachineState(machineState);
        updateMachineState(selectedToolSessionId, machineState);
        addToolCalls(toolCallsToProcess);
        console.log("sending chat message", Date.now().toLocaleString(), toolCallsToProcess);
        chatSocketAPI.sendChatMessage({
            messageId: uuidv4(),
            senderId: Auth.getUserId(),
            text: "",
            threadId: selectedSession.sessionId,
            timestamp: Date.now(),
            toolCalls: toolCallsToProcess,
        });
    }, [selectedToolCalls, apiReady, excalidrawApi]);

    useEffect(() => {
        if (excalidrawApi && !apiReady) {
            setApiReady(true);
        }
    }, [excalidrawApi]);

    return (
        <div className="flex flex-col h-full w-full bg-bg-200 overflow-y-none overflow-x-hidden">
            <div className="flex-1 w-full h-full">
                <Excalidraw
                    excalidrawAPI={(api) => setExcalidrawApi(api)}
                    initialData={{
                        elements: convertElements(localState.current ? Array.isArray(localState.current) ? localState.current : [] : []) as any,
                    }}
                    onChange={onChange}
                />
            </div>

        </div>
    )
}

function convertElements(elements: ExcalidrawElementSkeleton[]) {
    const normalizedElements = normalizeMachineState(elements);
    for (const element of normalizedElements) {
        if (!element) {
            continue;
        }
        if (element.type === "line" || element.type === "arrow") {
            const endId = (element as ValidLinearElement).end?.id;
            if (endId && typeof element.width === "number" && typeof element.height === "number") {
                const endElement = normalizedElements.find((e) => e.id === endId);
                if (endElement) {
                    const x = endElement.x + ((endElement.width ?? 0) / 2);
                    const y = endElement.y + ((endElement.height ?? 0) / 2);
                    if (element.x > x) {
                        (element as any).width = -1 * Math.abs(element.width);
                    }
                    if (element.y > y) {
                        (element as any).height = -1 * Math.abs(element.height);
                    }
                }
            }
        }
    }
    const excalidrawElements = convertToExcalidrawElements(normalizedElements as any, {
        regenerateIds: false,
    }) as ExcalidrawElement[];
    return excalidrawElements;
}

function cloneMachineState(machineState?: ExcalidrawElementSkeleton[]) {
    if (!Array.isArray(machineState)) {
        return [];
    }
    return machineState.map((element) => cloneElement(element));
}

function normalizeMachineState(machineState?: ExcalidrawElementSkeleton[]) {
    const normalizedElements = cloneMachineState(machineState);
    const frameChildren = new Map<string, Set<string>>();

    for (const element of normalizedElements) {
        if (!element || !element.id) {
            continue;
        }
        if (element.type === "frame" || element.type === "magicframe") {
            const existingChildren = Array.isArray(element.children) ? element.children : [];
            frameChildren.set(element.id, new Set(existingChildren));
            element.children = existingChildren;
            element.name = element.name ?? null;
        }
    }

    for (const element of normalizedElements) {
        if (!element || !element.frameId) {
            continue;
        }
        const frameId = element.frameId;
        if (!frameChildren.has(frameId)) {
            frameChildren.set(frameId, new Set());
        }
        frameChildren.get(frameId)?.add(element.id);
    }

    for (const element of normalizedElements) {
        if (!element || (element.type !== "frame" && element.type !== "magicframe")) {
            continue;
        }
        element.children = Array.from(frameChildren.get(element.id) ?? []);
        element.name = element.name ?? null;
    }

    return normalizedElements;
}

function cloneElement<T>(element: T): T {
    if (!element) {
        return element;
    }
    if (typeof structuredClone === "function") {
        return structuredClone(element);
    }
    return JSON.parse(JSON.stringify(element));
}

export const ExcalidrawToolComponent = (props: ToolProps) => {
    if (!props.chatSocketApi) {
        return null;
    }
    return <ExcalidrawCanvasComponent chatSocketAPI={props.chatSocketApi} />;
};
