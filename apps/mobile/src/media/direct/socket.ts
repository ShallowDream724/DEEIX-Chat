export type Inbound = { binary: true; bytes: Uint8Array } | { binary: false; event: Record<string, unknown> };

// Thin wrapper over the platform WebSocket. React Native's constructor accepts a
// headers option because there is no browser document origin. Node's built-in
// WebSocket silently ignores that argument, so a factory seam lets the Node
// harness swap in a client that really sends the headers.
//
// Only property handlers are used: the `ws` package used by the harness does not
// implement addEventListener on socket instances.
export type SocketOptions = {
  url: string;
  protocols?: string[];
  headers?: Record<string, string>;
  /** Only guards the opening handshake; reuse keeps the socket alive after it. */
  signal?: AbortSignal;
  openTimeout: number;
};

export type SocketFactory = (options: SocketOptions) => WebSocket;

const nativeFactory: SocketFactory = (options) => {
  const Native = WebSocket as unknown as new (url: string, protocols: string[], init: { headers: Record<string, string> }) => WebSocket;
  return new Native(options.url, options.protocols ?? [], { headers: options.headers ?? {} });
};

let factory: SocketFactory = nativeFactory;

/** Test seam. Passing undefined restores the platform constructor. */
export function setSocketFactory(next?: SocketFactory) {
  factory = next ?? nativeFactory;
}

export async function connect(options: SocketOptions) {
  const socket = factory(options);
  socket.binaryType = 'arraybuffer';
  // The abort signal is per attempt; a reused socket outlives the signal that
  // opened it, so it is tracked here and swapped by `setSignal`.
  let signal = options.signal;

  const inbox: Inbound[] = [];
  let wake: (() => void) | undefined;
  let failure: Error | undefined;
  let closed = false;
  const notify = () => {
    const resume = wake;
    wake = undefined;
    resume?.();
  };
  const pushText = (text: string) => {
    try {
      inbox.push({ binary: false, event: JSON.parse(text) as Record<string, unknown> });
    } catch {
      failure ??= new Error('语音服务返回了无法读取的消息');
    }
  };

  let settleOpen: (() => void) | undefined;
  let failOpen: ((error: Error) => void) | undefined;
  const openTimer = setTimeout(() => failOpen?.(new Error('连接语音服务超时')), options.openTimeout);

  // `ws` invokes this as (data) while the platform WebSocket passes an Event;
  // both shapes are accepted here.
  socket.onmessage = (event: MessageEvent | ArrayBuffer | Uint8Array | string) => {
    // Text frames are JSON control events, binary frames are protocol payload.
    // Keeping them distinct avoids guessing a shape on every message.
    const raw = event && typeof event === 'object' && 'data' in event ? event.data : event;
    // A ws binary frame is a Buffer (Uint8Array) and may still be UTF-8 JSON;
    // the gateway sends both on the same channel, so sniff rather than trust.
    if (typeof raw === 'string') {
      pushText(raw);
    } else if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
      const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      if (looksLikeJSON(bytes)) pushText(new TextDecoder().decode(bytes));
      else inbox.push({ binary: true, bytes });
    } else if (typeof Blob !== 'undefined' && raw instanceof Blob) {
      void raw.arrayBuffer().then((buffer) => {
        inbox.push({ binary: true, bytes: new Uint8Array(buffer) });
        notify();
      });
      return;
    }
    notify();
  };
  socket.onopen = () => {
    if (closed) {
      try { socket.close(); } catch { /* The peer may already have closed. */ }
      return;
    }
    settleOpen?.();
    notify();
  };
  socket.onerror = () => {
    failure ??= new Error('无法连接语音服务');
    failOpen?.(new Error('无法连接语音服务'));
    notify();
  };
  socket.onclose = () => {
    failure ??= new Error('语音连接已中断');
    failOpen?.(new Error('语音连接已中断'));
    notify();
  };

  await new Promise<void>((resolve, reject) => {
    const abortOpen = () => fail(new Error('录音已取消'));
    const settle = () => {
      settleOpen = undefined;
      failOpen = undefined;
      clearTimeout(openTimer);
      signal?.removeEventListener('abort', abortOpen);
      resolve();
    };
    const fail = (error: Error) => {
      settleOpen = undefined;
      failOpen = undefined;
      clearTimeout(openTimer);
      signal?.removeEventListener('abort', abortOpen);
      closed = true;
      try { socket.close(); } catch { /* The peer may already have closed. */ }
      reject(error);
    };
    if (socket.readyState === WebSocket.OPEN) return settle();
    settleOpen = settle;
    failOpen = fail;
    if (signal?.aborted) return abortOpen();
    signal?.addEventListener('abort', abortOpen, { once: true });
  });

  return {
    get isOpen() {
      return !closed && socket.readyState === WebSocket.OPEN;
    },
    send(bytes: Uint8Array) {
      if (closed || socket.readyState !== WebSocket.OPEN) throw new Error('语音连接已中断');
      // Copy into a stand-alone buffer: `ws` sends a Uint8Array view as a text
      // frame unless it is a plain ArrayBuffer-backed copy, and the gateway
      // rejects a text frame where it expects protobuf.
      socket.send(bytes.slice().buffer);
    },
    async receive(timeout: number) {
      const deadline = Date.now() + timeout;
      for (;;) {
        const next = inbox.shift();
        if (next) return next;
        if (failure) throw failure;
        if (signal?.aborted) throw new Error('录音已取消');
        if (closed) throw new Error('语音连接已中断');
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('等待语音服务超时');
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            wake = undefined;
            resolve();
          }, Math.min(remaining, 250));
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    },
    /** Waits for the next binary frame, skipping JSON control events. */
    async receiveBinary(timeout: number) {
      const deadline = Date.now() + timeout;
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('等待语音服务超时');
        const next = await this.receive(remaining);
        if (next.binary) return next.bytes;
      }
    },
    /**
     * Discards frames still buffered from a previous session on a reused socket.
     * Between two sessions anything queued belongs to the finished one, and a
     * leftover frame would otherwise be read as the reply to the next request.
     */
    drain() {
      inbox.length = 0;
    },
    close() {
      if (closed) return;
      closed = true;
      notify();
      try {
        socket.close();
      } catch {
        // The peer may already have closed.
      }
    },
    /** Re-arms cancellation for the next attempt on a reused socket. */
    setSignal(next: AbortSignal) {
      signal = next;
    },    /** A socket is reusable only while its socket is open and it never failed. */
    get usable() {
      return !closed && !failure;
    },
  };
}

export type Connection = Awaited<ReturnType<typeof connect>>;

// A payload beginning with '{' is the JSON control envelope; protobuf messages
// always start with a field tag byte below 0x80 and never with 0x7b.
function looksLikeJSON(bytes: Uint8Array) {
  return bytes.byteLength > 1 && bytes[0] === 0x7b;
}
