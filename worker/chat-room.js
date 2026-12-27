export class ChatRoom {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/broadcast" && request.method === "POST") {
      const payload = await request.text();
      this.broadcast(payload);
      return new Response("ok");
    }

    if (url.pathname !== "/connect" || request.headers.get("Upgrade") !== "websocket") {
      return new Response("Not found", { status: 404 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.state.acceptWebSocket(server);
    server.serializeAttachment({
      userId: request.headers.get("x-chatoid-user") || "",
      username: request.headers.get("x-chatoid-username") || "",
      displayName: request.headers.get("x-chatoid-display-name") || request.headers.get("x-chatoid-username") || "Someone"
    });
    const peers = this.state.getWebSockets().filter(peer => peer !== server).map(peer => peer.deserializeAttachment() || {}).filter(peer => peer.userId).map(peer => ({ userId: peer.userId, displayName: peer.displayName || peer.username }));
    server.send(JSON.stringify({ type: "presence_snapshot", users: peers }));
    this.broadcast(JSON.stringify({ type: "presence", userId: request.headers.get("x-chatoid-user") || "", online: true, displayName: request.headers.get("x-chatoid-display-name") || "" }));
    server.send(JSON.stringify({ type: "connected" }));
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(payload) {
    for (const socket of this.state.getWebSockets()) {
      try { socket.send(payload); } catch { try { socket.close(1011, "Delivery failed"); } catch {} }
    }
  }

  webSocketMessage(socket, message) {
    if (typeof message !== "string" || message.length > 1000) return;
    let data;
    try { data = JSON.parse(message); } catch { return; }
    if (data?.type !== "typing") return;
    const attachment = socket.deserializeAttachment() || {};
    this.broadcast(JSON.stringify({
      type: "typing",
      userId: attachment.userId,
      username: attachment.username,
      displayName: attachment.displayName || attachment.username || "Someone",
      active: Boolean(data.active)
    }));
  }

  webSocketClose(socket) {
    const attachment = socket.deserializeAttachment() || {};
    try { socket.close(); } catch {}
    const stillOnline = this.state.getWebSockets().some(peer => { const data = peer.deserializeAttachment() || {}; return data.userId && data.userId === attachment.userId; });
    if (attachment.userId && !stillOnline) this.broadcast(JSON.stringify({ type: "presence", userId: attachment.userId, online: false }));
  }

  webSocketError(socket) {
    this.webSocketClose(socket);
    try { socket.close(1011, "Socket error"); } catch {}
  }
}
