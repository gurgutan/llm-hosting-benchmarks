import { describe, expect, it } from "vitest";
import { appendFieldQuery, exactFieldQuery } from "./drilldown";

describe("exclusive field filter", () => {
  it.each([
    ["xray", "trace-42"], ["log:level", 'a"b\\c\n OR * | stats count()'],
    ["поле", "значение со словами"], ["x", ""], ["x", false], ["x", 0],
    ["__proto__", "constructor"],
  ])("quotes the original scalar %s without adding other conditions", (field, value) => {
    const query = exactFieldQuery(field, value)!;
    const fieldLiteral = JSON.stringify(field);
    expect(query.startsWith(`${fieldLiteral}:=`)).toBe(true);
    expect(JSON.parse(query.slice(fieldLiteral.length + 2))).toBe(String(value));
  });
  it("does not apply scalar exact syntax to the reserved stream selector", () => {
    expect(exactFieldQuery("_stream", '{app="api"}')).toBeNull();
  });
  it.each([null, undefined, {}, [], NaN, Infinity])("does not silently stringify unsupported values", (value) => {
    expect(exactFieldQuery("x", value)).toBeNull();
  });
});

describe("append field filter", () => {
  it("appends contradictions and duplicates without rewriting", () => {
    const positive = appendFieldQuery("", "service", "api", false);
    const negative = appendFieldQuery(positive, "service", "api", true);
    expect(negative).toBe('"service":="api" AND NOT "service":="api"');
    expect(appendFieldQuery(negative, "service", "api", false)).toBe(`${negative} AND ${positive}`);
  });
  it.each(["  ", "", "a OR (b AND c) | limit 5  "])("preserves existing text %s", (query) => {
    expect(appendFieldQuery(query, "x", "y", true)).toBe(
      `${query.trim() ? `${query} AND ` : ""}NOT "x":="y"`,
    );
  });
  it("leaves unsupported values unchanged", () => {
    expect(appendFieldQuery("*", "x", {}, false)).toBe("*");
  });
});
