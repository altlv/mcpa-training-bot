/**
 * Cursor pagination, as the 2026-07-28 spec describes it (server/utilities/pagination).
 *
 *  - The SERVER picks the page size; a client can only send back the cursor it was given.
 *  - A cursor is opaque to the client. Here it names the last item already sent, not an offset:
 *    an offset would skip or repeat an item whenever something earlier in the list came or went.
 *  - No server memory is involved. The HTTP entry builds a new server for every request, so
 *    the cursor has to carry everything needed to continue.
 *  - A cursor this server did not issue is answered with -32602, never with page one:
 *    silently starting again would send a client round in circles.
 */
import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";

const PREFIX = "after:";

const encode = (key: string): string => Buffer.from(PREFIX + key, "utf8").toString("base64url");

/** The key inside a cursor, or undefined when we did not write it. */
function decode(cursor: string): string | undefined {
  const text = Buffer.from(cursor, "base64url").toString("utf8");
  // Node's decoder skips characters it does not know, so only an exact round trip counts.
  if (!text.startsWith(PREFIX) || encode(text.slice(PREFIX.length)) !== cursor) return undefined;
  return text.slice(PREFIX.length);
}

export type Page<T> = { items: T[]; nextCursor?: string };

export function paginate<T>(all: readonly T[], keyOf: (item: T) => string, size: number, cursor?: string): Page<T> {
  let start = 0;
  // Compared with undefined, not tested for truth: "" is a cursor too, just not one of ours.
  if (cursor !== undefined) {
    const last = decode(cursor);
    const at = last === undefined ? -1 : all.findIndex((item) => keyOf(item) === last);
    if (at === -1) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid cursor: start again without one", { cursor });
    }
    start = at + 1;
  }
  const items = all.slice(start, start + size);
  const last = items.at(-1);
  const more = start + size < all.length;
  return { items, ...(more && last !== undefined ? { nextCursor: encode(keyOf(last)) } : {}) };
}
