import {
	classifyAuthError,
	createAuthClient,
	normalizeApiBaseUrl,
} from "@deeix/core";
import type { AuthUserResponse, LoginResponse } from "@deeix/api-contract";
import { fetch as nativeFetch } from "expo/fetch";
import * as SecureStore from "expo-secure-store";
import { clearSessionReads, invalidateSessionReads } from "./session-read-cache";
import type { MobileLocale, MobileSession } from "./types";

export const DEFAULT_ORIGIN = "https://deeix.asaiyume.com";
const originKey = "deeix.mobile.server";
const secureOptions = {
	keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export function serverOrigin(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) throw new Error("请输入域名");
	const cleaned = normalizeApiBaseUrl(
		trimmed.includes("://") ? trimmed : "https://" + trimmed,
	);
	if (!cleaned || new URL(cleaned).pathname !== "/")
		throw new Error("请输入服务的域名，例如 https://example.com");
	return new URL(cleaned).origin;
}

export async function loadOrigin() {
	const saved = await SecureStore.getItemAsync(originKey);
	return saved ? serverOrigin(saved) : DEFAULT_ORIGIN;
}

export function saveOrigin(origin: string) {
	return SecureStore.setItemAsync(
		originKey,
		serverOrigin(origin),
		secureOptions,
	);
}

type ErrorPayload = { errorMsg?: string; errorCode?: string; message?: string };

export class ServiceError extends Error {
	constructor(
		readonly status: number,
		readonly errorCode: string,
		message: string,
	) {
		super(message);
	}
}

export async function readData<T>(response: Response): Promise<T> {
	const payload = (await response.json().catch(() => null)) as
		| ({ data?: T } & ErrorPayload)
		| null;
	if (!response.ok || !payload || payload.errorCode) {
		throw new ServiceError(
			response.status,
			payload?.errorCode ?? "",
			payload?.errorMsg ||
				payload?.message ||
				"服务请求失败（" + response.status + "）",
		);
	}
	return payload.data as T;
}

// Credentialed requests never follow redirects to a different server.
export function serviceFetch(
	origin: string,
	path: string,
	init: RequestInit = {},
	token?: string,
): Promise<Response> {
	const target = new URL(path, origin);
	if (
		target.origin !== origin ||
		!target.pathname.startsWith("/api/v1/") ||
		target.username ||
		target.password
	) {
		throw new Error("请求地址不属于当前服务");
	}
	const headers = new Headers(init.headers);
	headers.set("X-Client-Platform", "mobile");
	if (token) headers.set("Authorization", "Bearer " + token);
	if (typeof init.body === "string" && !headers.has("Content-Type"))
		headers.set("Content-Type", "application/json");
	// Expo streams the response body and supports native File instances in FormData.
	return nativeFetch(target.href, {
		...init,
		headers,
		redirect: "error",
		credentials: "omit",
	} as Parameters<typeof nativeFetch>[1]) as Promise<Response>;
}

export async function verifyOrigin(origin: string) {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 12000);
	try {
		const response = await serviceFetch(origin, "/api/v1/version", {
			signal: controller.signal,
		});
		const info = (await response.json()) as { product?: string };
		if (!response.ok || info.product !== "DEEIX Chat")
			throw new Error("该地址未返回 DEEIX 服务信息");
	} finally {
		clearTimeout(timeout);
	}
}

export class SessionHost implements MobileSession {
	private token = "";
	private sid = "";
	private profile: AuthUserResponse | null = null;
	private revision = 0;
	private generation = 0;
	modelCatalogRevision = 0;
	private readonly secretKey: string;
	private written = Promise.resolve();
	private subscribers = new Set<() => void>();
	private readonly auth = createAuthClient({
		store: {
			readAccessToken: () => this.token,
			readRevision: () => this.revision,
			write: () => {}, // The native host installs the rotated key and snapshot together.
			clear: () => {
				void this.clear().catch(() => {});
			},
		},
		classifyError: (error) =>
			error instanceof ServiceError ? classifyAuthError(error) : "other",
		refreshSession: async () => {
			const generation = this.generation;
			await this.written;
			const refreshToken = await SecureStore.getItemAsync(this.secretKey);
			if (!refreshToken || generation !== this.generation) return null;
			const data = await this.publicJSON<LoginResponse>("/auth/refresh", {
				refreshToken,
			});
			if (generation !== this.generation) return null;
			await this.install(data, generation);
			return this.token
				? { accessToken: this.token, sessionID: this.sid }
				: null;
		},
	});

	constructor(readonly origin: string) {
		this.secretKey =
			"deeix.mobile.refresh." +
			Array.from(origin, (c) =>
				c.charCodeAt(0).toString(16).padStart(2, "0"),
			).join("");
	}
	get accessToken() {
		return this.token;
	}
	get sessionID() {
		return this.sid;
	}
	get user() {
		if (!this.profile) throw new Error("请先登录");
		return this.profile;
	}

	snapshot = () => this.revision;
	subscribe = (listener: () => void) => {
		this.subscribers.add(listener);
		return () => {
			this.subscribers.delete(listener);
		};
	};
	private notify() {
		this.revision++;
		this.subscribers.forEach((fn) => fn());
	}
	private store(action: () => Promise<void>) {
		const next = this.written.then(action, action);
		this.written = next.catch(() => {});
		return next;
	}
	async publicJSON<T>(
		suffix: string,
		body?: object,
		signal?: AbortSignal,
	): Promise<T> {
		return readData<T>(
			await serviceFetch(this.origin, "/api/v1" + suffix, {
				signal,
				method: body ? "POST" : "GET",
				body: body ? JSON.stringify(body) : undefined,
			}),
		);
	}
	async acceptLogin(data: LoginResponse) {
		const generation = ++this.generation;
		await this.install(data, generation);
	}
	private async install(data: LoginResponse, generation: number) {
		if (
			!data.refreshToken ||
			!data.accessToken ||
			!data.sessionID ||
			!data.user?.id
		) {
			throw new Error("服务未返回完整的移动端会话，请检查服务版本");
		}
		const secret = data.refreshToken;
		await this.store(async () => {
			if (generation !== this.generation) return;
			await SecureStore.setItemAsync(this.secretKey, secret, secureOptions);
			if (generation !== this.generation) return;
			if (this.sid !== data.sessionID || this.profile?.id !== data.user.id) {
				clearSessionReads(this);
			} else if (this.profile.role !== data.user.role) {
				invalidateSessionReads(this, ["providerAccess"]);
			}
			this.token = data.accessToken;
			this.sid = data.sessionID;
			this.profile = data.user;
			this.notify();
		});
	}
	refresh = async (rejected?: string) => {
		const token = await this.auth.recoverAccessToken(rejected ?? "");
		return token && this.token
			? { accessToken: this.token, sessionID: this.sid }
			: null;
	};
	private async readProfile(init?: RequestInit) {
		const generation = this.generation;
		const { user } = await readData<{ user: AuthUserResponse }>(
			await this.request("/api/v1/me", init),
		);
		if (generation !== this.generation || !user || user.id !== this.profile?.id)
			throw new Error("当前会话已更改");
		if (this.profile.role !== user.role) invalidateSessionReads(this, ["providerAccess"]);
		this.profile = user;
		this.notify();
		return user;
	}
	reloadUser() {
		return this.readProfile();
	}
	updateProfile(change: import("@deeix/api-contract").PatchMeRequest) {
		return this.readProfile({ method: "PATCH", body: JSON.stringify(change) });
	}
	setLocale(locale: MobileLocale) {
		return this.readProfile({ method: "PATCH", body: JSON.stringify({ locale }) });
	}
	request = async (path: string, init: RequestInit = {}): Promise<Response> => {
		const generation = this.generation;
		const execute = async (token: string) => {
			if (generation !== this.generation || !token)
				throw new Error("当前会话已结束");
			const response = await serviceFetch(this.origin, path, init, token);
			if (response.status === 401) {
				const details = (await response
					.json()
					.catch(() => null)) as ErrorPayload | null;
				throw new ServiceError(
					401,
					details?.errorCode ?? "",
					details?.errorMsg || "请重新登录",
				);
			}
			return response;
		};
		const response = await this.auth.withAuthRetry({
			execute,
			accessToken: this.token,
			resolveAbort: () =>
				init.signal?.aborted || generation !== this.generation
					? new Error("请求已取消")
					: null,
		});
		const method = (init.method || "GET").toUpperCase();
		if (response.ok && generation === this.generation && method !== "GET" && method !== "HEAD") {
			if (/^\/api\/v1\/(?:me\/model-providers|admin\/(?:llm|billing|model-providers|permission-groups|settings))(?:[/?]|$)/.test(path)) {
				this.modelCatalogRevision++;
			}
			if (/^\/api\/v1\/conversation-projects(?:[/?]|$)/.test(path)) {
				invalidateSessionReads(this, ["projects"]);
			}
			if (/^\/api\/v1\/(?:admin\/)?announcements(?:[/?]|$)/.test(path)) {
				invalidateSessionReads(this, ["announcements", "announcementBadge"]);
			}
			if (/^\/api\/v1\/admin\/(?:permission-groups|settings|users)(?:[/?]|$)/.test(path)) {
				invalidateSessionReads(this, ["providerAccess"]);
			}
			if (/^\/api\/v1\/admin\/settings(?:[/?]|$)/.test(path)) {
				invalidateSessionReads(this, ["featurePolicy", "speechCapabilities"]);
			}
		}
		return response;
	};
	async clear() {
		++this.generation;
		clearSessionReads(this);
		this.token = "";
		this.sid = "";
		this.profile = null;
		const cleared = this.store(() =>
			SecureStore.deleteItemAsync(this.secretKey),
		);
		this.notify();
		await cleared;
	}
	async logout() {
		const token = this.token;
		const generation = this.generation;
		// Start revocation before clearing. Local sign-out works even when offline.
		if (token)
			void serviceFetch(
				this.origin,
				"/api/v1/auth/logout",
				{ method: "POST" },
				token,
			).catch(() => {});
		if (generation === this.generation) await this.clear();
	}
}
