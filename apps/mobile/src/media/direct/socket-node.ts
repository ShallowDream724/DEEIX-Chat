// Node harness socket that honours handshake headers. Node's built-in WebSocket
// drops the constructor's headers argument, which both channels require.
// `ws` is only a transitive dependency, so the module is resolved by the caller
// (probe tests import it explicitly and pass it in).
type NodeSocketLike = new (url: string, protocols: string[], options: { headers: Record<string, string>; perMessageDeflate: boolean }) => unknown;

export function nodeSocketFactoryWith(NodeSocket: NodeSocketLike) {
  return ({ url, protocols, headers }: { url: string; protocols?: string[]; headers?: Record<string, string> }) =>
    new NodeSocket(url, protocols ?? [], { headers: headers ?? {}, perMessageDeflate: false }) as WebSocket;
}
