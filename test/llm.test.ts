import { describe, expect, it } from "vitest";
import { dedupeChunk, parseExtraction } from "../src/llm";

describe("dedupeChunk", () => {
  it("drops the OpenAI copy of the text when the native field is present", () => {
    const line = 'data: {"response":"Hello","choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}';
    const out = JSON.parse(dedupeChunk(line).slice(6));
    expect(out.response).toBe("Hello");
    expect(out.choices[0].delta.content).toBeUndefined();
    expect(out.choices[0].finish_reason).toBeNull();
  });
  it("keeps OpenAI-only chunks and non-JSON lines as they are", () => {
    const openai = 'data: {"choices":[{"delta":{"content":"Hi"}}]}';
    expect(dedupeChunk(openai)).toBe(openai);
    expect(dedupeChunk("data: [DONE]")).toBe("data: [DONE]");
    expect(dedupeChunk("")).toBe("");
  });
});

describe("parseExtraction", () => {
  it("reads JSON wrapped in a code fence", () => {
    const got = parseExtraction('```json\n{"city":"Udaipur","guests":250,"events":null}\n```');
    expect(got?.city).toBe("Udaipur");
    expect(got?.guests).toBe(250);
  });
  it("keeps the other fields when one has the wrong type", () => {
    const got = parseExtraction('{"city":"Jaipur","guests":"about 300"}') as Record<string, unknown>;
    expect(got.city).toBe("Jaipur");
  });
  it("returns null when there is no JSON", () => {
    expect(parseExtraction("Sorry, I can't help with that.")).toBeNull();
  });
});
