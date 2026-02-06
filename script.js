const STORAGE_KEY = "urlMonitorHistoryV1";
const MS_IN_DAY = 24 * 60 * 60 * 1000;
const DAYS_TO_KEEP = 7;

class UrlMonitor {
  constructor() {
    this.urlInput = document.getElementById("urlInput");
    this.intervalSelect = document.getElementById("intervalSelect");
    this.startBtn = document.getElementById("startBtn");
    this.stopBtn = document.getElementById("stopBtn");
    this.showHistoryBtn = document.getElementById("showHistoryBtn");
    this.clearHistoryBtn = document.getElementById("clearHistoryBtn");
    this.exportCsvBtn = document.getElementById("exportCsvBtn");
    this.statusBadge = document.getElementById("statusBadge");
    this.eventLog = document.getElementById("eventLog");
    this.downtimeList = document.getElementById("downtimeList");
    this.toast = document.getElementById("toast");

    this.prevWeekBtn = document.getElementById("prevWeekBtn");
    this.nextWeekBtn = document.getElementById("nextWeekBtn");
    this.weekLabel = document.getElementById("weekLabel");

    this.monitorTimer = null;
    this.currentUrl = null;
    this.lastStatus = "idle";
    this.weekOffset = 0; // 0 - текущая неделя, -1 - предыдущая и т.д.
    this.chartsEnabled = false;

    // Инициализация графиков с защитой, чтобы кнопки работали даже без Chart.js
    try {
      if (window.Chart) {
        const uptimeCtx =
          document.getElementById("uptimeChart").getContext("2d");
        const incidentsCtx = document
          .getElementById("incidentsChart")
          .getContext("2d");

        this.uptimeChart = new Chart(uptimeCtx, {
          type: "line",
          data: {
            labels: [],
            datasets: [
              {
                label: "Доступность",
                data: [],
                borderColor: "#22c55e",
                backgroundColor: "rgba(34, 197, 94, 0.15)",
                tension: 0.35,
                fill: true,
                pointRadius: 3,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
              y: {
                min: 0,
                max: 100,
                ticks: {
                  callback: (v) => v + " %",
                },
              },
            },
            plugins: {
              legend: { display: false },
              tooltip: {
                callbacks: {
                  label: (ctx) => `${ctx.parsed.y.toFixed(1)} %`,
                },
              },
            },
          },
        });

        this.incidentsChart = new Chart(incidentsCtx, {
          type: "bar",
          data: {
            labels: [],
            datasets: [
              {
                label: "Инциденты",
                data: [],
                backgroundColor: "rgba(248, 113, 113, 0.55)",
                borderColor: "#ef4444",
                borderWidth: 1,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: { display: false },
            },
            scales: {
              y: {
                ticks: {
                  precision: 0,
                },
              },
            },
          },
        });

        this.chartsEnabled = true;
      } else {
        console.warn("Chart.js не найден, графики отключены.");
      }
    } catch (e) {
      console.error("Ошибка инициализации Chart.js:", e);
      this.chartsEnabled = false;
    }

    this.bindEvents();
    this.cleanupOldHistory();
    this.renderCurrentWeek();
  }

  bindEvents() {
    this.startBtn.addEventListener("click", () => this.startMonitoring());
    this.stopBtn.addEventListener("click", () => this.stopMonitoring());
    this.showHistoryBtn.addEventListener("click", () => {
      this.weekOffset = 0;
      this.renderCurrentWeek(true);
    });
    this.clearHistoryBtn.addEventListener("click", () => this.clearHistory());
    this.exportCsvBtn.addEventListener("click", () => this.exportToCsv());

    this.prevWeekBtn.addEventListener("click", () => {
      this.weekOffset -= 1;
      this.renderCurrentWeek(true);
    });
    this.nextWeekBtn.addEventListener("click", () => {
      if (this.weekOffset < 0) {
        this.weekOffset += 1;
        this.renderCurrentWeek(true);
      }
    });
  }

  startMonitoring() {
    const raw = this.urlInput.value.trim();
    if (!raw) {
      this.showToast("Введите корректный URL для мониторинга.");
      return;
    }

    const url = this.normalizeUrl(raw);
    if (!url) {
      this.showToast("Некорректный URL. Пример: https://example.com");
      return;
    }

    this.currentUrl = url;
    this.urlInput.value = url;
    const intervalMs = Number(this.intervalSelect.value) || 30000;

    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
    }

    this.updateStatusBadge("monitoring", "Мониторинг...");
    this.logEvent("monitoring-start", `Запуск мониторинга для ${url}`);
    this.checkOnce(); // первая проверка сразу

    this.monitorTimer = setInterval(() => {
      this.checkOnce();
    }, intervalMs);

    this.startBtn.disabled = true;
    this.stopBtn.disabled = false;
  }

  stopMonitoring() {
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
    this.updateStatusBadge(this.lastStatus, "Остановлено");
    this.logEvent("monitoring-stop", "Мониторинг остановлен");
    this.startBtn.disabled = false;
    this.stopBtn.disabled = true;
  }

  async checkOnce() {
    if (!this.currentUrl) return;

    const startedAt = performance.now();
    const timestamp = Date.now();
    let status = "down";
    let responseTime = null;

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);

      // Попытка CORS (если сайт разрешает), иначе fallback на no-cors.
      // Важно: мониторинг "доступности" в браузере часто упирается в CORS.
      const response = await fetch(this.currentUrl, {
        method: "GET",
        mode: "cors",
        cache: "no-cache",
        signal: controller.signal,
      });

      clearTimeout(timeout);
      responseTime = performance.now() - startedAt;
      // Считаем "доступен" если сеть/сервер ответили (даже 404/500).
      status = "up";
    } catch (e) {
      // Частый кейс: CORS блокирует доступ к ответу => fetch бросает TypeError.
      // Fallback: no-cors. Если запрос физически проходит, считаем URL доступным.
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);

        await fetch(this.currentUrl, {
          method: "GET",
          mode: "no-cors",
          cache: "no-cache",
          signal: controller.signal,
        });

        clearTimeout(timeout);
        responseTime = performance.now() - startedAt;
        status = "up";
      } catch {
        responseTime = performance.now() - startedAt;
        status = "down";
      }
    }

    this.saveRecord({ url: this.currentUrl, timestamp, status, responseTime });
    this.handleStatusChange(status);
    this.renderCurrentWeek();
    this.appendEventFromCheck(timestamp, status, responseTime);
  }

  handleStatusChange(newStatus) {
    if (newStatus === this.lastStatus) {
      // только визуально обновим бейдж
      this.updateStatusBadge(newStatus, newStatus === "up" ? "Доступен" : "Недоступен");
      return;
    }

    const prev = this.lastStatus;
    this.lastStatus = newStatus;
    const label = newStatus === "up" ? "Доступен" : "Недоступен";
    this.updateStatusBadge(newStatus, label);

    if (prev !== "idle") {
      const message =
        newStatus === "up"
          ? "Ресурс снова доступен."
          : "Ресурс стал недоступен.";
      this.showToast(message);
      this.fireBrowserNotification(message);
    }
  }

  updateStatusBadge(status, label) {
    this.statusBadge.dataset.status = status;
    const labelEl = this.statusBadge.querySelector(".label");
    labelEl.textContent = label;
  }

  getHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed;
    } catch {
      return [];
    }
  }

  setHistory(list) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  }

  saveRecord(record) {
    const all = this.getHistory();
    all.push(record);
    this.setHistory(all);
    this.cleanupOldHistory();
  }

  cleanupOldHistory() {
    const cutoff = Date.now() - DAYS_TO_KEEP * MS_IN_DAY;
    const filtered = this.getHistory().filter((r) => r.timestamp >= cutoff);
    this.setHistory(filtered);
  }

  filterHistoryByCurrentUrl() {
    const url = this.currentUrl || this.urlInput.value.trim();
    if (!url) return [];
    return this.getHistory().filter((r) => r.url === url);
  }

  getWeekRange(offset) {
    const now = new Date();
    const currentDay = now.getDay() || 7; // 1..7 (понедельник..воскресенье)
    const startOfThisWeek = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - (currentDay - 1)
    );
    startOfThisWeek.setHours(0, 0, 0, 0);

    const start = new Date(startOfThisWeek.getTime() + offset * 7 * MS_IN_DAY);
    const end = new Date(start.getTime() + 7 * MS_IN_DAY - 1);
    return { start, end };
  }

  renderCurrentWeek(scrollLogsIntoView = false) {
    const history = this.filterHistoryByCurrentUrl().sort(
      (a, b) => a.timestamp - b.timestamp
    );

    const { start, end } = this.getWeekRange(this.weekOffset);
    const startTs = start.getTime();
    const endTs = end.getTime();
    const weekRecords = history.filter(
      (r) => r.timestamp >= startTs && r.timestamp <= endTs
    );

    this.updateWeekLabel(start, end);
    if (this.chartsEnabled) {
      this.updateChartsForWeek(weekRecords, start);
    }
    this.updateDowntimeList(weekRecords, start, end);
    this.updateWeekNavButtons(history);

    if (scrollLogsIntoView && this.eventLog) {
      this.eventLog.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  updateWeekLabel(start, end) {
    const fmt = (d) =>
      d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
    const base = `${fmt(start)} – ${fmt(end)}`;
    this.weekLabel.textContent =
      this.weekOffset === 0 ? `${base} (текущая)` : base;
  }

  updateChartsForWeek(weekRecords, weekStart) {
    const labels = [];
    const uptimeValues = [];
    const incidentsValues = [];

    for (let i = 0; i < 7; i++) {
      const dayStart = weekStart.getTime() + i * MS_IN_DAY;
      const dayEnd = dayStart + MS_IN_DAY - 1;
      const dayRecords = weekRecords.filter(
        (r) => r.timestamp >= dayStart && r.timestamp <= dayEnd
      );

      labels.push(
        new Date(dayStart).toLocaleDateString("ru-RU", {
          weekday: "short",
          day: "numeric",
        })
      );

      if (dayRecords.length === 0) {
        uptimeValues.push(0);
        incidentsValues.push(0);
        continue;
      }

      const upCount = dayRecords.filter((r) => r.status === "up").length;
      const uptimePercent = (upCount / dayRecords.length) * 100;
      uptimeValues.push(uptimePercent);

      // считаем инциденты как переходы up -> down
      let incidents = 0;
      let prevStatus = dayRecords[0].status;
      for (let j = 1; j < dayRecords.length; j++) {
        const cur = dayRecords[j].status;
        if (prevStatus === "up" && cur === "down") {
          incidents++;
        }
        prevStatus = cur;
      }
      incidentsValues.push(incidents);
    }

    this.uptimeChart.data.labels = labels;
    this.uptimeChart.data.datasets[0].data = uptimeValues;
    this.uptimeChart.update();

    this.incidentsChart.data.labels = labels;
    this.incidentsChart.data.datasets[0].data = incidentsValues;
    this.incidentsChart.update();
  }

  updateDowntimeList(weekRecords, start, end) {
    this.downtimeList.innerHTML = "";

    if (weekRecords.length === 0) {
      this.downtimeList.classList.add("empty");
      this.downtimeList.textContent = "Нет данных за выбранную неделю.";
      return;
    }

    this.downtimeList.classList.remove("empty");

    // строим периоды: down ... up
    const periods = [];
    let current = null;

    const records = weekRecords.sort((a, b) => a.timestamp - b.timestamp);
    let prevStatus = "up";

    for (const r of records) {
      if (prevStatus === "up" && r.status === "down") {
        current = { start: r.timestamp, end: null };
        periods.push(current);
      } else if (prevStatus === "down" && r.status === "up" && current) {
        current.end = r.timestamp;
        current = null;
      }
      prevStatus = r.status;
    }

    if (current && !current.end) {
      current.end = end.getTime();
    }

    if (periods.length === 0) {
      this.downtimeList.classList.add("empty");
      this.downtimeList.textContent =
        "За выбранную неделю недоступности не зафиксировано.";
      return;
    }

    for (const p of periods) {
      const item = document.createElement("div");
      item.className = "downtime-item";

      const header = document.createElement("div");
      header.className = "downtime-item-header";

      const rangeSpan = document.createElement("span");
      rangeSpan.className = "range";
      const startStr = new Date(p.start).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
      const endStr = new Date(p.end).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
      rangeSpan.textContent = `${startStr} — ${endStr}`;

      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = "Недоступен";

      header.appendChild(rangeSpan);
      header.appendChild(badge);

      const durationSpan = document.createElement("span");
      durationSpan.className = "duration";
      const durationMs = p.end - p.start;
      durationSpan.textContent = `Длительность: ${this.formatDuration(
        durationMs
      )}`;

      item.appendChild(header);
      item.appendChild(durationSpan);

      this.downtimeList.appendChild(item);
    }
  }

  updateWeekNavButtons(history) {
    // нельзя листать вперёд за текущую неделю
    this.nextWeekBtn.disabled = this.weekOffset >= 0;

    if (history.length === 0) {
      this.prevWeekBtn.disabled = true;
      return;
    }

    const firstTs = history.reduce(
      (min, r) => Math.min(min, r.timestamp),
      Infinity
    );
    const firstDate = new Date(firstTs);
    const { start: currentStart } = this.getWeekRange(this.weekOffset - 1);

    // если самая ранняя запись позже, чем предыдущая неделя начала,
    // нет смысла листать дальше назад
    this.prevWeekBtn.disabled = firstDate > currentStart;
  }

  logEvent(type, message) {
    const entry = document.createElement("div");
    entry.className = "event-log-entry";

    const tsSpan = document.createElement("span");
    tsSpan.className = "meta";
    tsSpan.textContent = new Date().toLocaleTimeString("ru-RU", {
      hour12: false,
    });

    const msgSpan = document.createElement("span");
    msgSpan.textContent = message;

    entry.appendChild(tsSpan);
    entry.appendChild(msgSpan);

    this.eventLog.prepend(entry);
  }

  appendEventFromCheck(timestamp, status, responseTime) {
    const entry = document.createElement("div");
    entry.className = "event-log-entry";

    const tsSpan = document.createElement("span");
    tsSpan.className = "meta";
    tsSpan.textContent = new Date(timestamp).toLocaleTimeString("ru-RU", {
      hour12: false,
    });

    const statusSpan = document.createElement("span");
    statusSpan.className =
      status === "up" ? "status-up" : "status-down";
    const statusText = status === "up" ? "доступен" : "недоступен";
    const rtStr =
      responseTime != null ? `${responseTime.toFixed(0)} мс` : "—";
    statusSpan.textContent = `Статус: ${statusText}, ответ: ${rtStr}`;

    entry.appendChild(tsSpan);
    entry.appendChild(statusSpan);

    this.eventLog.prepend(entry);
  }

  showToast(message) {
    if (!this.toast) return;
    this.toast.textContent = message;
    this.toast.classList.add("visible");
    clearTimeout(this.toastTimeout);
    this.toastTimeout = setTimeout(() => {
      this.toast.classList.remove("visible");
    }, 3000);
  }

  async fireBrowserNotification(message) {
    if (!("Notification" in window)) return;

    if (Notification.permission === "granted") {
      new Notification("URL Monitor", { body: message });
    } else if (Notification.permission !== "denied") {
      try {
        const permission = await Notification.requestPermission();
        if (permission === "granted") {
          new Notification("URL Monitor", { body: message });
        }
      } catch {
        // ignore
      }
    }
  }

  clearHistory() {
    const raw = this.urlInput.value.trim();
    const url = this.normalizeUrl(raw) || raw;
    if (!url) {
      this.showToast("Нет URL для очистки истории.");
      return;
    }
    const all = this.getHistory();
    const remaining = all.filter((r) => r.url !== url);
    this.setHistory(remaining);
    this.logEvent("history-clear", `История для ${url} очищена`);
    this.renderCurrentWeek();
  }

  exportToCsv() {
    const history = this.filterHistoryByCurrentUrl().sort(
      (a, b) => a.timestamp - b.timestamp
    );
    if (history.length === 0) {
      this.showToast("Нет данных для экспорта.");
      return;
    }

    const lines = [["timestamp", "datetime", "status", "response_ms", "url"]];
    for (const r of history) {
      const dt = new Date(r.timestamp).toISOString();
      lines.push([
        r.timestamp,
        dt,
        r.status,
        r.responseTime != null ? r.responseTime.toFixed(0) : "",
        r.url,
      ]);
    }

    const csvContent = lines
      .map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","))
      .join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const fname = `url-monitor-${Date.now()}.csv`;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    this.showToast("CSV экспортирован.");
  }

  formatDuration(ms) {
    const totalSec = Math.round(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const parts = [];
    if (h) parts.push(`${h} ч`);
    if (m) parts.push(`${m} мин`);
    if (!h && !m) parts.push(`${s} с`);
    return parts.join(" ");
  }

  normalizeUrl(raw) {
    const value = String(raw || "").trim();
    if (!value) return null;

    // если ввели без протокола — предполагаем https
    const withProto = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(value)
      ? value
      : `https://${value}`;

    try {
      const u = new URL(withProto);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      return u.toString();
    } catch {
      return null;
    }
  }
}

window.addEventListener("DOMContentLoaded", () => {
  // eslint-disable-next-line no-new
  new UrlMonitor();
});

