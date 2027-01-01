// Chat API route: takes the user's message, asks the grid AI gateway for a
// reply, persists the exchange to Mongo, and returns the reply.
//
// The AI call uses @cloudgrid-io/runtime with ZERO config — no API key. The SDK
// reads the gateway URL from RUNTIME_GATEWAY_URL (injected by the grid) all on
// its own, so it only works inside an app on the grid (or under `grid dev`). No
// key is needed for managed AI; do not reference the env var yourself.
import { NextResponse } from "next/server";
import { runtime, GridAIError } from "@cloudgrid-io/runtime";
import { getDb } from "../../../lib/db.js";

// Never cache — always generate/persist live.
export const dynamic = "force-dynamic";

async function messages() {
  const db = await getDb();
  return db.collection("messages");
}

// Turn a busy or unavailable AI gateway into a clear answer instead of an
// unhandled 500. 429: RATE_LIMITED (or an AI usage limit was reached).
// 5xx (503 or another 5xx): AI_UNAVAILABLE, temporary. Anything else is rethrown.
function aiErrorResponse(err) {
  if (!(err instanceof GridAIError)) return null;
  if (err.status === 429) {
    const error = err.code === "RATE_LIMITED"
      ? "The AI is busy. Try again in a moment."
      : "The AI usage limit was reached. Try again later.";
    return NextResponse.json({ error, code: err.code }, { status: 429 });
  }
  if (err.status >= 500) {
    return NextResponse.json(
      { error: "The AI is unavailable right now. Try again shortly.", code: err.code },
      { status: 503 },
    );
  }
  return null;
}

// POST /api/chat — body { message: string }. Returns { reply: string }.
export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const text = typeof body.message === "string" ? body.message.trim() : "";
  if (!text) {
    return NextResponse.json({ error: "message is required" }, { status: 400 });
  }

  // 1. Ask the grid AI gateway (zero-config in-grid identity — no key). Chat
  //    expects a model; it returns { text }.
  //    A failed call throws GridAIError with the gateway's status and code.
  let reply;
  try {
    ({ text: reply } = await runtime.ai.chat({
      model: "claude-haiku",
      messages: [{ role: "user", content: text }],
    }));
  } catch (err) {
    const answer = aiErrorResponse(err);
    if (answer) return answer;
    throw err;
  }

  // 2. Persist the exchange so the conversation survives refresh.
  const col = await messages();
  const now = new Date();
  await col.insertMany([
    { role: "user", content: text, createdAt: now },
    { role: "assistant", content: reply, createdAt: new Date(now.getTime() + 1) },
  ]);

  // 3. Return the reply.
  return NextResponse.json({ reply });
}

// GET /api/chat — the stored conversation, oldest first.
export async function GET() {
  const col = await messages();
  const history = await col.find({}).sort({ createdAt: 1 }).toArray();
  return NextResponse.json(
    history.map((m) => ({ id: m._id.toString(), role: m.role, content: m.content })),
  );
}
