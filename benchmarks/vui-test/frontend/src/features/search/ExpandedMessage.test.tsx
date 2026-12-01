import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { compactMessage, ExpandedMessage, readableMessage } from "./ExpandedMessage";

afterEach(cleanup);

it("starts with compact JSON and exposes readable and raw views", () => {
  const message = JSON.stringify({ message: "line one\nline two", nested: [{ literal: String.raw`path\new`, html: "<script>alert(1)</script>" }] }, null, 2);
  const formatted = readableMessage(message);
  expect(formatted).toContain('"line one\nline two"');
  expect(formatted).toContain(String.raw`path\new`);
  render(<ExpandedMessage value={message} />);
  const compact = JSON.stringify(JSON.parse(message));
  expect(compactMessage(message)).toBe(compact);
  expect(screen.getByLabelText("Компактное значение _msg").textContent).toBe(compact);
  expect(screen.getByRole("button", { name: "Развернуть JSON" }).getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Развернуть JSON" }));
  expect(screen.getByLabelText("Читаемое значение _msg").textContent).toBe(formatted);
  expect(document.querySelector("script")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Свернуть JSON" }));
  expect(screen.getByLabelText("Компактное значение _msg").textContent).toBe(compact);
  fireEvent.click(screen.getByRole("button", { name: "Исходное сообщение" }));
  expect(screen.getByLabelText("Исходное значение _msg").textContent).toBe(message);
});

it.each(["first\nsecond", String.raw`C:\new\test`, '{"message":"broken\\n"', '"scalar\\nstring"'])("preserves plain text and invalid or scalar JSON %s", (message) => {
  expect(readableMessage(message)).toBe(message);
  expect(compactMessage(message)).toBe(message);
});

it("offers exact original text and always copies it rather than the readable representation", async () => {
  const message = '{"message":"line one\\nline two"}';
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  render(<ExpandedMessage value={message} />);
  fireEvent.click(screen.getByRole("button", { name: "Копировать исходное сообщение" }));
  expect(writeText).toHaveBeenCalledWith(message);
  expect(await screen.findByText("Исходное сообщение скопировано")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Исходное сообщение" }));
  expect(screen.getByLabelText("Исходное значение _msg").textContent).toBe(message);
});
