import * as Crypto from "expo-crypto";
import * as Browser from "expo-web-browser";
import type {
	LoginResponse,
	ProviderAuthBridgeStartResponse,
} from "@deeix/api-contract";
import { readData, type SessionHost } from "./host";
import { httpOrigin } from "../workspace/workspaceRoutes";

type BrowserTheme = { surface: string; accent: string };

const clientID = "com.deeix.chat.native";
const redirectURI = "com.deeix.chat:/oauth/callback";
const randomValue = () =>
	Array.from(Crypto.getRandomBytes(32), (v) =>
		v.toString(16).padStart(2, "0"),
	).join("");

async function authorizeProvider(
	host: SessionHost,
	slug: string,
	start: (body: object) => Promise<ProviderAuthBridgeStartResponse>,
	attributes: object,
	colors: BrowserTheme,
) {
	const verifier = randomValue();
	const state = randomValue();
	const digest = await Crypto.digestStringAsync(
		Crypto.CryptoDigestAlgorithm.SHA256,
		verifier,
		{ encoding: Crypto.CryptoEncoding.BASE64 },
	);
	const data = await start({
		clientID,
		redirectURI,
		codeChallenge: digest
			.replace(/=/g, "")
			.replace(/\+/g, "-")
			.replace(/\//g, "_"),
		clientState: state,
		...attributes,
	});
	const origin = httpOrigin(data.authorizationURL);
	if (!origin || (!origin.startsWith("https://") && origin !== host.origin))
		throw new Error("登录服务返回了无效地址");
	const result = await Browser.openAuthSessionAsync(
		data.authorizationURL,
		redirectURI,
		{ createTask: false, toolbarColor: colors.surface, controlsColor: colors.accent, showTitle: true },
	);
	if (result.type !== "success") return null;
	const [route, query] = result.url.split("?", 2);
	const callback = new URLSearchParams(query);
	const grant = callback.get("grant");
	if (
		route !== redirectURI ||
		result.url.includes("#") ||
		callback.get("provider") !== slug ||
		callback.get("state") !== state ||
		!grant
	) {
		throw new Error("登录回调与当前请求不匹配");
	}
	return {
		clientID,
		grant,
		codeVerifier: verifier,
	};
}

export async function providerLogin(
	host: SessionHost,
	slug: string,
	intent: "login" | "register",
	colors: BrowserTheme,
) {
	const path = "/auth/providers/" + encodeURIComponent(slug);
	const payload = await authorizeProvider(host, slug,
		(body) => host.publicJSON(path + "/authorize", body),
		{ intent, next: "/chat" }, colors);
	return payload ? host.publicJSON<LoginResponse>(path + "/exchange", payload) : null;
}

export async function bindIdentityProvider(host: SessionHost, slug: string, colors: BrowserTheme) {
	const sessionID = host.sessionID;
	const path = "/api/v1/me/identities/providers/" + encodeURIComponent(slug);
	const post = async <T>(suffix: string, body: object) =>
		readData<T>(await host.request(path + suffix, { method: "POST", body: JSON.stringify(body) }));
	const payload = await authorizeProvider(host, slug,
		(body) => post("/authorize", body),
		{ next: "/settings/account" }, colors);
	if (!payload || sessionID !== host.sessionID) return false;
	await post("/exchange", payload);
	return true;
}
