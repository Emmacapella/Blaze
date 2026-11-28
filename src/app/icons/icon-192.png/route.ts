import { ICON_192_PNG_BASE64 } from "@/lib/iconPng";

// Serves the 192×192 PWA icon at /icons/icon-192.png (bytes embedded in
// src/lib/iconPng.ts — the repo push pipeline is text-only, so the PNG
// cannot live in public/ as a binary file).
export function GET() {
  return new Response(Buffer.from(ICON_192_PNG_BASE64, "base64"), {
    headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400, immutable" },
  });
}
