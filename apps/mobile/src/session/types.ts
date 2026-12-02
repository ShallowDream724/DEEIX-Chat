import type { AuthUserResponse } from "@deeix/api-contract";

export type MobileLocale = "en-US" | "zh-CN";

/** The session is bound to one server. Only the host retains the refresh token. */
export interface MobileSession {
	readonly origin: string;
	readonly user: AuthUserResponse;
	readonly accessToken: string;
	readonly sessionID: string;
	request(path: string, init?: RequestInit): Promise<Response>;
	setLocale(locale: MobileLocale): Promise<AuthUserResponse>;
}
