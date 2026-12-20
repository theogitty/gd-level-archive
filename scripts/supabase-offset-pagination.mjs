// Build Supabase/PostgREST pages with URL query parameters.
// Do not combine a non-zero Range header with a limit query parameter:
// PostgREST intersects them, which can create an invalid empty range (PGRST103).
export function supabaseOffsetPage(input, offset, limit) {
  const safeOffset = Number(offset);
  const safeLimit = Number(limit);
  if (!Number.isSafeInteger(safeOffset) || safeOffset < 0) {
    throw new RangeError("Supabase page offset must be a non-negative safe integer.");
  }
  if (!Number.isSafeInteger(safeLimit) || safeLimit < 1) {
    throw new RangeError("Supabase page limit must be a positive safe integer.");
  }

  const url = new URL(input instanceof URL ? input.toString() : String(input));
  url.searchParams.set("limit", String(safeLimit));
  url.searchParams.set("offset", String(safeOffset));
  return url;
}
