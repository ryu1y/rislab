"use strict";

(() => {
  const DB_NAME = "kagoshimaBusRouteChangeLogs";
  const DB_VERSION = 1;
  const KEEP_DAYS = 30;
  const COMPANY_NAMES = {
    jp_kagoshima_kagoshimakotsu: "鹿児島交通",
    jp_kagoshima_nangokukotsu: "南国交通",
    jp_kagoshima_kagoshimacity_bus: "鹿児島市営バス",
    jp_kagoshima_jrkyushubus: "JR九州バス"
  };
  let dbPromise;
  const $ = id => document.getElementById(id);
  const pad = n => String(n).padStart(2, "0");
  const localDate = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const localDateTime = date => `${localDate(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("events")) {
          const events = db.createObjectStore("events", { keyPath: "id" });
          events.createIndex("date", "date", { unique: false });
          events.createIndex("companyId", "companyId", { unique: false });
          events.createIndex("vehicleKey", "vehicleKey", { unique: false });
        }
        if (!db.objectStoreNames.contains("states")) db.createObjectStore("states", { keyPath: "vehicleKey" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("IndexedDBを開けません"));
    });
    return dbPromise;
  }

  function setStatus(message) {
    const el = $("operationStatus");
    if (el) el.textContent = message;
  }

  async function init() {
    try {
      const db = await openDb();
      const cutoffDate = localDate(new Date(Date.now() - KEEP_DAYS * 86400000));
      await new Promise((resolve, reject) => {
        const tx = db.transaction("events", "readwrite");
        const cursorReq = tx.objectStore("events").openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) return;
          if (cursor.value.date < cutoffDate) cursor.delete();
          cursor.continue();
        };
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      if ($("operationDate") && !$("operationDate").value) $("operationDate").value = localDate(new Date());
      await render();
      return true;
    } catch (error) {
      console.error("運用ログ初期化エラー", error);
      setStatus("このブラウザでは運用ログを保存できません。");
      return false;
    }
  }

  // 5分ごとの取得結果を比較し、初回確認または路線が変わった車両だけ記録する
  async function saveSnapshot(buses, vehicles) {
    try {
      const db = await openDb();
      const now = new Date();
      const date = localDate(now);
      const capturedAt = localDateTime(now);
      const unique = new Map();
      for (const bus of buses || []) {
        if (!bus || !bus.id || !bus.companyId) continue;
        const vehicleKey = `${bus.companyId}:${bus.id}`;
        if (!unique.has(vehicleKey)) unique.set(vehicleKey, bus);
      }
      let changedCount = 0;
      await new Promise((resolve, reject) => {
        const tx = db.transaction(["events", "states"], "readwrite");
        const events = tx.objectStore("events");
        const states = tx.objectStore("states");
        for (const [vehicleKey, bus] of unique) {
          const info = vehicles?.[String(bus.id)] || {};
          const routeId = String(bus.routeId || "");
          const routeName = String(bus.routeName || "路線情報なし");
          const signature = `${routeId}|${routeName}`;
          const stateReq = states.get(vehicleKey);
          stateReq.onsuccess = () => {
            const previous = stateReq.result;
            // 日付が変わった場合は、その日の最初に確認した路線を記録する
            if (!previous || previous.date !== date || previous.signature !== signature) {
              const eventId = `${date}|${now.getTime()}|${vehicleKey}`;
              events.put({
                id: eventId, date, capturedAt, timestamp: now.getTime(), vehicleKey,
                vehicleId: String(bus.id), companyId: String(bus.companyId),
                company: info.company || COMPANY_NAMES[bus.companyId] || bus.companyId,
                plateNo: info.plateNo || (bus.companyId === "jp_kagoshima_kagoshimacity_bus" ? bus.number || "" : ""),
                fleetNo: info.fleetNo || "", office: info.office || "", model: info.model || "",
                routeId, routeName,
                changeType: !previous || previous.date !== date ? "当日初回" : "路線変更",
                previousRouteName: previous && previous.date === date ? previous.routeName : ""
              });
              changedCount++;
            }
            states.put({ vehicleKey, date, signature, routeId, routeName, updatedAt: now.getTime() });
          };
        }
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      setStatus(`最終確認 ${capturedAt} ／ 対象${unique.size}台・路線変化等${changedCount}件のみ記録`);
      await render();
    } catch (error) {
      console.error("運用ログ保存エラー", error);
      setStatus("運用ログの保存に失敗しました。");
    }
  }

  async function readDay(date) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction("events", "readonly").objectStore("events").index("date").getAll(IDBKeyRange.only(date));
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  }

  async function render() {
    const body = $("operationTableBody");
    if (!body) return;
    const date = $("operationDate")?.value || localDate(new Date());
    const companyFilter = $("operationCompany")?.value || "all";
    try {
      const records = (await readDay(date)).filter(x => companyFilter === "all" || x.companyId === companyFilter);
      records.sort((a, b) => a.timestamp - b.timestamp);
      const grouped = new Map();
      for (const event of records) {
        if (!grouped.has(event.vehicleKey)) grouped.set(event.vehicleKey, []);
        grouped.get(event.vehicleKey).push(event);
      }
      const rows = [...grouped.values()].map(items => {
        const first = items[0];
        const timeline = items.map(event => {
          const time = event.capturedAt.slice(11, 16);
          const label = event.changeType === "路線変更" && event.previousRouteName
            ? `${esc(event.previousRouteName)} → ${esc(event.routeName)}`
            : esc(event.routeName);
          return `<div class="operation-route"><span>${time}</span> <b>${event.changeType === "路線変更" ? "路線変更" : "初回"}</b> ${label}</div>`;
        }).join("");
        return `<tr>
          <td>${esc(first.company)}</td><td>${esc(first.plateNo || "未登録")}</td>
          <td>${esc(first.office || "-")}</td><td>${esc(first.model || "-")}</td>
          <td class="operation-routes">${timeline}</td><td>${items.length}回</td><td>${esc(first.vehicleId)}</td>
        </tr>`;
      });
      body.innerHTML = rows.length ? rows.join("") : `<tr><td colspan="7" class="operation-empty">この日の記録はありません。ページを開いた状態で運用ログを収集してください。</td></tr>`;
      $("operationRecordCount").textContent = `${grouped.size}台 ／ 路線変化等${records.length}件`;
      setStatus(`表示中：${date} ／ ${grouped.size}台・路線変化等${records.length}件`);
    } catch (error) {
      console.error("運用ログ表示エラー", error);
      body.innerHTML = `<tr><td colspan="7" class="operation-empty">ログを読み込めませんでした。</td></tr>`;
    }
  }

  async function exportCsv() {
    const date = $("operationDate")?.value || localDate(new Date());
    const companyFilter = $("operationCompany")?.value || "all";
    const records = (await readDay(date)).filter(x => companyFilter === "all" || x.companyId === companyFilter).sort((a, b) => a.timestamp - b.timestamp);
    const header = ["記録日時", "記録区分", "会社", "車両ID", "ナンバー", "営業所", "型式", "変更前路線", "確認路線", "路線ID"];
    const quote = value => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const lines = [header, ...records.map(x => [x.capturedAt, x.changeType, x.company, x.vehicleId, x.plateNo, x.office, x.model, x.previousRouteName, x.routeName, x.routeId])];
    const csv = "\uFEFF" + lines.map(row => row.map(quote).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = `bus-route-changes-${date}${companyFilter === "all" ? "" : "-" + companyFilter}.csv`;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  }

  window.OperationLog = { init, saveSnapshot, render, exportCsv };
  document.addEventListener("DOMContentLoaded", () => {
    $("operationDate")?.addEventListener("change", render);
    $("operationCompany")?.addEventListener("change", render);
    $("operationReload")?.addEventListener("click", render);
    $("operationExport")?.addEventListener("click", exportCsv);
  });
})();
