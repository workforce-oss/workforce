import { NativeChatSocketAPI } from "workforce-api-client";

import type { OpenAIServiceMetadata } from "./openai_service.js";
import { uuidv4 } from "../util/util.js";

type WebRtcSessionResponse = {
    sessionId: string;
    success: boolean;
    realtime_token: string;
    realtime_base_url: string;
    threadId: string;
    workerId: string;
    model: string;
    message?: string;
};

export class WebRtcService {

    static dc?: RTCDataChannel;
    static outputStream: MediaStream;
    static inputStream: MediaStream;

    static sendMessage(message: any) {
        this.dc?.send(JSON.stringify(message));
    }

    public static addHandler(dataEventHandler: (data: any) => void) {
        this.dc.onmessage = (event) => {
            console.log("Data channel message", event.data);
            dataEventHandler(JSON.parse(event.data));
        };
    }


    public static async init(
        api: NativeChatSocketAPI, metadata?: OpenAIServiceMetadata,
    ): Promise<{workerId: string; sessionId: string}> {
        const { realtime_token, realtime_base_url, workerId, sessionId} = await this.newWebRtcSession(api, metadata).catch((e) => {
            console.error("Failed to create WebRTC session", e);
            throw e;
        });

        const pc = new RTCPeerConnection();
        this.setupAudioElement(pc);

        const mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStream.getTracks().forEach((track) => pc.addTrack(track, mediaStream));

        
        this.inputStream = mediaStream;
        this.dc = this.setupDataChannel(pc);

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        const sdpResponse = await fetch(realtime_base_url, {
            method: "POST",
            body: offer.sdp,
            headers: {
                "Authorization": `Bearer ${realtime_token}`,
                "Content-Type": "application/sdp",
            },
        });

        if (!sdpResponse.ok) {
            pc.close();
            mediaStream.getTracks().forEach(track => track.stop());
            throw new Error(`Realtime connection failed (HTTP ${sdpResponse.status}).`);
        }
        const answer = {
            type: "answer",
            sdp: await sdpResponse.text(),
        } as RTCSessionDescriptionInit;


        await pc.setRemoteDescription(answer).then(() => console.log("pc remote Description set"))
        return {workerId, sessionId}
    }

    static async newWebRtcSession(api: NativeChatSocketAPI, metadata?: OpenAIServiceMetadata): Promise<WebRtcSessionResponse> {
        return new Promise<WebRtcSessionResponse>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error("Timed out starting the voice session.")), 30000);
            api.send({
                type: "new-webrtc-session", command: "message", threadId: metadata?.threadId,
                senderId: metadata?.userId, messageId: uuidv4(), timestamp: Date.now(), text: "Start a voice conversation.",
            }, {
                messageType: "webrtc-session-response",
                callback: (data: WebRtcSessionResponse) => {
                    clearTimeout(timeout);
                    if (data.realtime_token && data.realtime_base_url) resolve(data);
                    else reject(new Error("This workflow needs a realtime audio worker."));
                }
            }).catch(error => { clearTimeout(timeout); reject(error); });
        });
    }

    private static setupAudioElement(pc: RTCPeerConnection): HTMLMediaElement {
        const audioElement = document.createElement("audio");
        audioElement.autoplay = true;
        this.outputStream = new MediaStream();
        audioElement.srcObject = this.outputStream;
        pc.ontrack = (event) => {
            this.outputStream.addTrack(event.track);
        }

        return audioElement;
    }

    private static setupDataChannel(pc: RTCPeerConnection): RTCDataChannel {
        const dataChannel = pc.createDataChannel("oai-events");
        dataChannel.onopen = () => {
            console.log("Data channel open");
        };

        // dataChannel.onmessage = (event) => {
        //     console.log("Data channel message", event.data);
        //     dataEventHandler(JSON.parse(event.data));
        // };

        return dataChannel;
    }
}