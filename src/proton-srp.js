// Proton SRP-6a crypto, split out of provider-integrations so the math is testable offline.
// ponytail: SRP handshake built from reverse-engineered docs, unverified against a live account — test with real credentials
//
// Math (from ProtonMail/go-srp, used by gluetun, and @protontech/crypto — the web client's
// own implementation; bcryptjs is the exact library @protontech/crypto uses):
//   x = expandHash(bcrypt(password, "$2y$10$" + dotSlashB64(salt || "proton")) || N)
//   A = g^a mod N,  k = expandHash(LE(2) || N) mod N,  u = expandHash(A || B) as LE int
//   S = (B - k*g^x)^(u*x + a) mod N
//   M1 = expandHash(A || B || S),  M2 = expandHash(A || M1 || S)
// All wire numbers are 256-byte little-endian. expandHash = SHA512(x||0)||SHA512(x||1)||SHA512(x||2)||SHA512(x||3).
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const SRP_BYTES = 256; // 2048-bit modulus

function bigIntFromLE(bytes) {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}

function bigIntToLE(num, byteLength) {
  const out = Buffer.alloc(byteLength);
  for (let i = 0; i < byteLength; i++) { out[i] = Number(num & 0xffn); num >>= 8n; }
  return out;
}

function expandHash(data) {
  const parts = [];
  for (let i = 0; i < 4; i++) {
    parts.push(crypto.createHash('sha512').update(Buffer.concat([data, Buffer.from([i])])).digest());
  }
  return Buffer.concat(parts);
}

function modExp(base, exponent, modulus) {
  let result = 1n;
  base %= modulus;
  while (exponent > 0n) {
    if (exponent & 1n) result = (result * base) % modulus;
    base = (base * base) % modulus;
    exponent >>= 1n;
  }
  return result;
}

function mod(a, m) { const r = a % m; return r < 0n ? r + m : r; }

// Strip PGP clearsign armor + signature. The OpenPGP signature check (done by Proton's own
// clients) is skipped: the modulus arrives over TLS from api.protonvpn.ch — the same trust
// domain that supplies the SRP session. Reimplementing OpenPGP verification would need a
// dependency; TLS already binds the response to the host.
function pgpClearSignedToBytes(signed) {
  const match = String(signed).match(
    /-----BEGIN PGP SIGNED MESSAGE-----\r?\n(?:[^\r\n]*\r?\n)*\r?\n([\s\S]*?)\r?\n-----BEGIN PGP SIGNATURE-----/
  );
  if (!match) throw new Error('malformed PGP clearsigned modulus');
  return Buffer.from(match[1].replace(/\s/g, ''), 'base64');
}

// Proton v3/v4 password digest. The API Salt (10 bytes) + "proton" form the 16-byte bcrypt
// salt, dot-slash encoded (the standard bcrypt base64 alphabet) under a $2y$10$ prefix.
function protonHashPassword(password, version, saltB64, modulus) {
  if (version !== 3 && version !== 4) throw new Error(`unsupported Proton auth version ${version} (expected 3 or 4)`);
  const salt = Buffer.from(saltB64, 'base64');
  const bcryptSalt = bcrypt.encodeBase64(new Uint8Array(Buffer.concat([salt, Buffer.from('proton')])), 16);
  const crypted = bcrypt.hashSync(password, `$2y$10$${bcryptSalt}`);
  return expandHash(Buffer.concat([Buffer.from(crypted, 'latin1'), modulus])); // x
}

// Client-side SRP proofs; returns A (clientEphemeral), M1 (clientProof), M2 (expectedServerProof),
// all 256-byte little-endian.
function protonGenerateProofs(modulus, xBytes, serverEphemeralBytes) {
  if (modulus.length !== SRP_BYTES || serverEphemeralBytes.length !== SRP_BYTES) {
    throw new Error(`unexpected SRP parameter size (modulus ${modulus.length}, ephemeral ${serverEphemeralBytes.length})`);
  }
  const N = bigIntFromLE(modulus);
  const g = 2n;
  const B = bigIntFromLE(serverEphemeralBytes);
  // go-srp checkParams: B = 0 or B = N yields S = 0 — reject both (malicious/glitched server)
  if (B === 0n || B % N === 0n) throw new Error('invalid server ephemeral');

  const k = bigIntFromLE(expandHash(Buffer.concat([bigIntToLE(g, SRP_BYTES), modulus]))) % N;
  const x = bigIntFromLE(xBytes);
  const Nminus1 = N - 1n;

  let a, A, u;
  do {
    a = bigIntFromLE(crypto.randomBytes(SRP_BYTES));
    A = modExp(g, a, N);
    u = bigIntFromLE(expandHash(Buffer.concat([bigIntToLE(A, SRP_BYTES), serverEphemeralBytes])));
  } while (A === 0n || u === 0n);

  const kgx = mod(k * modExp(g, x, N), N);
  const S = modExp(mod(B - kgx, N), mod(u * x + a, Nminus1), N);
  const aBytes = bigIntToLE(A, SRP_BYTES);
  const sBytes = bigIntToLE(S, SRP_BYTES);
  const M1 = expandHash(Buffer.concat([aBytes, serverEphemeralBytes, sBytes]));
  const M2 = expandHash(Buffer.concat([aBytes, M1, sBytes]));
  return { clientEphemeral: aBytes, clientProof: M1, expectedServerProof: M2 };
}

module.exports = {
  bigIntFromLE,
  bigIntToLE,
  expandHash,
  modExp,
  pgpClearSignedToBytes,
  protonHashPassword,
  protonGenerateProofs,
};
