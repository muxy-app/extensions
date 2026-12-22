(() => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const until = async (fn, timeout = 5000) => {
    const start = performance.now();
    while (!fn()) {
      if (performance.now() - start > timeout) throw new Error(`timeout: ${fn}`);
      await sleep(1);
    }
  };
  const $ = (selector) => document.querySelector(selector);
  const round = (value) => +value.toFixed(1);
  const shadows = () => [...document.querySelectorAll("diffs-container")].map((node) => node.shadowRoot).filter(Boolean);
  const visible = (selector) => {
    const node = $(selector);
    return !!node && node.getClientRects().length > 0;
  };
  const MARKS = {
    shell: () => visible(".header, .topbar, .browser-search, .form-body"),
    data: () => visible(".changes .row, .rail-list .row, .browser-row") || !!$(".form-body option"),
    diff: () => shadows().some((root) => root.querySelector("[data-line]")),
    highlighted: () => shadows().some((root) => root.querySelector("[data-line] span[style], [data-line] span[class]")),
    detail: () => visible(".prd-section .markdown"),
  };
  const marks = {};
  const watch = () => {
    for (const [name, ready] of Object.entries(MARKS)) {
      if (marks[name] !== undefined || !ready()) continue;
      marks[name] = round(performance.now() - __mock.startedAt);
      marks[`${name}Execs`] = __mock.calls.exec ?? 0;
    }
    if (performance.now() < 5000) setTimeout(watch, 1);
  };
  watch();

  const timed = async (act, done) => {
    const start = performance.now();
    act();
    await until(done);
    document.body.getBoundingClientRect();
    return round(performance.now() - start);
  };

  async function busy(act, ms = 400) {
    const channel = new MessageChannel();
    let running = true;
    let total = 0;
    let longest = 0;
    let last = performance.now();
    channel.port1.onmessage = () => {
      const now = performance.now();
      const gap = now - last;
      last = now;
      if (gap > 0.5) total += gap;
      longest = Math.max(longest, gap);
      if (running) channel.port2.postMessage(0);
    };
    channel.port2.postMessage(0);
    await act();
    await sleep(ms);
    running = false;
    return { busyMs: round(total), longestMs: round(longest) };
  }

  const sectionCount = (label) => {
    const row = [...document.querySelectorAll(".changes .row-section:not([hidden])")].find((el) => el.querySelector(".section-label")?.textContent === label);
    return Number(row?.querySelector(".count")?.textContent ?? 0);
  };
  const tab = (name) => [...document.querySelectorAll(".tab")].find((el) => el.textContent.startsWith(name));
  const type = (input, value) => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  async function scrollFrames(list, step, stop) {
    const times = [];
    let last = performance.now();
    while (!stop()) {
      list.scrollTop += step;
      await frame();
      const now = performance.now();
      times.push(now - last);
      last = now;
    }
    times.sort((a, b) => a - b);
    return { frames: times.length, p50: round(times[Math.floor(times.length / 2)]), p95: round(times[Math.floor(times.length * 0.95)]) };
  }

  window.__bench = {
    marks,
    until,
    async refresh(changes = 4000) {
      const before = __mock.calls.status ?? 0;
      const ms = await timed(() => __mock.seed(changes), () => $(".tab-count")?.textContent === String(changes));
      return { ms, statusCalls: __mock.calls.status - before, domRows: document.querySelectorAll(".changes .row").length };
    },
    unchanged: () => busy(() => __mock.changed("x")),
    async flood(n = 2000) {
      const before = __mock.calls.status ?? 0;
      const start = performance.now();
      __mock.flood(n);
      const blocking = round(performance.now() - start);
      await sleep(1500);
      return { blockingMs: blocking, statusCalls: (__mock.calls.status ?? 0) - before };
    },
    scroll() {
      const list = $(".changes .list");
      return scrollFrames(list, 240, () => list.scrollTop + list.clientHeight >= list.scrollHeight - 1);
    },
    async unstageOne() {
      const before = sectionCount("Staged Changes");
      let ms = 0;
      const cost = await busy(async () => {
        ms = await timed(() => $(".changes .row-file:not([hidden]) [data-action=unstage]").click(), () => sectionCount("Staged Changes") !== before);
      });
      return { ms, ...cost };
    },
    async unstageAll() {
      let ms = 0;
      const cost = await busy(async () => {
        ms = await timed(() => $(".changes .row-section:not([hidden]) [data-action=unstage]").click(), () => sectionCount("Staged Changes") === 0);
      });
      return { ms, ...cost };
    },
    async filterChanges(query = "file-39") {
      const input = $(".changes .filter-row input");
      return busy(() => type(input, query), 100);
    },
    async openTab(name, selector) {
      return timed(() => tab(name).click(), () => visible(selector));
    },
    async historyScroll(commits = 1500) {
      const list = $(".history .list");
      let stalled = 0;
      const start = performance.now();
      const frames = await scrollFrames(list, 400, () => {
        if ([...document.querySelectorAll(".history .row-more:not([hidden])")].some((el) => el.getBoundingClientRect().top < list.getBoundingClientRect().bottom)) stalled += 1;
        return list.scrollTop + list.clientHeight >= commits * 28;
      });
      return { ...frames, ms: round(performance.now() - start), stalledFrames: stalled };
    },
    async reveal(index, selector = "[data-line]") {
      const rows = [...document.querySelectorAll(".rail-list .row-file:not([hidden])")];
      const row = rows.at(index);
      const name = row.querySelector(".row-name").textContent;
      return timed(
        () => row.click(),
        () => shadows().some((root) => root.querySelector("[data-title]")?.textContent.includes(name) && root.querySelector(selector)),
      );
    },
    async focusWhileDirty() {
      const row = [...document.querySelectorAll(".rail-list .row-file:not([hidden])")].at(-1);
      const [group, ...path] = row._item.entry.id.split(":");
      const data = { source: "working", focus: { path: path.join(":"), section: group } };
      __mock.changed("x");
      const request = JSON.stringify({ tab: muxy.tabInstanceID, data, at: Date.now() });
      return timed(
        () => window.dispatchEvent(new StorageEvent("storage", { key: "muxy.git.diff-request", newValue: request })),
        () => row.classList.contains("row-selected"),
      );
    },
    async diffRefresh() {
      return busy(() => __mock.changed("x"), 1500);
    },
    async toggleStyle() {
      return busy(() => $('.topbar [title*="Unified"], .topbar [title*="Split"]').click(), 400);
    },
    async typeSearch(selector, text) {
      const before = __mock.calls["exec:gh pr"] ?? 0;
      const input = $(selector);
      const cost = await busy(async () => {
        for (let i = 1; i <= text.length; i += 1) {
          type(input, text.slice(0, i));
          await sleep(90);
        }
      }, 700);
      return { ...cost, forgeCalls: (__mock.calls["exec:gh pr"] ?? 0) - before };
    },
  };
})();
