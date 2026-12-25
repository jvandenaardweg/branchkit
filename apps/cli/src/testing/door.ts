/**
 * A door to the server, for a command that is a process of its own: a test sees what is sent before the server gets it, and can
 * keep it.
 */
import { type AddressInfo, connect, createServer } from "node:net";

export interface Door {
  close(): Promise<void>;
  /** Called with everything that a client sends, before the server gets it: false shuts the door for that client. */
  lets: (text: string) => boolean;
  /** `url` through this door. */
  through(url: string): string;
}

export async function doorTo(url: string): Promise<Door> {
  const { hostname, port } = new URL(url);
  const server = createServer((client) => {
    const upstream = connect(Number(port), hostname);
    client.on("data", (chunk) => (door.lets(chunk.toString("latin1")) ? upstream.write(chunk) : client.destroy()));
    upstream.on("data", (chunk) => client.write(chunk));
    client.on("error", () => {}).on("close", () => upstream.destroy());
    upstream.on("error", () => {}).on("close", () => client.destroy());
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const door: Door = {
    close: () => new Promise((done) => server.close(() => done())),
    lets: () => true,
    through(to) {
      const through = new URL(to);
      through.host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
      return through.toString();
    },
  };
  return door;
}
