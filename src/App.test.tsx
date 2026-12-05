import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "./App";

describe("App", () => {
  it("renders the Shiori home screen and supported formats", async () => {
    render(<App />);

    expect(screen.getByRole("heading", { name: /Shiori/i })).toBeTruthy();
    expect(await screen.findByText("v0.1.0")).toBeTruthy();
    expect(screen.getByText("gif")).toBeTruthy();
    expect(screen.getByText("webp")).toBeTruthy();
  });
});
