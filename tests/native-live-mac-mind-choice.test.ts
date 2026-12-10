import assert from "node:assert/strict";
import test from "node:test";
import { chooseMindRecall } from "../src/domains/bridge/mac/native-live-mac-mind-choice.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

test("choice: nothing below the floor, a second only when close to the first", () => {
  const row = (id: string, sem: number, lex = 0) => ({id, sem, lex});
  assert.deepEqual(chooseMindRecall([row(A, 0.79, 0.9)]), []);
  assert.deepEqual(chooseMindRecall([row(A, 0.9), row(B, 0.895), row(C, 0.89)]), [A, B]);
  assert.deepEqual(chooseMindRecall([row(A, 0.95, 0.5), row(B, 0.82)]), [A]);
  const crowd = Array.from({length: 9}, (_, i) => row(`crowd-${i}`, 0.87));
  assert.deepEqual(chooseMindRecall([...crowd, row(A, 0.89)]), [], "nothing stands out");
  assert.deepEqual(chooseMindRecall([...crowd, row(A, 0.93)]), [A]);
  assert.deepEqual(chooseMindRecall([...crowd, row(A, 0.904)]), [], "0.034 above the middle is not enough");
  assert.deepEqual(chooseMindRecall([...crowd, row(A, 0.906)]), [A], "0.036 above the middle is");
});
