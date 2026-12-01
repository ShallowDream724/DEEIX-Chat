import * as Crypto from "expo-crypto";
import * as Browser from "expo-web-browser";
import type {
	LoginResponse,
	ProviderAuthBridgeStartResponse,
} from "@deeix/api-contract";
import type { SessionHost } from "./host";

const clientID = "com.deeix.chat.native";
const redirectURI = "com.deeix.chat:/oauth/callback";
const randomValue = () =>
	Array.from(Crypto.getRandomBytes(32), (v) =>
		v.toString(16).padStart(2, "0"),
	).join("");

export async function providerLogin(
	host: SessionHost,
	slug: string,
	intent: "login" | "register" = "login",
) {
	const verifier = randomValue();
	const state = randomValue();
	const digest = await Crypto.digestStringAsync(
		Crypto.CryptoDigestAlgorithm.SHA256,
		verifier,
		{ encoding: Crypto.CryptoEncoding.BASE64 },
	);
	const path = "/auth/providers/" + encodeURIComponent(slug);
	const data = await host.publicJSON<ProviderAuthBridgeStartResponse>(
		path + "/authorize",
		{
			clientID,
			redirectURI,
			codeChallenge: digest
				.replace(/=/g, "")
				.replace(/\+/g, "-")
				.replace(/\//g, "_"),
			clientState: state,
			intent,
			next: "/chat",
		},
	);
	const authorize = new URL(data.authorizationURL);
	if (authorize.protocol !== "https:" && authorize.origin !== host.origin)
		throw new Error("登录服务返回了无效地址");
	const result = await Browser.openAuthSessionAsync(
		authorize.href,
		redirectURI,
	);
	if (result.type !== "success") return null;
	const callback = new URL(result.url);
	const grant = callback.searchParams.get("grant");
	if (
		callback.protocol !== "com.deeix.chat:" ||
		callback.host ||
		callback.pathname !== "/oauth/callback" ||
		callback.searchParams.get("provider") !== slug ||
		callback.searchParams.get("state") !== state ||
		!grant
	) {
		throw new Error("登录回调与当前请求不匹配");
	}
	return host.publicJSON<LoginResponse>(path + "/exchange", {
		clientID,
		grant,
		codeVerifier: verifier,
	});
}
