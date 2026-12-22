// storage.js – gemeinsame Speicherschicht für Content-Script, Popup und Optionsseite.
//
// Speicherlayout (Schema 2)
//   Aktiver Bereich (storage.local ODER storage.sync, je nach Einstellung):
//     "bm:<videoId>"  → { title, channel, channelHref, savedAt }   (ein Eintrag pro Lesezeichen)
//     "prefs"         → { badgeMode, badgesDisabled }
//   Immer lokal (wird nie synchronisiert):
//     "ytfb_meta"               → { syncEnabled, schema }
//     "yt_seen_after_bookmark"  → { <videoId>: Zeitstempel }
//     "yt_bookmarks"            → altes Format (bis v0.6), bleibt als Backup unangetastet
//
// Warum ein Eintrag pro Lesezeichen? storage.sync erlaubt max. 8 KB pro Eintrag,
// 100 KB insgesamt und 512 Einträge. Ein einziges großes Objekt wäre nach wenigen
// Dutzend Lesezeichen zu groß – und Firefox löst Sync-Konflikte pro Schlüssel.

"use strict";

const YTFB = (() => {
	const FORMAT = "yt-feed-bookmark";
	const EXPORT_VERSION = 1;
	const SCHEMA = 2;
	const BM_PREFIX = "bm:";
	const PREFS_KEY = "prefs";
	const META_KEY = "ytfb_meta";
	const SEEN_KEY = "yt_seen_after_bookmark";
	const LEGACY_KEY = "yt_bookmarks";
	const SYNC_LIMITS = { totalBytes: 102400, itemBytes: 8192, maxItems: 512 };
	const TOMBSTONE_TTL = 90 * 24 * 60 * 60 * 1000;   // Grabsteine werden nach 90 Tagen aufgeräumt

	const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
	const CHANNEL_HREF_RE = /^\/[^\s<>"']{1,120}$/;

	const local = browser.storage.local;
	const encoder = new TextEncoder();

	// ─── Bereinigung / Validierung ─────────────────────────────────────────

	function cleanString(value, max) {
		if (typeof value !== "string") return "";
		return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
	}

	function thumbUrl(videoId) {
		return `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
	}

	// Liefert ein vollständiges Lesezeichen (inkl. videoId + abgeleitetem Thumbnail) oder null.
	function sanitizeBookmark(raw) {
		if (!raw || typeof raw !== "object") return null;
		const videoId = typeof raw.videoId === "string" ? raw.videoId.trim() : "";
		if (!VIDEO_ID_RE.test(videoId)) return null;
		const href = typeof raw.channelHref === "string" ? raw.channelHref.trim() : "";
		let savedAt = Number(raw.savedAt);
		if (!Number.isFinite(savedAt) || savedAt <= 0 || savedAt > Date.now() + 86400000) savedAt = Date.now();
		return {
			videoId,
			title: cleanString(raw.title, 200),
			channel: cleanString(raw.channel, 100),
			channelHref: CHANNEL_HREF_RE.test(href) ? href : "",
			savedAt: Math.round(savedAt),
			thumbnail: thumbUrl(videoId),
		};
	}

	// Gespeicherte Form (ohne videoId – steckt im Schlüssel – und ohne Thumbnail).
	function toStored(bm) {
		return { title: bm.title, channel: bm.channel, channelHref: bm.channelHref, savedAt: bm.savedAt };
	}

	// Gelöschte Lesezeichen bleiben als "Grabstein" { deletedAt } unter demselben Schlüssel stehen.
	// Ein fehlender Eintrag lässt sich nicht von "kenne ich nicht" unterscheiden – ohne Grabstein
	// bringt jedes Gerät mit altem Bestand gelöschte Lesezeichen beim Zusammenführen zurück.
	// Pro Schlüssel gewinnt der Eintrag mit dem neueren Zeitstempel (savedAt bzw. deletedAt).
	//
	// Liefert { kind: "bm" | "tomb", value: <gespeicherte Form>, ts: Zeitstempel } oder null.
	function parseEntry(key, value) {
		if (!key.startsWith(BM_PREFIX)) return null;
		const videoId = key.slice(BM_PREFIX.length);
		if (!VIDEO_ID_RE.test(videoId)) return null;
		if (!value || typeof value !== "object" || Array.isArray(value)) return null;   // kaputter Eintrag
		const obj = value;
		if ("deletedAt" in obj) {
			const deletedAt = Number(obj.deletedAt);
			if (!Number.isFinite(deletedAt) || deletedAt <= 0) return null;
			return { kind: "tomb", value: { deletedAt: Math.round(deletedAt) }, ts: Math.round(deletedAt) };
		}
		const bm = sanitizeBookmark({ ...obj, videoId });
		return bm ? { kind: "bm", value: toStored(bm), ts: bm.savedAt } : null;
	}

	// Alle gültigen bm:-Einträge (Lesezeichen und Grabsteine): Schlüssel → { kind, value, ts }
	function entriesFrom(all) {
		const out = {};
		for (const [k, v] of Object.entries(all)) {
			const e = parseEntry(k, v);
			if (e) out[k] = e;
		}
		return out;
	}

	function valuesOf(entries) {
		const out = {};
		for (const [k, e] of Object.entries(entries)) out[k] = e.value;
		return out;
	}

	function expiredTombstones(entries, now) {
		return Object.keys(entries).filter((k) => entries[k].kind === "tomb" && entries[k].ts < now - TOMBSTONE_TTL);
	}

	function sanitizePrefs(raw) {
		const r = raw && typeof raw === "object" ? raw : {};
		return {
			badgeMode: r.badgeMode === "channel" ? "channel" : "global",
			badgesDisabled: r.badgesDisabled === true,
		};
	}

	// ─── Größenabschätzung (Sync-Limits) ───────────────────────────────────

	function measure(items) {
		let bytes = 0, maxItem = 0;
		const keys = Object.keys(items);
		for (const k of keys) {
			const size = encoder.encode(k + JSON.stringify(items[k])).length;
			bytes += size;
			if (size > maxItem) maxItem = size;
		}
		return { bytes, count: keys.length, maxItem };
	}

	function fitsSync(m) {
		return m.bytes <= SYNC_LIMITS.totalBytes && m.count <= SYNC_LIMITS.maxItems && m.maxItem <= SYNC_LIMITS.itemBytes;
	}

	function quotaError(m) {
		const e = new Error("Sync storage quota exceeded");
		e.code = "QUOTA";
		e.details = { ...m, limits: SYNC_LIMITS };
		return e;
	}

	function codedError(code) {
		const e = new Error(code);
		e.code = code;
		return e;
	}

	// ─── Migration (v0.6 → Schema 2) ───────────────────────────────────────

	let migrationPromise = null;

	function ensureMigrated() {
		if (!migrationPromise) {
			migrationPromise = migrate().catch((e) => { migrationPromise = null; throw e; });
		}
		return migrationPromise;
	}

	async function migrate() {
		const stored = await local.get([META_KEY, LEGACY_KEY, SEEN_KEY]);
		if (stored[META_KEY] && stored[META_KEY].schema >= SCHEMA) return;

		const items = {};
		const legacy = stored[LEGACY_KEY];
		if (legacy && typeof legacy === "object") {
			for (const raw of Object.values(legacy)) {
				const bm = sanitizeBookmark(raw);
				if (bm) items[BM_PREFIX + bm.videoId] = toStored(bm);
			}
		}

		// Einstellungen steckten bisher als "__…"-Schlüssel im Seen-Objekt.
		const oldSeen = stored[SEEN_KEY] && typeof stored[SEEN_KEY] === "object" ? stored[SEEN_KEY] : {};
		const seen = {};
		for (const [k, v] of Object.entries(oldSeen)) {
			if (!k.startsWith("__")) seen[k] = v;
		}

		items[PREFS_KEY] = sanitizePrefs({ badgeMode: oldSeen.__badgeMode, badgesDisabled: oldSeen.__badgesDisabled === true });
		items[SEEN_KEY] = seen;
		items[META_KEY] = { syncEnabled: false, schema: SCHEMA };
		await local.set(items);
	}

	// ─── Aktiver Speicherbereich ───────────────────────────────────────────

	async function getMeta() {
		await ensureMigrated();
		const r = await local.get(META_KEY);
		return r[META_KEY] || { syncEnabled: false, schema: SCHEMA };
	}

	async function isSyncEnabled() {
		return !!(await getMeta()).syncEnabled;
	}

	async function activeArea() {
		return (await isSyncEnabled()) ? browser.storage.sync : local;
	}

	// ─── Lesezeichen & Einstellungen ───────────────────────────────────────

	function bookmarksFrom(all) {
		const map = {};
		for (const [k, e] of Object.entries(entriesFrom(all))) {
			if (e.kind !== "bm") continue;
			const id = k.slice(BM_PREFIX.length);
			map[id] = sanitizeBookmark({ ...e.value, videoId: id });
		}
		return map;
	}

	async function getBookmarks() {
		const area = await activeArea();
		return bookmarksFrom(await area.get(null));
	}

	async function setBookmark(bm) {
		const clean = sanitizeBookmark(bm);
		if (!clean) throw codedError("INVALID");
		const area = await activeArea();
		await area.set({ [BM_PREFIX + clean.videoId]: toStored(clean) });
	}

	// Löschen = Grabstein schreiben (siehe parseEntry); dabei werden alte Grabsteine aufgeräumt.
	async function removeBookmark(videoId) {
		if (!VIDEO_ID_RE.test(videoId)) return;
		const area = await activeArea();
		const now = Date.now();
		const stale = expiredTombstones(entriesFrom(await area.get(null)), now);
		await area.set({ [BM_PREFIX + videoId]: { deletedAt: now } });
		if (stale.length) await area.remove(stale);
	}

	async function getPrefs() {
		const area = await activeArea();
		return sanitizePrefs((await area.get(PREFS_KEY))[PREFS_KEY]);
	}

	async function setPrefs(partial) {
		const area = await activeArea();
		const current = sanitizePrefs((await area.get(PREFS_KEY))[PREFS_KEY]);
		await area.set({ [PREFS_KEY]: sanitizePrefs({ ...current, ...partial }) });
	}

	// ─── "Gesehen"-Liste (nur lokal) ───────────────────────────────────────

	async function getSeen() {
		await ensureMigrated();
		const s = (await local.get(SEEN_KEY))[SEEN_KEY];
		return s && typeof s === "object" ? s : {};
	}

	async function setSeen(seen) {
		await ensureMigrated();
		await local.set({ [SEEN_KEY]: seen });
	}

	// ─── Sync ein-/ausschalten ─────────────────────────────────────────────

	// Führt lokale und bereits vorhandene Sync-Daten zusammen: pro Lesezeichen gewinnt der neuere
	// Zeitstempel (Speichern oder Löschen). Schlägt mit code "QUOTA" fehl, wenn das Ergebnis nicht
	// in den Sync-Speicher passt – dann bleibt alles unverändert.
	async function enableSync() {
		const meta = await getMeta();
		if (meta.syncEnabled) {
			return { total: Object.keys(bookmarksFrom(await browser.storage.sync.get(null))).length, uploaded: 0, downloaded: 0 };
		}

		const [remote, localAll] = await Promise.all([browser.storage.sync.get(null), local.get(null)]);
		const remoteEntries = entriesFrom(remote);
		const localEntries = entriesFrom(localAll);
		const now = Date.now();

		// Bei Gleichstand gewinnt der Grabstein.
		const merged = { ...remoteEntries };
		const toWrite = {};
		for (const [k, e] of Object.entries(localEntries)) {
			const r = merged[k];
			if (!r || e.ts > r.ts || (e.ts === r.ts && e.kind === "tomb" && r.kind === "bm")) {
				merged[k] = e;
				toWrite[k] = e.value;
			}
		}

		// Abgelaufene Grabsteine erst nach dem Zusammenführen entfernen, damit sie bis dahin noch wirken.
		const expired = expiredTombstones(merged, now);
		for (const k of expired) {
			delete merged[k];
			delete toWrite[k];
		}
		const toRemove = expired.filter((k) => k in remoteEntries);

		// Bereits synchronisierte Einstellungen haben Vorrang, sonst die lokalen übernehmen.
		const prefs = sanitizePrefs(remote[PREFS_KEY] ? remote[PREFS_KEY] : localAll[PREFS_KEY]);
		if (!remote[PREFS_KEY]) toWrite[PREFS_KEY] = prefs;

		const m = measure({ ...valuesOf(merged), [PREFS_KEY]: prefs });
		if (!fitsSync(m)) throw quotaError(m);

		if (Object.keys(toWrite).length) await browser.storage.sync.set(toWrite);
		if (toRemove.length) await browser.storage.sync.remove(toRemove);
		await local.set({ [META_KEY]: { ...meta, syncEnabled: true } });

		const bmKeys = Object.keys(merged).filter((k) => merged[k].kind === "bm");
		return {
			total: bmKeys.length,
			uploaded: bmKeys.filter((k) => k in toWrite).length,
			downloaded: bmKeys.filter((k) => !(localEntries[k] && localEntries[k].kind === "bm")).length,
		};
	}

	// Kopiert den aktuellen Sync-Stand (inkl. Grabsteinen) in den lokalen Speicher und beendet die
	// Nutzung von Sync. Die Daten im Sync-Speicher selbst bleiben bestehen.
	async function disableSync() {
		const meta = await getMeta();
		if (!meta.syncEnabled) return;

		const [remote, localAll] = await Promise.all([browser.storage.sync.get(null), local.get(null)]);

		const items = valuesOf(entriesFrom(remote));
		items[PREFS_KEY] = sanitizePrefs(remote[PREFS_KEY]);

		const stale = Object.keys(localAll).filter((k) => k.startsWith(BM_PREFIX) && !(k in items));
		await local.set({ ...items, [META_KEY]: { ...meta, syncEnabled: false } });
		if (stale.length) await local.remove(stale);
	}

	async function getUsage() {
		const meta = await getMeta();
		const count = Object.keys(await getBookmarks()).length;
		if (!meta.syncEnabled) return { syncEnabled: false, count };

		const all = await browser.storage.sync.get(null);
		const m = measure(all);
		let bytes = m.bytes;
		try {
			if (browser.storage.sync.getBytesInUse) {
				const reported = await browser.storage.sync.getBytesInUse(null);
				if (Number.isFinite(reported)) bytes = Math.max(bytes, reported);
			}
		} catch (e) { /* Schätzwert genügt */ }
		return { syncEnabled: true, count, bytes, items: m.count, limits: SYNC_LIMITS };
	}

	// ─── Export / Import ───────────────────────────────────────────────────

	async function exportData() {
		const [bookmarks, prefs] = await Promise.all([getBookmarks(), getPrefs()]);
		const list = Object.values(bookmarks)
			.sort((a, b) => b.savedAt - a.savedAt)
			.map(({ videoId, title, channel, channelHref, savedAt }) => ({ videoId, title, channel, channelHref, savedAt }));
		return {
			format: FORMAT,
			schemaVersion: EXPORT_VERSION,
			exportedAt: new Date().toISOString(),
			extensionVersion: browser.runtime.getManifest().version,
			settings: prefs,
			bookmarks: list,
		};
	}

	// Akzeptiert das Export-Format dieser Erweiterung sowie einen Roh-Dump von
	// browser.storage.local.get(null) aus v0.6 (Schlüssel "yt_bookmarks").
	function parseImport(text) {
		let data;
		try {
			data = JSON.parse(text);
		} catch (e) {
			throw codedError("INVALID");
		}
		if (!data || typeof data !== "object" || Array.isArray(data)) throw codedError("INVALID");

		let rawList, rawPrefs = null;
		if (data.format === FORMAT) {
			if (Number(data.schemaVersion) > EXPORT_VERSION) throw codedError("TOO_NEW");
			if (!Array.isArray(data.bookmarks)) throw codedError("INVALID");
			rawList = data.bookmarks;
			rawPrefs = data.settings;
		} else if (data[LEGACY_KEY] && typeof data[LEGACY_KEY] === "object") {
			rawList = Object.values(data[LEGACY_KEY]);
			const seen = data[SEEN_KEY];
			if (seen && typeof seen === "object") {
				rawPrefs = { badgeMode: seen.__badgeMode, badgesDisabled: seen.__badgesDisabled === true };
			}
		} else {
			throw codedError("INVALID");
		}

		// Bei doppelten Video-IDs gewinnt der neuere Eintrag; Einträge ohne gültiges Datum verlieren immer.
		const byId = new Map();
		let skipped = 0;
		for (const raw of rawList) {
			const bm = sanitizeBookmark(raw);
			if (!bm) { skipped++; continue; }
			const rank = Number(raw.savedAt) > 0 ? bm.savedAt : 0;
			const existing = byId.get(bm.videoId);
			if (!existing || rank > existing.rank) byId.set(bm.videoId, { bm, rank });
		}
		if (byId.size === 0) throw codedError("EMPTY");

		return { bookmarks: [...byId.values()].map((e) => e.bm), prefs: rawPrefs ? sanitizePrefs(rawPrefs) : null, skipped };
	}

	// Vorschau für den Dialog: Was würde ein Zusammenführen bzw. Ersetzen bewirken?
	function planImport(existing, parsed) {
		let added = 0, updated = 0, unchanged = 0;
		const incoming = new Set();
		for (const bm of parsed.bookmarks) {
			incoming.add(bm.videoId);
			const ex = existing[bm.videoId];
			if (!ex) added++;
			else if (bm.savedAt > ex.savedAt) updated++;
			else unchanged++;
		}
		const removedOnReplace = Object.keys(existing).filter((id) => !incoming.has(id)).length;
		return { total: parsed.bookmarks.length, added, updated, unchanged, removedOnReplace, skipped: parsed.skipped };
	}

	// mode "merge":   neue hinzufügen, vorhandene nur bei neuerem Datum überschreiben
	// mode "replace": Bestand durch den Dateiinhalt ersetzen (inkl. Einstellungen aus der Datei);
	//                 nicht enthaltene Lesezeichen werden per Grabstein gelöscht
	// Ein Import stellt auch gelöschte Lesezeichen wieder her – das ist eine bewusste Aktion.
	async function applyImport(parsed, mode) {
		if (mode !== "merge" && mode !== "replace") throw new Error("Unknown import mode");

		const meta = await getMeta();
		const area = meta.syncEnabled ? browser.storage.sync : local;
		const raw = await area.get(null);
		const existing = bookmarksFrom(raw);
		const currentPrefs = sanitizePrefs(raw[PREFS_KEY]);
		const now = Date.now();

		const final = valuesOf(entriesFrom(raw));   // Stand nach dem Import (Lesezeichen + Grabsteine)
		const toWrite = {};
		let added = 0, updated = 0, removed = 0;

		for (const bm of parsed.bookmarks) {
			const key = BM_PREFIX + bm.videoId;
			const stored = toStored(bm);
			const ex = existing[bm.videoId];
			if (!ex) {
				final[key] = toWrite[key] = stored;
				added++;
			} else if (mode === "merge" ? bm.savedAt > ex.savedAt : JSON.stringify(stored) !== JSON.stringify(toStored(ex))) {
				final[key] = toWrite[key] = stored;
				updated++;
			}
		}

		if (mode === "replace") {
			const incoming = new Set(parsed.bookmarks.map((bm) => bm.videoId));
			for (const id of Object.keys(existing)) {
				if (incoming.has(id)) continue;
				const key = BM_PREFIX + id;
				final[key] = toWrite[key] = { deletedAt: now };
				removed++;
			}
		}

		const prefs = mode === "replace" && parsed.prefs ? parsed.prefs : null;
		if (prefs) toWrite[PREFS_KEY] = prefs;

		const stale = expiredTombstones(entriesFrom(final), now);
		for (const k of stale) {
			delete final[k];
			delete toWrite[k];
		}

		if (meta.syncEnabled) {
			const m = measure({ ...final, [PREFS_KEY]: prefs || currentPrefs });
			if (!fitsSync(m)) throw quotaError(m);
		}

		if (Object.keys(toWrite).length) await area.set(toWrite);
		if (stale.length) await area.remove(stale);
		return { added, updated, removed };
	}

	return {
		FORMAT,
		SYNC_LIMITS,
		ensureMigrated,
		getMeta,
		isSyncEnabled,
		getBookmarks,
		setBookmark,
		removeBookmark,
		getPrefs,
		setPrefs,
		getSeen,
		setSeen,
		enableSync,
		disableSync,
		getUsage,
		exportData,
		parseImport,
		planImport,
		applyImport,
		thumbUrl,
	};
})();
