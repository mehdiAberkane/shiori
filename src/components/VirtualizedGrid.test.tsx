import { fireEvent, render, screen } from "@testing-library/react";
import { memo } from "react";
import { describe, expect, it, vi } from "vitest";
import { VirtualizedGrid } from "./VirtualizedGrid";

interface DemoItem {
  id: string;
  label: string;
}

describe("VirtualizedGrid scroll optimization (SHI-21)", () => {
  it("does not re-render cards when scrolling within the same row, and updates on row change", () => {
    const items: DemoItem[] = Array.from({ length: 200 }, (_, i) => ({
      id: `item-${i}`,
      label: `Item ${i}`,
    }));

    const onCardRender = vi.fn();
    const TrackedCard = memo(function TrackedCard({
      item,
      height,
    }: {
      item: DemoItem;
      height: number;
    }) {
      onCardRender(item.id);
      return (
        <div style={{ height }} data-testid={`card-${item.id}`}>
          {item.label}
        </div>
      );
    });

    render(
      <VirtualizedGrid
        items={items}
        minCardWidth={178}
        rowHeight={296}
        gap={16}
        defaultColumns={4}
        defaultViewportHeight={600}
        overscanRows={1}
        testId="perf-grid"
        renderItem={(item, _idx, cardHeight) => (
          <TrackedCard key={item.id} item={item} height={cardHeight} />
        )}
      />,
    );

    const grid = screen.getByTestId("perf-grid");
    const initialRenders = onCardRender.mock.calls.length;
    expect(initialRenders).toBeGreaterThan(0);

    // Scroll multiple times within row 0 (< 296px) -> ZERO re-renders!
    for (const scrollY of [12, 48, 120, 200, 295]) {
      Object.defineProperty(grid, "scrollTop", {
        value: scrollY,
        configurable: true,
      });
      fireEvent.scroll(grid);
    }
    expect(onCardRender.mock.calls.length).toBe(initialRenders);

    // Cross into row 1 (>= 296px) -> window advances and mounts new row
    Object.defineProperty(grid, "scrollTop", {
      value: 310,
      configurable: true,
    });
    fireEvent.scroll(grid);
    expect(onCardRender.mock.calls.length).toBeGreaterThan(initialRenders);
  });
});
