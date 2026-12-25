import { expect, it } from "vitest";
import { isModelFamily, newestModel } from "../src/shared/codexModels";

const listed = [
  "gpt-6.3-astra",
  "gpt-6.2-sol",
  "gpt-6-sol",
  "gpt-5.6-sol",
  "gpt-6.10-terra",
  "gpt-6.2-terra",
];

it.each([
  ["astra", "gpt-6.3-astra"],
  ["sol", "gpt-6.2-sol"],
  ["terra", "gpt-6.10-terra"],
  ["luna", undefined],
])("finds the newest %s by version", (family, model) => {
  expect(newestModel(family, listed)).toBe(model);
  expect(newestModel(family, [...listed].reverse())).toBe(model);
});

it("treats only bare family names as families", () => {
  expect(isModelFamily("sol")).toBe(true);
  expect(isModelFamily("gpt-6.2-sol")).toBe(false);
  expect(isModelFamily("")).toBe(false);
});
