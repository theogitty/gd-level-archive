import assert from "node:assert/strict";
import { supabaseOffsetPage } from "./supabase-offset-pagination.mjs";

const source = new URL(
  "https://example.supabase.co/rest/v1/levels?select=level_id%2Ctitle&status=eq.pending&order=level_id.asc&limit=1000"
);
const first = supabaseOffsetPage(source, 0, 1000);
assert.equal(first.searchParams.get("select"), "level_id,title");
assert.equal(first.searchParams.get("status"), "eq.pending");
assert.equal(first.searchParams.get("order"), "level_id.asc");
assert.equal(first.searchParams.get("limit"), "1000");
assert.equal(first.searchParams.get("offset"), "0");

const second = supabaseOffsetPage(source, 1000, 1000);
assert.equal(second.searchParams.get("limit"), "1000");
assert.equal(second.searchParams.get("offset"), "1000");
assert.equal(source.searchParams.get("offset"), null, "The input URL must not be mutated.");
assert.equal(second.searchParams.has("Range"), false);
assert.equal(second.searchParams.has("range"), false);

assert.throws(() => supabaseOffsetPage(source, -1, 1000), RangeError);
assert.throws(() => supabaseOffsetPage(source, 0, 0), RangeError);
assert.throws(() => supabaseOffsetPage(source, 1.5, 100), RangeError);
assert.throws(() => supabaseOffsetPage(source, 0, Number.MAX_SAFE_INTEGER + 1), RangeError);

console.log("SELF-TEST PASSED: Supabase limit/offset pagination preserves filters, advances pages, avoids Range conflicts, and rejects invalid bounds.");
