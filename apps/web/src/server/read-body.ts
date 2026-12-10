/** The start of a stream, up to `max` bytes, and whether there was more: never more than one chunk past `max` is read. */
export async function readUpTo(stream: ReadableStream<Uint8Array> | null, max: number): Promise<{ bytes: Buffer; cut: boolean }> {
  if (!stream) {
    return { bytes: Buffer.alloc(0), cut: false };
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size <= max) {
    const { done, value } = await reader.read();
    if (done) {
      return { bytes: Buffer.concat(chunks), cut: false };
    }
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  return { bytes: Buffer.concat(chunks).subarray(0, max), cut: true };
}

/**
 * A request's body, or null when it's over `max` bytes (answer 413): refused on its Content-Length, or cut off once the
 * stream passes `max` (a chunked body has no Content-Length). Anyone can post to a webhook, so receivers read their body
 * here, before any signature or JSON work: an endless upload costs at most `max` bytes, not the server's memory.
 */
export async function readBody(request: Request, max: number): Promise<Buffer | null> {
  if (Number(request.headers.get("content-length")) > max) {
    return null;
  }
  const { bytes, cut } = await readUpTo(request.body, max);
  return cut ? null : bytes;
}
