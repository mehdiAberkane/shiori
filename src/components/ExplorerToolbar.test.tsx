import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EMPTY_FOLDER_FILTER } from "../lib/folderFilters";
import { ExplorerToolbar } from "./ExplorerToolbar";

describe("ExplorerToolbar combined filters (SHI-66)", () => {
  it("opens the combined filter panel, updates criteria, saves a named filter, and resets", () => {
    const onCombinedFilterChange = vi.fn();
    const onSaveFilter = vi.fn();

    const { rerender } = render(
      <ExplorerToolbar
        canGoBack={false}
        canGoForward={false}
        parentFolder={null}
        breadcrumb={[]}
        searchQuery=""
        searchInputRef={createRef<HTMLInputElement>()}
        sortMode="natural"
        sortDirection="asc"
        availableTags={["Seinen", "Action"]}
        onHistoryBack={vi.fn()}
        onHistoryForward={vi.fn()}
        onOpenFolder={vi.fn()}
        onSearchChange={vi.fn()}
        onClearSearch={vi.fn()}
        onSortModeChange={vi.fn()}
        onToggleSortDirection={vi.fn()}
        combinedFilter={{ ...EMPTY_FOLDER_FILTER, tags: [] }}
        onCombinedFilterChange={onCombinedFilterChange}
        onSaveFilter={onSaveFilter}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Filtres combinés/i }));

    fireEvent.change(screen.getByLabelText("Filtrer par état de lecture"), {
      target: { value: "unread" },
    });
    expect(onCombinedFilterChange).toHaveBeenCalledWith(
      expect.objectContaining({ status: "unread" }),
    );

    fireEvent.change(screen.getByLabelText("Filtrer par note minimale"), {
      target: { value: "4" },
    });
    expect(onCombinedFilterChange).toHaveBeenCalledWith(
      expect.objectContaining({ minRating: 4 }),
    );

    fireEvent.change(screen.getByLabelText("Filtrer par date d'ajout"), {
      target: { value: "30" },
    });
    expect(onCombinedFilterChange).toHaveBeenCalledWith(
      expect.objectContaining({ addedWithinDays: 30 }),
    );

    fireEvent.click(screen.getByLabelText("Favoris"));
    expect(onCombinedFilterChange).toHaveBeenCalledWith(
      expect.objectContaining({ favoritesOnly: true }),
    );

    fireEvent.click(screen.getByRole("button", { name: "#Seinen" }));
    expect(onCombinedFilterChange).toHaveBeenCalledWith(
      expect.objectContaining({ tags: ["Seinen"] }),
    );

    // Re-render with an active combined filter so Save & Reset controls appear
    const active = {
      status: "unread" as const,
      tags: ["Seinen"],
      minRating: 4,
      favoritesOnly: true,
      addedWithinDays: 30,
    };
    rerender(
      <ExplorerToolbar
        canGoBack={false}
        canGoForward={false}
        parentFolder={null}
        breadcrumb={[]}
        searchQuery=""
        searchInputRef={createRef<HTMLInputElement>()}
        sortMode="natural"
        sortDirection="asc"
        availableTags={["Seinen", "Action"]}
        onHistoryBack={vi.fn()}
        onHistoryForward={vi.fn()}
        onOpenFolder={vi.fn()}
        onSearchChange={vi.fn()}
        onClearSearch={vi.fn()}
        onSortModeChange={vi.fn()}
        onToggleSortDirection={vi.fn()}
        combinedFilter={active}
        onCombinedFilterChange={onCombinedFilterChange}
        onSaveFilter={onSaveFilter}
      />,
    );

    fireEvent.change(screen.getByLabelText("Nom du filtre à enregistrer"), {
      target: { value: "Non lus bien notés" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Enregistrer/i }));
    expect(onSaveFilter).toHaveBeenCalledWith("Non lus bien notés", active);

    fireEvent.click(screen.getByRole("button", { name: /Réinitialiser/i }));
    expect(onCombinedFilterChange).toHaveBeenCalledWith({
      ...EMPTY_FOLDER_FILTER,
      tags: [],
    });
  });
});
