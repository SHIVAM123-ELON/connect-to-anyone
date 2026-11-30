import assert from "node:assert/strict";
import test from "node:test";
import { isRandomCandidateCompatible } from "./random-matching.js";

test("anywhere preferences can match without profile locations", () => {
  assert.equal(isRandomCandidateCompatible("ANYWHERE", "ANYWHERE", null, null, false), true);
});

test("same-state matching requires matching non-empty states", () => {
  assert.equal(isRandomCandidateCompatible("SAME_STATE", "ANYWHERE", "Maharashtra", "maharashtra", false), true);
  assert.equal(isRandomCandidateCompatible("SAME_STATE", "ANYWHERE", "Maharashtra", "Gujarat", false), false);
  assert.equal(isRandomCandidateCompatible("SAME_STATE", "ANYWHERE", null, null, false), false);
});

test("both users' preferences must allow the match", () => {
  assert.equal(isRandomCandidateCompatible("ANYWHERE", "SAME_STATE", "Maharashtra", "Maharashtra", false), true);
  assert.equal(isRandomCandidateCompatible("ANYWHERE", "SAME_STATE", "Maharashtra", "Gujarat", false), false);
});

test("previously matched users are not matched again", () => {
  assert.equal(isRandomCandidateCompatible("ANYWHERE", "ANYWHERE", null, null, true), false);
});
