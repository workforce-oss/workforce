
export interface WebsocketApiCreationArgs {
	basePath: string;
	anonymous?: boolean;
	baseUrl?: string;
	accessToken?: string;
	unAuthorizedCallBack?: () => void;
}

export interface WebsocketApiInstanceOptions {
	path: string;
	basePath?: string;
	baseUrl?: string;
	accessToken?: string;
	anonymous?: boolean;
	unAuthorizedCallBack?: () => void;
}

export abstract class WebsocketAPI {
	private baseUrl?: string;
	private basePath: string;
	private socket: WebSocket | undefined;
	private authed: boolean = false;
	private preauthQueue: any[] = [];
	private connectPromise?: Promise<void>;
	private reconnectTimer?: ReturnType<typeof setTimeout>;
	private authTimeoutTimer?: ReturnType<typeof setTimeout>;
	private shouldReconnect: boolean = true;
	private anonymous: boolean = false;
	protected currentAuthToken?: string;
	protected unAuthorizedCallBack?: () => void;
	protected callbacks: Map<string, ((data: any) => void)[]> = new Map();


	constructor(args: WebsocketApiCreationArgs) {
		const { basePath, anonymous, baseUrl, accessToken } = args;
		this.basePath = basePath;
		this.baseUrl = baseUrl;
		this.currentAuthToken = accessToken;
		this.anonymous = anonymous ?? false;
		this.unAuthorizedCallBack = args.unAuthorizedCallBack;
		this.connectPromise = this.connect(anonymous)
			.then(() => {
				console.log(basePath, "connected");
			})
			.catch((e) => {
				console.error(basePath, e);
			});
	}

	private async connect(anonymous?: boolean): Promise<void> {
		if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
			return this.waitForOpen();
		}

		this.clearReconnectTimer();
		this.clearAuthTimeoutTimer();

		if (anonymous) {
			this.authed = true;
			console.log("Anonymous connection");
		} else {
			this.authed = false;
		}

		let basePath = this.basePath;
		if (basePath.startsWith("/")) {
			basePath = basePath.slice(1);
		}
		console.log(basePath, this.baseUrl);
		const url = new URL(`${basePath}`, this.baseUrl ?? `wss://${window.location.host}`);
		this.socket = new WebSocket(url);
		this.socket.onopen = () => {
			console.log("WebSocket connected");
			if (!anonymous && this.currentAuthToken) {
				console.log("Sending auth token");
				this.socket?.send(JSON.stringify({ token: this.currentAuthToken }));
				this.authTimeoutTimer = setTimeout(() => {
					if (this.socket && this.socket.readyState === WebSocket.OPEN && !this.authed) {
						console.error(basePath, "Authentication timed out");
						this.socket.close();
					}
				}, 1000 * 10);
			} else if (!anonymous) {
				console.log(this.basePath, "No auth token");
			}
		};
		this.socket.onmessage = (event) => {
			console.log(basePath, event.data);
			const parsed = JSON.parse(event.data);
			if (!anonymous && !this.authed) {
				const data = parsed as AuthResponse;
				if (typeof data.success === "boolean") {
					if (data.success) {
						this.authed = true;
						this.clearAuthTimeoutTimer();
						const queuedMessages = [...this.preauthQueue];
						this.preauthQueue = [];
						queuedMessages.forEach((preAuthMessage) => {
							this.send(preAuthMessage).catch((e) => {
								console.error(basePath, e);
							});
						});
					} else {
						console.error(basePath, data.message);
						this.clearAuthTimeoutTimer();
					}
				}
			}
			this.handleMessages(parsed).catch((e) => {
				console.error(basePath, e);
			});
		};
		this.socket.onclose = (event) => {
			console.log(basePath, "WebSocket disconnected", event);
			this.clearAuthTimeoutTimer();
			this.socket = undefined;
			this.authed = anonymous ? true : false;
			if (this.shouldReconnect) {
				this.scheduleReconnect(anonymous);
			}
		};
		this.socket.onerror = (event) => {
			console.log(basePath, event);
		};
		return this.waitForOpen();
	}

	private waitForOpen(): Promise<void> {
		const socket = this.socket;
		if (!socket) {
			return Promise.reject(new Error("Socket not connected"));
		}
		if (socket.readyState === WebSocket.OPEN) {
			return Promise.resolve();
		}
		return new Promise((resolve, reject) => {
			const handleOpen = () => {
				cleanup();
				resolve();
			};
			const handleCloseOrError = () => {
				cleanup();
				reject(new Error("Socket closed before opening"));
			};
			const cleanup = () => {
				socket.removeEventListener("open", handleOpen);
				socket.removeEventListener("close", handleCloseOrError);
				socket.removeEventListener("error", handleCloseOrError);
			};
			socket.addEventListener("open", handleOpen);
			socket.addEventListener("close", handleCloseOrError);
			socket.addEventListener("error", handleCloseOrError);
		});
	}

	private scheduleReconnect(anonymous?: boolean): void {
		if (this.reconnectTimer || !this.shouldReconnect) {
			return;
		}
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = undefined;
			this.connectPromise = this.connect(anonymous).catch((e) => {
				console.error(this.basePath, e);
			});
		}, 1000 * 5);
	}

	private clearReconnectTimer(): void {
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = undefined;
		}
	}

	private clearAuthTimeoutTimer(): void {
		if (this.authTimeoutTimer) {
			clearTimeout(this.authTimeoutTimer);
			this.authTimeoutTimer = undefined;
		}
	}

	public close(): void {
		this.shouldReconnect = false;
		this.clearReconnectTimer();
		this.clearAuthTimeoutTimer();
		this.socket?.close();
		this.socket = undefined;
	}

	public async handleMessages(data: any): Promise<void> {
		if (this.callbacks.has(data.type)) {
			console.log(`callback found for ${data.type}`)
			this.callbacks.get(data.type)?.forEach((callback) => {
				console.log(`executing callback for ${data.type}`)
				callback(data);
			});
			this.callbacks.delete(data.type);
		}
	}

	public async send(data: any, callback?: {messageType: string, callback: (data: any) => void}): Promise<void> {
		if (!this.socket || this.socket.readyState > WebSocket.OPEN) {
			this.shouldReconnect = true;
			this.connectPromise = this.connect(this.anonymous);
		}
		if (this.connectPromise) {
			await this.connectPromise.catch(() => {
				return;
			});
		}
		while (!this.socket || this.socket.readyState === WebSocket.CONNECTING) {
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		if (!this.socket) {
			throw new Error("Socket not connected");
		}
		if (this.socket.readyState !== WebSocket.OPEN) {
			throw new Error("Socket not open");
		}
		if (callback) {
			console.log(`registering callback for ${callback.messageType}`)
			if (!this.callbacks.has(callback.messageType)) {
				this.callbacks.set(callback.messageType, []);
			}
			this.callbacks.get(callback.messageType)?.push(callback.callback);
		}
		if (!this.authed) {
			this.preauthQueue.push(data);
			return;
		}
		this.socket.send(JSON.stringify(data));
	}
}

interface AuthMessage {
	token: string;
}

interface AuthResponse {
	success: boolean;
	message: string;
}
