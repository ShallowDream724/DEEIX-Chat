import { pathParam, resolveApiBaseURL } from "@/shared/api/http-client";
import { normalizeTrimmedString } from "@/shared/lib/string";
import { createGithubStyleAvatarSVG } from "./generated-avatar";

type AvatarSeedSource = {
  publicID?: string | null;
  username?: string | null;
  displayName?: string | null;
};

const GENERATED_AVATAR_PREFIX = "generated:github:";
const FILE_AVATAR_PREFIX = "file:";

export function createGeneratedGithubAvatarRef(variant: number) {
  return `${GENERATED_AVATAR_PREFIX}${Math.max(0, Math.trunc(variant))}`;
}

export function isGeneratedGithubAvatarRef(value: string) {
  return value.startsWith(GENERATED_AVATAR_PREFIX);
}

export function parseGeneratedGithubAvatarVariant(value: string) {
  if (!isGeneratedGithubAvatarRef(value)) {
    return null;
  }

  const parsedValue = Number.parseInt(value.slice(GENERATED_AVATAR_PREFIX.length), 10);
  if (!Number.isFinite(parsedValue) || parsedValue < 0) {
    return null;
  }

  return parsedValue;
}

export function createFileAvatarRef(fileID: string) {
  return `${FILE_AVATAR_PREFIX}${fileID.trim()}`;
}

export function parseFileAvatarID(value: string) {
  if (!value.startsWith(FILE_AVATAR_PREFIX)) {
    return null;
  }

  const fileID = value.slice(FILE_AVATAR_PREFIX.length).trim();
  return fileID.startsWith("file_") ? fileID : null;
}

export function generateAvatarVariant() {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const values = new Uint32Array(1);
    crypto.getRandomValues(values);
    return values[0] ?? Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);
  }

  return Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);
}

export function resolveAvatarSeed(source?: AvatarSeedSource) {
  return (
    normalizeTrimmedString(source?.publicID) ||
    normalizeTrimmedString(source?.username) ||
    normalizeTrimmedString(source?.displayName) ||
    "deeix-chat-user"
  );
}

export function createGithubStyleAvatar(seed: string, variant: number) {
  const svg = createGithubStyleAvatarSVG(seed, variant);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function resolveAvatarImageSrc(avatarURL: unknown, source?: AvatarSeedSource) {
  const normalizedAvatarURL = normalizeTrimmedString(avatarURL);
  const generatedVariant = parseGeneratedGithubAvatarVariant(normalizedAvatarURL);
  if (generatedVariant !== null) {
    return createGithubStyleAvatar(resolveAvatarSeed(source), generatedVariant);
  }

  const fileID = parseFileAvatarID(normalizedAvatarURL);
  const publicID = normalizeTrimmedString(source?.publicID);
  if (fileID && publicID) {
    return `${resolveApiBaseURL()}/api/v1/users/${pathParam(publicID)}/avatar?file=${pathParam(fileID)}`;
  }

  return normalizedAvatarURL;
}
