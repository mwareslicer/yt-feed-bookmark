// YouTube Abo-Lesezeichen - Content Script
// Läuft auf: youtube.com/feed/subscriptions
// Speicherzugriff läuft über storage.js (YTFB) – lokal oder per Firefox Sync.

// ─── Daten (mit Cache) ─────────────────────────────────────────────────────
// Der Cache wird bei jeder Änderung im Storage (auch durch Sync oder Import
// auf der Optionsseite) verworfen.

let dataCache = null;

async function loadData() {
	if (!dataCache) {
		const [bookmarks, seen, prefs] = await Promise.all([YTFB.getBookmarks(), YTFB.getSeen(), YTFB.getPrefs()]);
		dataCache = { bookmarks, seen, prefs };
	}
	return dataCache;
}

function invalidateData() {
	dataCache = null;
}

// ─── DOM Helpers ───────────────────────────────────────────────────────────

function isShorts(el) {
	return !!el.querySelector("ytm-shorts-lockup-view-model, [is-shorts]");
}

function getVideoId(el) {
	const link = el.querySelector("a[href*='/watch?v='], a[href*='watch?v=']");
	if (!link) return null;
	const m = (link.getAttribute("href") || "").match(/[?&]v=([^&]+)/);
	return m ? m[1] : null;
}

function getVideoTitle(el) {
	return el.querySelector(".ytLockupMetadataViewModelTitle")?.textContent.trim() || browser.i18n.getMessage("unknownVideo") || "unknown Video";
}

function getChannelHref(el) {
	return el.querySelector("a[href^='/@'], a[href*='/channel/']")?.getAttribute("href") || "";
}

function getVideoChannel(el) {
	return el.querySelector("a[href^='/@'], a[href*='/channel/']")?.textContent.trim() || "";
}

function getMetadataContainer(el) {
	return el.querySelector(".ytLockupViewModelMetadata");
}

// ─── Icons ─────────────────────────────────────────────────────────────────

function getBookmarkIcon(filled) {
	const pathData = filled
		? "M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2z"
		: "M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2zm0 15l-5-2.18L7 18V5h10v13z";
	const ns = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(ns, "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("width", "22");
	svg.setAttribute("height", "22");
	const path = document.createElementNS(ns, "path");
	path.setAttribute("fill", "currentColor");
	path.setAttribute("d", pathData);
	svg.appendChild(path);
	return svg;
}

// ─── Render: einzelnes Video aktualisieren ─────────────────────────────────
// Wird sowohl beim ersten Durchlauf als auch bei Updates aufgerufen.
// DOM wird nur angefasst, wenn sich wirklich etwas ändert – sonst löst der
// MutationObserver ständig neue Render-Durchläufe aus.

function renderVideoElement(el, bookmarks, seen, prefs, feedOrder) {
	if (isShorts(el)) return;

	const videoId = getVideoId(el);
	if (!videoId) return;

	const isBookmarked = !!bookmarks[videoId];

	// ── Button: anlegen oder vorhandenen aktualisieren ──
	let btn = el.querySelector(".ytbm-btn");
	if (!btn) {
		btn = document.createElement("button");
		btn.className = "ytbm-btn";
		btn.title = "";
		btn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			// YouTube kann Kacheln für andere Videos wiederverwenden → ID zum Klickzeitpunkt lesen
			const currentId = getVideoId(el);
			if (currentId) toggleBookmark(currentId, el, btn);
		});

		const menuContainer = el.querySelector(".ytLockupMetadataViewModelMenuButton");
		if (menuContainer) {
			menuContainer.appendChild(btn);
		} else {
			getMetadataContainer(el)?.appendChild(btn);
		}
	}

	// Zustand setzen (nur bei Änderung)
	if (btn.dataset.bookmarked !== String(isBookmarked)) {
		btn.dataset.bookmarked = String(isBookmarked);
		btn.replaceChildren(getBookmarkIcon(isBookmarked));
		btn.classList.toggle("ytbm-bookmarked", isBookmarked);
	}

	// ── NEU-Badge: nur hinzufügen/entfernen, wenn nötig ──
	const showBadge = shouldShowNewBadge(el, videoId, bookmarks, seen, prefs, feedOrder);
	const badge = el.querySelector(".ytbm-new-badge");
	if (showBadge && !badge) {
		const newBadge = document.createElement("span");
		newBadge.className = "ytbm-new-badge";
		newBadge.textContent = getNewBadgeText();
		// Badge im Avatar-Container absolut positionieren
		const avatarEl = el.querySelector(".ytLockupMetadataViewModelAvatar");
		if (avatarEl) {
			avatarEl.style.position = "relative";
			avatarEl.appendChild(newBadge);
		} else {
			getMetadataContainer(el)?.prepend(newBadge);
		}
	} else if (!showBadge && badge) {
		badge.remove();
	}
}

// ─── NEU-Badge Logik ───────────────────────────────────────────────────────
// Ein Video bekommt NEU wenn es im Feed OBERHALB des Lesezeichen-Videos
// erscheint – unabhängig von Index oder Datum.
// Dazu wird die aktuelle DOM-Reihenfolge live ausgewertet.

function buildFeedOrder() {
	// Gibt eine Map zurück: videoId → position (0 = ganz oben)
	const order = new Map();
	const all = document.querySelectorAll("ytd-rich-item-renderer");
	let pos = 0;
	for (const el of all) {
		const id = getVideoId(el);
		if (id) order.set(id, pos++);
	}
	return order;
}

// badgeMode: "global"  = alles vor dem neuesten Lesezeichen (kanalunabhängig)
//            "channel" = nur Videos des gleichen Kanals vor dessen Lesezeichen

function shouldShowNewBadge(el, videoId, bookmarks, seen, prefs, feedOrder) {
	if (prefs.badgesDisabled) return false;
	if (seen[videoId] !== undefined) return false;

	const currentPos = feedOrder.get(videoId);
	if (currentPos === undefined) return false;

	if (prefs.badgeMode === "global") {
		let newestPos = Infinity;
		let newestId = null;
		for (const bm of Object.values(bookmarks)) {
			const pos = feedOrder.get(bm.videoId);
			if (pos !== undefined && pos < newestPos) {
				newestPos = pos;
				newestId = bm.videoId;
			}
		}
		if (newestId === null) return false;
		if (videoId === newestId) return false;
		return currentPos < newestPos;

	} else {
		const channelHref = getChannelHref(el);
		if (!channelHref) return false;
		const channelBookmark = Object.values(bookmarks).find(b => b.channelHref === channelHref);
		if (!channelBookmark) return false;
		if (videoId === channelBookmark.videoId) return false;
		const bookmarkPos = feedOrder.get(channelBookmark.videoId);
		if (bookmarkPos === undefined) return false;
		return currentPos < bookmarkPos;
	}
}

function getNewBadgeText() {
	return browser.i18n.getMessage("newBadge") || "NEW";
}

// ─── Alle Videos rendern ───────────────────────────────────────────────────

async function renderAllVideos() {
	const { bookmarks, seen, prefs } = await loadData();
	const feedOrder = buildFeedOrder();
	const els = document.querySelectorAll("ytd-rich-item-renderer");
	for (const el of els) {
		renderVideoElement(el, bookmarks, seen, prefs, feedOrder);
	}
}

// ─── Toggle Lesezeichen ───────────────────────────────────────────────────

function flashError(btn) {
	btn.classList.add("ytbm-error");
	setTimeout(() => btn.classList.remove("ytbm-error"), 1500);
}

async function toggleBookmark(videoId, el, btn) {
	try {
		const bookmarks = await YTFB.getBookmarks();

		if (bookmarks[videoId]) {
			// Lesezeichen entfernen
			await YTFB.removeBookmark(videoId);
		} else {
			// Alle Videos ab dem Lesezeichen abwärts (gleiche Position oder weiter unten)
			// als gesehen markieren – egal welcher Kanal
			const seen = await YTFB.getSeen();
			const fo = buildFeedOrder();
			const bmPos = fo.get(videoId) ?? 0;
			fo.forEach((pos, id) => {
				if (pos >= bmPos) {
					seen[id] = Date.now();
				}
			});

			// Zuerst das Lesezeichen speichern – schlägt das fehl (z. B. Sync-Speicher voll),
			// bleibt auch die Gesehen-Liste unverändert.
			await YTFB.setBookmark({
				videoId,
				title: getVideoTitle(el),
				channel: getVideoChannel(el),
				channelHref: getChannelHref(el),
				savedAt: Date.now(),
			});
			await YTFB.setSeen(seen);
		}
	} catch (e) {
		console.error("[YouTube Feed Bookmark] Speichern fehlgeschlagen:", e);
		flashError(btn);
	}

	invalidateData();
	await renderAllVideos();
}

// ─── MutationObserver ─────────────────────────────────────────────────────

let debounce = null;
const observer = new MutationObserver(() => {
	clearTimeout(debounce);
	debounce = setTimeout(renderAllVideos, 500);
});
observer.observe(document.body, { childList: true, subtree: true });

// Änderungen am Storage (Popup, Optionsseite, Sync von anderem Gerät) sofort übernehmen
let changeDebounce = null;
browser.storage.onChanged.addListener(() => {
	invalidateData();
	clearTimeout(changeDebounce);
	changeDebounce = setTimeout(renderAllVideos, 300);
});

// ─── Init ─────────────────────────────────────────────────────────────────

setTimeout(renderAllVideos, 1500);

browser.runtime.onMessage.addListener((message) => {
	if (message.action === "getBookmarks") return YTFB.getBookmarks();
	if (message.action === "getPrefs") return YTFB.getPrefs();
	if (message.action === "getSeenVideos") return YTFB.getSeen();

	if (message.action === "scrollToVideo") {
		const videoId = message.videoId;
		const els = document.querySelectorAll("ytd-rich-item-renderer");
		for (const el of els) {
			if (getVideoId(el) === videoId) {
				el.scrollIntoView({ behavior: "smooth", block: "center" });
				// Kurz hervorheben
				el.classList.add("ytbm-highlight");
				setTimeout(() => el.classList.remove("ytbm-highlight"), 2000);
				return Promise.resolve({ success: true });
			}
		}
		return Promise.resolve({ success: false, reason: "not_found" });
	}

	if (message.action === "removeBookmark") {
		return (async () => {
			await YTFB.removeBookmark(message.videoId);
			invalidateData();
			await renderAllVideos();
			return { success: true };
		})();
	}

	if (message.action === "clearSeen") {
		return (async () => {
			// Einstellungen liegen getrennt von der Gesehen-Liste und bleiben unberührt
			await YTFB.setSeen({});
			invalidateData();
			await renderAllVideos();
			return { success: true };
		})();
	}

	if (message.action === "disableBadges" || message.action === "enableBadges") {
		return (async () => {
			await YTFB.setPrefs({ badgesDisabled: message.action === "disableBadges" });
			invalidateData();
			await renderAllVideos();
			return { success: true };
		})();
	}

	if (message.action === "setBadgeMode") {
		return (async () => {
			await YTFB.setPrefs({ badgeMode: message.mode }); // "global" or "channel"
			invalidateData();
			await renderAllVideos();
			return { success: true };
		})();
	}
});
