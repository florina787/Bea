import { describe, expect, it } from "vitest";
import { resetDemo } from "../lib/storage";

describe("Delete all data", () => {
  it("also removes this tab's Muse conversations kept in sessionStorage", () => {
    localStorage.setItem("femora:v1:joy", "[]");
    sessionStorage.setItem("femora:v1:muse:conversations:bea", '[{"text":"private"}]');
    sessionStorage.setItem("unrelated", "keep");
    resetDemo();
    expect(localStorage.getItem("femora:v1:joy")).toBeNull();
    expect(sessionStorage.getItem("femora:v1:muse:conversations:bea")).toBeNull();
    expect(sessionStorage.getItem("unrelated")).toBe("keep");
  });
});
