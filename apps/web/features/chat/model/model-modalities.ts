const MODEL_MODALITIES = ["text", "image", "pdf", "audio", "video", "document", "attachment"] as const;

export type ModelModality = (typeof MODEL_MODALITIES)[number];

export const MODALITY_ICON_NAMES = {
  text: "Type",
  image: "Image",
  pdf: "FileText",
  audio: "AudioLines",
  video: "Video",
  document: "Files",
  attachment: "Paperclip",
} as const satisfies Record<ModelModality, string>;

export type InputModalityLabels = {
  title: string;
  separator: string;
  names: Record<ModelModality, string>;
};

// Older servers omit the fields. Keep known modalities in canonical display order.
export function parseModelModalities(value: unknown): ModelModality[] {
  return Array.isArray(value) ? MODEL_MODALITIES.filter((modality) => value.includes(modality)) : [];
}

export function mediaModalities(modalities: readonly ModelModality[]): ModelModality[] {
  return modalities.filter((modality) => modality !== "text");
}

export function describeInputModalities(modalities: readonly ModelModality[], labels: InputModalityLabels): string | null {
  const visible = mediaModalities(modalities);
  return visible.length ? `${labels.title}${visible.map((modality) => labels.names[modality]).join(labels.separator)}` : null;
}
