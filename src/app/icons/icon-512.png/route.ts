import { ICON_512_PNG_BASE64 } from "@/lib/iconPng";

// Serves the 512×512 PWA icon at /icons/icon-512.png (see icon-192 route).
export function GET() {
  return new Response(Buffer.from(ICON_512_PNG_BASE64, "base64"), {
    headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400, immutable" },
  });
}
