import { NextResponse } from "next/server";
import { buildTopology } from "@/lib/topology";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const graph = await buildTopology();
    return NextResponse.json(graph);
  } catch (error) {
    const message = error instanceof Error ? error.message : "failed to build topology";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
