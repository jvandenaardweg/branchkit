import type { NextRequest } from "next/server";
import type { ActionEvent, ActionRequest } from "@/lib/action-types";
import { runAction } from "@/lib/actions";

export const dynamic = "force-dynamic";

function sse(event: ActionEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

export async function POST(request: NextRequest) {
  let body: ActionRequest;
  try {
    body = (await request.json()) as ActionRequest;
  } catch {
    return new Response("invalid body", { status: 400 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // Guard every controller op: once the client disconnects the stream is
      // closed and enqueue/close throw "controller is closed".
      const safeEnqueue = (event: ActionEvent) => {
        try {
          controller.enqueue(encoder.encode(sse(event)));
        } catch {
          // stream already closed by the consumer
        }
      };
      try {
        for await (const event of runAction(body, request.signal)) {
          safeEnqueue(event);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "action failed";
        safeEnqueue({ type: "error", data: message });
        safeEnqueue({ type: "exit", data: "1" });
      } finally {
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
