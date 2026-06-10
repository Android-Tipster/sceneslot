// SceneSlot license — offline deterministic Pro keys.
// Format: SCENESLOT-XXXX-XXXX-XXXX (Crockford base32). The last group is an
// FNV-1a checksum of the first two groups plus a product salt. Honest note:
// this is client-side gating for an indie tool, not DRM.

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32
const SALT = 'sceneslot-v1-full-cast-no-waiting';

export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function toBase32(n, len) {
  let out = '';
  for (let i = 0; i < len; i++) {
    out = ALPHABET[n % 32] + out;
    n = Math.floor(n / 32);
  }
  return out;
}

export function checksumGroup(body) {
  return toBase32(fnv1a(body + SALT), 4);
}

export function normalizeKey(key) {
  return String(key || '').toUpperCase().replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0').replace(/[IL]/g, '1');
}

// 'SCENESLOT' after normalization: O maps to 0 and L maps to 1.
const NORM_PREFIX = 'SCENES10T';

// A valid key normalizes to the prefix + 12 chars whose last 4 are the checksum.
export function verifyKey(key) {
  const norm = normalizeKey(key);
  if (!norm.startsWith(NORM_PREFIX)) return false;
  const body = norm.slice(NORM_PREFIX.length);
  if (body.length !== 12) return false;
  if ([...body].some((c) => !ALPHABET.includes(c))) return false;
  return checksumGroup(body.slice(0, 8)) === body.slice(8);
}

// Mint a key from any seed string (used by the keygen script, not the app).
export function mintKey(seed) {
  const a = toBase32(fnv1a('a:' + seed + SALT), 4);
  const b = toBase32(fnv1a('b:' + seed + SALT), 4);
  return `SCENESLOT-${a}-${b}-${checksumGroup(a + b)}`;
}
