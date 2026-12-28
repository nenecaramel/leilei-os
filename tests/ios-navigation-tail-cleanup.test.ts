import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const navigationRoot = "ios/LeileiOS/LeileiOS/Navigation/";
const pagesRoot = "ios/LeileiOS/LeileiOS/Pages/";

test("iOS main navigation exposes only reachable product pages", () => {
  const appPage = readFileSync(
    navigationRoot + "AppPage.swift",
    "utf8",
  );
  const cases = [
    ...appPage.matchAll(/^\s*case\s+(\w+)/gm),
  ].map((match) => match[1]);

  assert.deepEqual(cases, [
    "chat",
    "diary",
    "daySpace",
    "conversations",
    "mind",
    "book",
    "universe",
    "globalSearch",
  ]);

  const sidebar = readFileSync(
    navigationRoot + "SidebarView.swift",
    "utf8",
  );
  assert.match(sidebar, /let onSettings: \(\) -> Void/);
  assert.doesNotMatch(sidebar, /\.account\b/);

  const container = readFileSync(
    navigationRoot + "PageContainer.swift",
    "utf8",
  );
  assert.match(container, /switch page \{/);
  assert.doesNotMatch(container, /PlaceholderPage/);

  assert.equal(
    existsSync(pagesRoot + "ConnectionsPage.swift"),
    false,
  );
  assert.equal(
    existsSync(pagesRoot + "PlaceholderPage.swift"),
    false,
  );
});

test("iOS bottom bar and sidebar split the main pages between them", () => {
  const bar = readFileSync(navigationRoot + "BottomBar.swift", "utf8");
  assert.match(
    bar,
    /static let bottomBarPages: \[AppPage\] = \[\.chat, \.mind, \.book, \.diary\]/,
  );

  const sidebar = readFileSync(navigationRoot + "SidebarView.swift", "utf8");
  const sidebarPages = /pages: \[([^\]]*)\]/.exec(sidebar)?.[1]
    ?.match(/\.\w+/g);
  assert.deepEqual(sidebarPages, [".daySpace", ".universe"]);

  const container = readFileSync(navigationRoot + "PageContainer.swift", "utf8");
  assert.match(container, /BottomBar\(selectedPage: selectedPage, onSelect: onSelectPage\)/);
  const shell = readFileSync(navigationRoot + "AppShell.swift", "utf8");
  assert.equal(
    shell.match(/onSelectPage: \{ page in\s*selectedPage = page\s*\}/g)?.length,
    2,
    "iPhone and iPad both route the bar to the page owner",
  );
});

test("the bottom bar never resizes the chat while the keyboard opens", () => {
  const container = readFileSync(navigationRoot + "PageContainer.swift", "utf8");
  const body = container.slice(container.indexOf("var body: some View {"), container.indexOf(".sheet("));
  assert.match(body, /pages\(homeInset: homeInset\)\s*\.environment\(\\\.systemBottomInset, systemInset\)\s*if selectedPage\.isBottomBarPage/);
  // A keyboard lower than the home indicator shrinks the system's safe area;
  // the bar and the composer must not sink with it.
  assert.match(body, /let homeInset = windowHomeInset \?\? systemInset/);
  assert.match(body, /\.padding\(\.bottom, homeInset - systemInset\)/);
  assert.match(container, /@State private var windowHomeInset: CGFloat\?\n/, "never read the window while building the page");
  assert.doesNotMatch(body, /[kK]eyboardIsUp|keyboardWill/, "the keyboard covers the bar, which stays");
  assert.match(container, /guard page != \.chat else \{ return 0 \}/);
  const chat = readFileSync("ios/LeileiOS/LeileiOS/Chat/ChatView.swift", "utf8");
  assert.match(chat, /isComposerFocused: isComposerFocused/);
});

test("every scrolling page behind the bottom bar dissolves instead of being cut", () => {
  const chat = readFileSync("ios/LeileiOS/LeileiOS/Chat/ChatView.swift", "utf8");
  assert.match(chat, /\.mask \{\s*SoftBottomEdge\(\)/);
  for (const page of ["DiaryView.swift", "Mind/MindKindList.swift"]) {
    assert.match(readFileSync(pagesRoot + page, "utf8"), /\.dissolvesBehindSearchField\(\)\s*\.searchable\(/, page);
  }
  for (const [page, count] of [
    ["Diary/DiaryDetailPresentation.swift", 1],
    ["Diary/Archive/DiaryArchivePresentation.swift", 2],
    ["Diary/Editors/DiaryEditorPresentation.swift", 1],
    ["Mind/MindItemDetail.swift", 1],
    ["BookView.swift", 1],
    ["Book/BookDetailView.swift", 1],
  ] as const) {
    assert.equal(readFileSync(pagesRoot + page, "utf8").match(/\.dissolvesAboveBottomBar\(/g)?.length, count, page);
  }
});

test("the system tab bar is off from the first mount of every tab", () => {
  const container = readFileSync(navigationRoot + "PageContainer.swift", "utf8");
  const pages = container.slice(container.indexOf("private func pages("), container.indexOf("private func pageBottomPadding("));
  const tabs = pages.match(/\bTab\(value:/g)?.length;
  assert.equal(tabs, 2);
  assert.equal(pages.match(/\.background \{ BareTabContainer\(\) \}/g)?.length, tabs);
  assert.equal(pages.match(/\.toolbarVisibility\(\.hidden, for: \.tabBar\)/g)?.length, tabs);
  assert.match(pages, /ZStack \{\s*Color\.clear\s*if !selectedPage\.isBottomBarPage/, "an empty tab brings the system bar back");
  const bar = readFileSync(navigationRoot + "BottomBar.swift", "utf8");
  assert.match(bar, /setTabBarHidden\(true, animated: false\)/);
});

test("pages kept alive behind the bottom bar refresh when they are opened again", () => {
  const container = readFileSync(navigationRoot + "PageContainer.swift", "utf8");
  assert.match(container, /\.environment\(\\\.pageIsSelected, page == selectedPage\)/);
  const diary = readFileSync(pagesRoot + "DiaryView.swift", "utf8");
  assert.match(
    diary,
    /\.onChange\(of: pageIsSelected\)[\s\S]*?guard selected, case \.loaded = state else \{ return \}\s*Task \{ await loadDiary\(preservingContent: true\) \}/,
  );
  const mind = readFileSync(pagesRoot + "Mind/MindKindList.swift", "utf8");
  assert.match(
    mind,
    /\.onChange\(of: pageIsSelected\)[\s\S]*?guard selected, items\.count <= 100 else \{ return \}\s*Task \{ await reload\(preservingContent: true\) \}/,
  );
});

test("Conversations keeps the reachable View all page but splits support surfaces", () => {
  const sidebar = readFileSync(
    navigationRoot + "SidebarView.swift",
    "utf8",
  );
  assert.match(
    sidebar,
    /selectedPage = \.conversations/,
  );

  const conversations = readFileSync(
    pagesRoot + "ConversationsView.swift",
    "utf8",
  );
  assert.ok(
    conversations.split("\n").length <= 350,
    "ConversationsView should stay a coordinator-sized surface",
  );
  assert.doesNotMatch(
    conversations,
    /struct ConversationCreateSheet/,
  );
  assert.doesNotMatch(
    conversations,
    /struct ClaudeSessionForkSheet/,
  );

  assert.equal(
    existsSync(
      pagesRoot
        + "Conversations/ConversationList.swift",
    ),
    true,
  );
  assert.equal(
    existsSync(
      pagesRoot
        + "Conversations/ClaudeSessionForkSheet.swift",
    ),
    true,
  );

  const pageContainer = readFileSync(
    navigationRoot + "PageContainer.swift",
    "utf8",
  );
  assert.match(
    pageContainer,
    /case \.conversations:[\s\S]*ConversationsView\(/,
  );
  assert.match(
    pageContainer,
    /ClaudeSessionForkSheet/,
  );
});
