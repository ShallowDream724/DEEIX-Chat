import type { PictureFrame } from './picture-file';

export function containPicture(viewport: PictureFrame, picture: { width: number; height: number }): PictureFrame {
  const scale = Math.min(viewport.width / picture.width, viewport.height / picture.height);
  const width = picture.width * scale;
  const height = picture.height * scale;
  return {
    x: viewport.x + (viewport.width - width) / 2,
    y: viewport.y + (viewport.height - height) / 2,
    width,
    height,
  };
}

export function pictureOrigin(target: PictureFrame, frame: PictureFrame | undefined, window: { width: number; height: number }) {
  const compatible = frame && [frame.x, frame.y, frame.width, frame.height].every(Number.isFinite) &&
    frame.width > 0 && frame.height > 0 &&
    frame.x + frame.width > 0 && frame.y + frame.height > 0 && frame.x < window.width && frame.y < window.height;
  if (!compatible) return { x: 0, y: 0, scale: 0.94 };

  return {
    x: frame.x + frame.width / 2 - (target.x + target.width / 2),
    y: frame.y + frame.height / 2 - (target.y + target.height / 2),
    scale: Math.min(1, frame.width / target.width, frame.height / target.height),
  };
}
