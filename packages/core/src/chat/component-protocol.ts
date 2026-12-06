import type { UIComponentResponse } from '@deeix/api-contract';

export type UIBlockCatalogEntry = Pick<UIComponentResponse,
  'name' | 'version' | 'enabled' | 'rendererKind' | 'rendererSource' | 'description' | 'propsSchema'>;

export type ComponentState = Record<string, unknown>;

export type ComponentUpdate = {
  kind: 'deeix-ui' | 'deeix-widget';
  raw: string;
  streaming: boolean;
  complete?: boolean;
  expanded?: boolean;
  openTarget?: 'side-panel' | 'fullscreen';
  capture?: boolean;
  dark: boolean;
  preset?: string;
  fontScale: number;
  chatFont?: string;
  chatFontWeight?: string;
  locale?: string;
  busy?: boolean;
  canAsk?: boolean;
  state?: Readonly<Record<string, ComponentState>>;
  presentation?: Readonly<Record<string, unknown>>;
  catalog?: readonly UIBlockCatalogEntry[] | null;
  images?: Readonly<Record<string, string>>;
};

export type ComponentEvent =
  | { type: 'height'; height: number }
  | { type: 'captureReady' }
  | { type: 'error'; message: string }
  | { type: 'state'; blockID: string; state: ComponentState | null; title?: string }
  | { type: 'presentation'; value: Record<string, string[]> }
  | { type: 'expand'; blockID: string }
  | { type: 'ask' | 'prefill' | 'copy'; text: string }
  | { type: 'link' | 'image'; url: string }
  | { type: 'downloadImage'; url: string; fileName: string }
  | { type: 'download'; fileName: string; dataURL: string };
