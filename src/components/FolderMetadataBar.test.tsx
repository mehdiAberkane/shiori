import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FolderMetadataBar } from "./FolderMetadataBar";

describe("FolderMetadataBar ComicInfo display (SHI-67)", () => {
  it("renders series, number, title, writer, summary, and Manga RTL indicator as plain text", () => {
    render(
      <FolderMetadataBar
        folderName="Berserk_T01.cbz"
        rating={5}
        tags={["Seinen"]}
        tagColors={{}}
        comicInfo={{
          series: "Berserk",
          number: "1",
          title: "The Black Swordsman",
          writer: "Kentaro Miura",
          summary: "Dark fantasy epic.",
          year: 1990,
          readingDirection: "rtl",
        }}
        onChangeRating={vi.fn()}
        onAddTag={vi.fn()}
        onRemoveTag={vi.fn()}
      />,
    );

    expect(screen.getByText("Berserk #1")).toBeTruthy();
    expect(screen.getByText("The Black Swordsman")).toBeTruthy();
    expect(screen.getByText("Par Kentaro Miura")).toBeTruthy();
    expect(screen.getByText("Manga (droite → gauche)")).toBeTruthy();
    expect(screen.getByText("Dark fantasy epic.")).toBeTruthy();
  });
});
