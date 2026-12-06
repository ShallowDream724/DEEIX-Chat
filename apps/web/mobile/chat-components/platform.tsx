import * as React from "react";
import type { ComponentEvent } from "../../../mobile/src/chat/components/component-protocol";
import type { ImageDisplaySource } from "@/shared/hooks/use-image-display-source";
export { resolveMarkdownImageDownloadName } from "@/shared/lib/markdown-image-name";

let channel = "";
declare global {
  // biome-ignore lint/style/useConsistentTypeDefinitions: Window augmentation requires interface merging.
  interface Window {
    ReactNativeWebView?: { postMessage: (message: string) => void };
  }
}
export function bindChannel(value: string) {
  if (!channel) channel = value;
  return channel === value;
}

export function emit(event: ComponentEvent) {
  if (channel) window.ReactNativeWebView?.postMessage(JSON.stringify({ channel, ...event }));
}

export const ImageSources = React.createContext<Readonly<Record<string, string>>>({});
export const pendingImageSources = new Set<string>();

// File credentials stay in the native client. Images referenced by public URL
// are ordinary <img> requests and receive no DEEIX authorization headers.
export function useImageDisplaySource(src?: string): ImageDisplaySource {
  const images = React.useContext(ImageSources);
  const resolvedSrc = src ?? "";
  const isFile = /^(?:https?:\/\/[^/]+)?\/api\/v1\/files\/[^/?#]+\/content(?:[?#]|$)/i.test(resolvedSrc);
  const provided = Object.hasOwn(images, resolvedSrc);
  React.useEffect(() => {
    if (isFile && !provided && !pendingImageSources.has(resolvedSrc)) {
      pendingImageSources.add(resolvedSrc);
      emit({ type: "image", url: resolvedSrc });
    }
    if (provided) pendingImageSources.delete(resolvedSrc);
  }, [isFile, provided, resolvedSrc]);
  const displaySrc = provided ? images[resolvedSrc] : isFile || resolvedSrc.startsWith("/") ? "" : resolvedSrc;
  return { displaySrc, resolvedSrc, protectedSrc: isFile ? resolvedSrc : null, fetchFailed: !displaySrc && (provided || !isFile) };
}

export async function writeClipboardText(text: string): Promise<void> {
  emit({ type: "copy", text });
}

export async function downloadMarkdownImageSource(url: string, fileName: string): Promise<void> {
  emit({ type: "downloadImage", url, fileName });
}

export function downloadBlob(blob: Blob, fileName: string) {
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result === "string") emit({ type: "download", dataURL: reader.result, fileName });
  };
  reader.readAsDataURL(blob);
}
