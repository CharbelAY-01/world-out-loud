import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { cleanup, configure } from "@testing-library/react";

// jsdom + full provider tree can be slow on a loaded CPU-only laptop; keep assertions, allow more time
configure({ asyncUtilTimeout: 5000 });

/** Inert WebSocket so live-event sockets opened by providers do not hit the network in unit tests. */
class InertWebSocket {
  static OPEN = 1;
  static instances: InertWebSocket[] = [];
  readyState = 0;
  bufferedAmount = 0;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: unknown[] = [];
  constructor(public url: string) {
    InertWebSocket.instances.push(this);
  }
  send(d: unknown) {
    this.sent.push(d);
  }
  close() {
    this.readyState = 3;
  }
}
vi.stubGlobal("WebSocket", InertWebSocket);

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.lang = "en";
  document.documentElement.style.fontSize = "";
});
