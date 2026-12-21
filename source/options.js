// options.js – Optionsseite: Sync, Export, Import
"use strict";

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

const $ = (id) => document.getElementById(id);

function t(key, vars) {
	let s = browser.i18n.getMessage(key) || key;
	if (vars) {
		for (const [k, v] of Object.entries(vars)) s = s.split("{" + k + "}").join(String(v));
	}
	return s;
}

function fmt(n) {
	return Number(n).toLocaleString(browser.i18n.getUILanguage(), { maximumFractionDigits: 1 });
}

function applyI18n() {
	document.documentElement.lang = browser.i18n.getUILanguage();
	document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
	$("version").textContent = t("versionLabel", { v: browser.runtime.getManifest().version });
}

function showNotice(el, text, kind) {
	el.textContent = text || "";
	el.className = "notice" + (kind ? " " + kind : "");
	el.hidden = !text;
}

function errorText(e) {
	switch (e && e.code) {
		case "INVALID": return t("errInvalid");
		case "EMPTY": return t("errEmpty");
		case "TOO_NEW": return t("errTooNew");
		case "TOO_LARGE": return t("errTooLarge");
		case "QUOTA": {
			const d = e.details;
			return t("errQuota", {
				kb: fmt(d.bytes / 1024),
				items: d.count,
				limit: fmt(d.limits.totalBytes / 1024),
				maxItems: d.limits.maxItems,
			});
		}
		default: return t("errGeneric", { msg: (e && e.message) || String(e) });
	}
}

// ─── Sync ─────────────────────────────────────────────────────────────────

async function refresh() {
	const u = await YTFB.getUsage();
	const toggle = $("btn-sync-toggle");
	toggle.classList.toggle("active", u.syncEnabled);
	toggle.setAttribute("aria-checked", String(u.syncEnabled));

	const meter = $("sync-meter");
	if (!u.syncEnabled) {
		$("sync-status").textContent = t("syncStatusOff", { n: u.count });
		meter.hidden = true;
		return;
	}

	const share = Math.max(u.bytes / u.limits.totalBytes, u.items / u.limits.maxItems);
	const pct = Math.min(100, Math.round(share * 100));
	let text = t("syncStatusOn", { n: u.count, kb: fmt(u.bytes / 1024), limit: fmt(u.limits.totalBytes / 1024) });
	if (pct >= 80) text += "\n" + t("syncNearLimit");
	$("sync-status").textContent = text;
	$("sync-meter-fill").style.width = pct + "%";
	meter.classList.toggle("warn", pct >= 80);
	meter.hidden = false;
}

$("btn-sync-toggle").addEventListener("click", async () => {
	const toggle = $("btn-sync-toggle");
	const notice = $("sync-notice");
	const wasEnabled = toggle.classList.contains("active");
	toggle.disabled = true;
	showNotice(notice, "");
	try {
		if (wasEnabled) {
			await YTFB.disableSync();
			showNotice(notice, t("syncDisabledOk"), "ok");
		} else {
			const r = await YTFB.enableSync();
			showNotice(notice, t("syncEnabledOk", r), "ok");
		}
	} catch (e) {
		showNotice(notice, errorText(e), "error");
	} finally {
		toggle.disabled = false;
		await refresh();
	}
});

// ─── Export ───────────────────────────────────────────────────────────────

$("btn-export").addEventListener("click", async () => {
	const notice = $("data-notice");
	try {
		const data = await YTFB.exportData();
		if (data.bookmarks.length === 0) {
			showNotice(notice, t("exportEmpty"));
			return;
		}
		const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `yt-feed-bookmark-${new Date().toISOString().slice(0, 10)}.json`;
		document.body.appendChild(a);
		a.click();
		a.remove();
		setTimeout(() => URL.revokeObjectURL(url), 10000);
		showNotice(notice, t("exportDone", { n: data.bookmarks.length }), "ok");
	} catch (e) {
		showNotice(notice, errorText(e), "error");
	}
});

// ─── Import ───────────────────────────────────────────────────────────────

let pendingImport = null;

function hidePreview() {
	pendingImport = null;
	$("import-preview").hidden = true;
}

function setImportBusy(busy) {
	for (const id of ["btn-merge", "btn-replace", "btn-cancel", "btn-import"]) $(id).disabled = busy;
}

$("btn-import").addEventListener("click", () => $("file-import").click());

$("file-import").addEventListener("change", async () => {
	const input = $("file-import");
	const file = input.files[0];
	input.value = "";
	if (!file) return;

	const notice = $("data-notice");
	showNotice(notice, "");
	hidePreview();
	try {
		if (file.size > MAX_IMPORT_BYTES) {
			const e = new Error("TOO_LARGE");
			e.code = "TOO_LARGE";
			throw e;
		}
		const parsed = YTFB.parseImport(await file.text());
		const plan = YTFB.planImport(await YTFB.getBookmarks(), parsed);

		let summary = t("importSummary", plan);
		if (plan.skipped > 0) summary += "\n" + t("importSkipped", { n: plan.skipped });
		$("import-summary").textContent = summary;
		$("import-warning").textContent = plan.removedOnReplace > 0 ? t("importReplaceWarning", { n: plan.removedOnReplace }) : "";
		$("import-warning").hidden = plan.removedOnReplace === 0;

		pendingImport = parsed;
		$("import-preview").hidden = false;
	} catch (e) {
		showNotice(notice, errorText(e), "error");
	}
});

async function runImport(mode) {
	if (!pendingImport) return;
	const notice = $("data-notice");
	setImportBusy(true);
	try {
		const result = await YTFB.applyImport(pendingImport, mode);
		hidePreview();
		showNotice(notice, t("importDone", result), "ok");
	} catch (e) {
		showNotice(notice, errorText(e), "error");
	} finally {
		setImportBusy(false);
		await refresh();
	}
}

$("btn-merge").addEventListener("click", () => runImport("merge"));
$("btn-replace").addEventListener("click", () => runImport("replace"));
$("btn-cancel").addEventListener("click", hidePreview);

// ─── Init ─────────────────────────────────────────────────────────────────

applyI18n();
refresh().catch((e) => showNotice($("sync-notice"), errorText(e), "error"));

// Änderungen von außen (z. B. Sync von einem anderen Gerät) in der Anzeige nachziehen
let refreshTimer = null;
browser.storage.onChanged.addListener(() => {
	clearTimeout(refreshTimer);
	refreshTimer = setTimeout(() => refresh().catch(() => { }), 300);
});
