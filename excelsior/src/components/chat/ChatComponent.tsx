import { ChatBoxMessage } from "workforce-ui-core";
import { ChatInputComponent } from "./ChatInputComponent";
import { ChatOutputComponent } from "./ChatOutputComponent";

export const ChatComponent = (props: {
    placeholder?: string,
    sessionId: string,
    onMessageInput: (message: string) => void,
    messages: ChatBoxMessage[],
    localSenderId: string,
}) => {
    return (
        <div className={"relative mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-3 md:px-2 " + (props.messages.length ? "" : "justify-center")}>
            {!props.messages.length && <h1 className="mb-8 text-center font-excelsior text-6xl italic">Excelsior</h1>}
            <ChatOutputComponent messages={props.messages} localSenderId={props.localSenderId} />
            <ChatInputComponent
                placeholder={props.placeholder} messagesLength={props.messages.length}
                onMessageInput={props.onMessageInput} />
        </div>
    )
}