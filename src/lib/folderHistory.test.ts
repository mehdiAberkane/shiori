import { describe, expect, it } from "vitest";
import {
  canGoBackFolderHistory,
  canGoForwardFolderHistory,
  createFolderHistory,
  goBackFolderHistory,
  goForwardFolderHistory,
  pushFolderHistory,
} from "./folderHistory";

describe("folderHistory", () => {
  it("starts empty when no initial folder is provided", () => {
    const history = createFolderHistory(null);
    expect(history).toEqual({ entries: [], index: -1 });
    expect(canGoBackFolderHistory(history)).toBe(false);
    expect(canGoForwardFolderHistory(history)).toBe(false);
    expect(goBackFolderHistory(history)).toBeNull();
    expect(goForwardFolderHistory(history)).toBeNull();
  });

  it("navigates back and forward through visited folders", () => {
    let history = createFolderHistory("root");
    history = pushFolderHistory(history, "series-a");
    history = pushFolderHistory(history, "chap-1");

    expect(canGoBackFolderHistory(history)).toBe(true);
    expect(canGoForwardFolderHistory(history)).toBe(false);

    const back1 = goBackFolderHistory(history);
    expect(back1?.folderId).toBe("series-a");
    expect(canGoBackFolderHistory(back1!.state)).toBe(true);
    expect(canGoForwardFolderHistory(back1!.state)).toBe(true);

    const back2 = goBackFolderHistory(back1!.state);
    expect(back2?.folderId).toBe("root");
    expect(canGoBackFolderHistory(back2!.state)).toBe(false);
    expect(canGoForwardFolderHistory(back2!.state)).toBe(true);
    expect(goBackFolderHistory(back2!.state)).toBeNull();

    const fwd1 = goForwardFolderHistory(back2!.state);
    expect(fwd1?.folderId).toBe("series-a");

    const fwd2 = goForwardFolderHistory(fwd1!.state);
    expect(fwd2?.folderId).toBe("chap-1");
    expect(canGoForwardFolderHistory(fwd2!.state)).toBe(false);
    expect(goForwardFolderHistory(fwd2!.state)).toBeNull();
  });

  it("ignores consecutive duplicate pushes and truncates the forward branch on new navigation", () => {
    let history = createFolderHistory("root");
    history = pushFolderHistory(history, "root");
    expect(history).toEqual({ entries: ["root"], index: 0 });

    history = pushFolderHistory(history, "a");
    history = pushFolderHistory(history, "b");
    const back = goBackFolderHistory(history)!;
    expect(back.folderId).toBe("a");

    const branched = pushFolderHistory(back.state, "c");
    expect(branched).toEqual({ entries: ["root", "a", "c"], index: 2 });
    expect(canGoForwardFolderHistory(branched)).toBe(false);
  });

  it("skips deleted folders when validIds is provided", () => {
    let history = createFolderHistory("root");
    history = pushFolderHistory(history, "deleted-mid");
    history = pushFolderHistory(history, "chap-2");

    const validIds = new Set(["root", "chap-2"]);
    expect(canGoBackFolderHistory(history, validIds)).toBe(true);

    const back = goBackFolderHistory(history, validIds);
    expect(back?.folderId).toBe("root");
    expect(canGoForwardFolderHistory(back!.state, validIds)).toBe(true);

    const fwd = goForwardFolderHistory(back!.state, validIds);
    expect(fwd?.folderId).toBe("chap-2");
  });

  it("caps history length to maxEntries while keeping the newest entries", () => {
    let history = createFolderHistory("f0");
    for (let i = 1; i <= 5; i += 1) {
      history = pushFolderHistory(history, `f${i}`, 3);
    }
    expect(history).toEqual({ entries: ["f3", "f4", "f5"], index: 2 });
  });
});
