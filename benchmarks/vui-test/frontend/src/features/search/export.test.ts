import { describe, expect, it } from "vitest";
import { exportLimit, serializeExport } from "./export";

describe("message export formats", () => {
  it("preserves raw values and selected order, including numeric field names", () => {
    const event = { _time: "2026-09-13T00:00:00.123456Z", _msg: 'Привет, "мир"\nстрока', nested: { a: [1, false] }, empty: null, "2": "two", "1": "one", ignored: "secret" };
    const fields = ["2", "1", "_msg", "nested", "empty", "absent", "_time"];
    const output = serializeExport([event], fields, "jsonl");
    expect(output.startsWith('{"2":"two","1":"one","_msg":')).toBe(true);
    expect(output.split("\n")).toHaveLength(2);
    expect(JSON.parse(output)).toEqual({ "2": "two", "1": "one", _msg: event._msg, nested: event.nested, empty: null, _time: event._time });
    expect(serializeExport([event], ["_msg", "nested", "empty", "absent"], "csv")).toBe(
      '_msg,nested,empty,absent\r\n"Привет, ""мир""\nстрока","{""a"":[1,false]}",,\r\n',
    );
  });
  it("escapes CSV headers and preserves special own keys without inherited properties", () => {
    const event = JSON.parse('{"__proto__":"value","a,b":"x\\r\\ny"}');
    expect(serializeExport([event], ["__proto__", "a,b", "toString"], "csv")).toBe('__proto__,"a,b",toString\r\nvalue,"x\r\ny",\r\n');
    expect(serializeExport([event], ["__proto__"], "jsonl")).toBe('{"__proto__":"value"}\n');
  });
  it("exports empty results and rows with missing fields", () => {
    expect(serializeExport([], ["_time", "_msg"], "csv")).toBe("_time,_msg\r\n");
    expect(serializeExport([], ["_time", "_msg"], "jsonl")).toBe("");
    expect(serializeExport([{}], ["_time"], "jsonl")).toBe("{}\n");
  });
  it.each(["", " ", "10000", "10001", "99999999999999999999999999999"])("caps optional limit %j", (limit) => {
    expect(exportLimit(limit)).toBe(10000);
  });
  it.each(["0", "-1", "1.5", "NaN", "Infinity", "1e2", "foo"])("rejects invalid limit %j", (limit) => {
    expect(() => exportLimit(limit)).toThrow("положительным целым");
  });
  it("accepts positive integer limits", () => expect(exportLimit("1")).toBe(1));
});
