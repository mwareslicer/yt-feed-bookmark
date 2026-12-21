// popup.js – YouTube Feed Bookmark Popup
// Hinweis: Das DOM wird bewusst ohne HTML-Strings aufgebaut (AMO-Prüfung, XSS-sicher).

const app = document.getElementById("app");
let currentTab = null;

const SVG_NS = "http://www.w3.org/2000/svg";
const ICON_INFO = "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z";
const ICON_BOOKMARK = "M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2zm0 15l-5-2.18L7 18V5h10v13z";
const ICON_PLAY = "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 14.5v-9l6 4.5-6 4.5z";
const ICON_CLOSE = "M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z";

function t(key) {
  return browser.i18n.getMessage(key) || key;
}

function formatDate(ts) {
  const locale = browser.i18n.getUILanguage() || "en";
  return new Date(ts).toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "numeric" });
}

// Kleiner DOM-Helfer: h("div", { class: "x", text: "…", dataset: {…} }, ...kinder)
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === false || value == null) continue;
    if (key === "class") el.className = value;
    else if (key === "text") el.textContent = value;
    else if (key === "dataset") Object.assign(el.dataset, value);
    else el.setAttribute(key, value);
  }
  for (const child of children) {
    if (child != null) el.append(child);
  }
  return el;
}

function svgIcon(pathData) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "currentColor");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", pathData);
  svg.appendChild(path);
  return svg;
}

// Set translated header elements
document.getElementById("header-title").textContent = t("headerTitle");
document.getElementById("header-subtitle").textContent = t("headerSubtitle");

// Zahnrad im Header → Optionsseite (Sync, Export/Import)
const optionsBtn = document.getElementById("btn-options");
optionsBtn.title = t("openOptions");
optionsBtn.setAttribute("aria-label", t("openOptions"));
optionsBtn.addEventListener("click", () => {
  browser.runtime.openOptionsPage();
  window.close();
});

async function getCurrentTab() {
  return new Promise((resolve) => {
    browser.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve(tabs[0]));
  });
}

async function getState() {
  let bookmarks = {}, prefs = { badgeMode: "global", badgesDisabled: false };
  try {
    bookmarks = await browser.tabs.sendMessage(currentTab.id, { action: "getBookmarks" }) || {};
    prefs = await browser.tabs.sendMessage(currentTab.id, { action: "getPrefs" }) || prefs;
  } catch (e) { }
  return { bookmarks, prefs };
}

async function render() {
  app.replaceChildren();
  currentTab = await getCurrentTab();
  const isOnSubsPage = currentTab?.url?.includes("youtube.com/feed/subscriptions");

  if (!isOnSubsPage) {
    app.replaceChildren(
      h("div", { class: "wrong-page" },
        svgIcon(ICON_INFO),
        h("p", { text: t("wrongPage") }),
        h("a", { class: "btn-goto", href: "https://www.youtube.com/feed/subscriptions", target: "_blank", rel: "noopener", text: t("goToSubsPage") })
      )
    );
    return;
  }

  const { bookmarks, prefs } = await getState();
  const ok = Object.keys(bookmarks).length >= 0;
  if (!ok) {
    app.replaceChildren(h("div", { class: "empty" }, h("p", { text: t("reloadPage") })));
    return;
  }

  const badgesDisabled = !!prefs.badgesDisabled;
  const badgeMode = prefs.badgeMode || "global";
  const entries = Object.values(bookmarks).sort((a, b) => b.savedAt - a.savedAt);

  app.append(
    h("div", { class: "status-bar" },
      h("span", { class: "status-count" },
        h("span", { id: "bm-count", text: String(entries.length) }),
        " " + t("bookmarks")
      ),
      h("button", { class: "btn-clear-seen", id: "btn-clear-seen", text: t("clearSeen") })
    ),
    h("div", { class: "badge-controls" },
      h("div", { class: "badge-toggle" },
        h("span", { class: "badge-toggle-label", text: t("showBadges") }),
        h("button", { class: "toggle-btn" + (badgesDisabled ? "" : " active"), id: "btn-badge-toggle" },
          h("span", { class: "toggle-knob" })
        )
      ),
      h("div", { class: "badge-mode" + (badgesDisabled ? " disabled" : ""), id: "badge-mode-row" },
        h("span", { class: "badge-toggle-label", text: t("badgeMode") }),
        h("div", { class: "mode-switcher" },
          h("button", { class: "mode-btn" + (badgeMode === "global" ? " active" : ""), id: "btn-mode-global", text: t("allVideos") }),
          h("button", { class: "mode-btn" + (badgeMode === "channel" ? " active" : ""), id: "btn-mode-channel", text: t("perChannel") })
        )
      )
    )
  );

  const listWrap = h("div", { id: "bookmark-list-wrap" });
  app.appendChild(listWrap);
  renderList(entries, listWrap);

  app.append(
    h("button", { id: "btn-debug", class: "btn-debug", text: t("diagnosis") }),
    h("pre", { id: "debug-out", style: "display: none" })
  );

  document.getElementById("btn-clear-seen").addEventListener("click", async () => {
    await browser.tabs.sendMessage(currentTab.id, { action: "clearSeen" });
    const btn = document.getElementById("btn-clear-seen");
    btn.textContent = t("resetSuccess");
    btn.disabled = true;
    setTimeout(() => { btn.textContent = t("clearSeen"); btn.disabled = false; }, 1500);
  });

  document.getElementById("btn-badge-toggle").addEventListener("click", async () => {
    const btn = document.getElementById("btn-badge-toggle");
    const isActive = btn.classList.contains("active");
    await browser.tabs.sendMessage(currentTab.id, { action: isActive ? "disableBadges" : "enableBadges" });
    btn.classList.toggle("active", !isActive);
    document.getElementById("badge-mode-row").classList.toggle("disabled", !isActive);
  });

  document.getElementById("btn-mode-global").addEventListener("click", async () => {
    await browser.tabs.sendMessage(currentTab.id, { action: "setBadgeMode", mode: "global" });
    document.getElementById("btn-mode-global").classList.add("active");
    document.getElementById("btn-mode-channel").classList.remove("active");
  });

  document.getElementById("btn-mode-channel").addEventListener("click", async () => {
    await browser.tabs.sendMessage(currentTab.id, { action: "setBadgeMode", mode: "channel" });
    document.getElementById("btn-mode-channel").classList.add("active");
    document.getElementById("btn-mode-global").classList.remove("active");
  });

  document.getElementById("btn-debug").addEventListener("click", async () => {
    const out = document.getElementById("debug-out");
    if (out.style.display === "block") { out.style.display = "none"; return; }
    try {
      const bm = await browser.tabs.sendMessage(currentTab.id, { action: "getBookmarks" });
      const sv = await browser.tabs.sendMessage(currentTab.id, { action: "getSeenVideos" }) || {};
      const pf = await browser.tabs.sendMessage(currentTab.id, { action: "getPrefs" }) || {};
      const bmList = Object.values(bm || {});
      const locale = browser.i18n.getUILanguage() || "en";
      let txt = `${t("bookmarksList")} (${bmList.length}):\n`;
      bmList.forEach(b => { txt += `[${b.videoId}]\nKanal: ${b.channelHref}\n\n`; });
      txt += `${t("seenVideos")}: ${Object.keys(sv).length} Videos\n`;
      txt += `badgesDisabled: ${!!pf.badgesDisabled}\n`;
      txt += `badgeMode: ${pf.badgeMode || "global"}\n`;
      txt += `locale: ${locale}`;
      out.textContent = txt;
    } catch (e) { out.textContent = "Error: " + e.message; }
    out.style.display = "block";
  });
}

function renderList(entries, container) {
  if (entries.length === 0) {
    container.replaceChildren(
      h("div", { class: "empty" },
        svgIcon(ICON_BOOKMARK),
        h("p", { text: t("noBookmarks") })
      )
    );
    return;
  }

  const list = h("div", { class: "bookmark-list" });

  entries.forEach((bm) => {
    const thumb = bm.thumbnail
      ? h("img", { class: "bookmark-thumb", src: bm.thumbnail, alt: "", loading: "lazy" })
      : h("div", { class: "bookmark-thumb-placeholder" });

    list.appendChild(
      h("div", { class: "bookmark-item" },
        thumb,
        h("div", { class: "bookmark-info" },
          h("a", {
            class: "bookmark-title",
            href: `https://www.youtube.com/watch?v=${encodeURIComponent(bm.videoId)}`,
            target: "_blank",
            rel: "noopener",
            title: bm.title,
            text: bm.title,
          }),
          h("div", { class: "bookmark-channel", text: bm.channel }),
          h("div", { class: "bookmark-date", text: `${t("savedOn")} ${formatDate(bm.savedAt)}` })
        ),
        h("div", { class: "item-actions" },
          h("button", { class: "btn-goto-video", dataset: { videoid: bm.videoId } }, svgIcon(ICON_PLAY)),
          h("button", { class: "btn-remove", dataset: { videoid: bm.videoId } }, svgIcon(ICON_CLOSE))
        )
      )
    );
  });

  container.replaceChildren(list);

  container.querySelectorAll(".btn-remove").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await browser.tabs.sendMessage(currentTab.id, { action: "removeBookmark", videoId: btn.dataset.videoid });
      btn.closest(".bookmark-item").remove();
      const remaining = container.querySelectorAll(".bookmark-item").length;
      document.getElementById("bm-count").textContent = remaining;
      if (remaining === 0) renderList([], container);
    });
  });

  container.querySelectorAll(".btn-goto-video").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const result = await browser.tabs.sendMessage(currentTab.id, { action: "scrollToVideo", videoId: btn.dataset.videoid });
      if (result?.success) {
        window.close();
      } else {
        btn.style.color = "#ff4444";
        btn.title = t("videoNotVisible");
      }
    });
  });
}

render();
