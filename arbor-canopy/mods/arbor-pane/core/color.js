// Pure color helper, mirrored byte-for-byte in every Arbor mod (tests/arbor-v2-theme-alpha.test.js).
// Herdr theme tokens may already carry alpha (`border` is `#ffffff18` in graphite), so fading a
// token scales its own alpha rather than replacing it.

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function hexAlpha(hex, alpha) {
  if (typeof hex !== "string" || !HEX.test(hex)) return hex;
  let body = hex.slice(1);
  if (body.length <= 4) body = [...body].map((c) => c + c).join("");
  const own = body.length === 8 ? parseInt(body.slice(6), 16) : 255;
  const scaled = Math.round((own * parseInt(alpha, 16)) / 255);
  return `#${body.slice(0, 6)}${scaled.toString(16).padStart(2, "0")}`;
}
