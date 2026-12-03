import { ScanError, scan } from "./host.js";
import { renderRows, summary } from "./view.js";

export function start(api, doc, win) {
  const status = doc.getElementById("status");
  const output = doc.getElementById("rows");
  const refresh = doc.getElementById("refresh");
  let running = null;

  async function run() {
    doc.body.dataset.done = "0";
    refresh.disabled = true;
    status.textContent = "Reading the tabs and the agents. If Muxy asks, allow the scan command.";
    try {
      const result = await scan(api);
      win.agentRows = result.rows;
      if (result.error) {
        status.textContent = result.error;
        output.replaceChildren();
      } else {
        status.textContent = summary(result.rows);
        renderRows(doc, output, result.rows);
      }
    } catch (error) {
      win.agentRows = [];
      status.textContent = error instanceof ScanError ? error.message : "The scan failed. Select Refresh to try again.";
      output.replaceChildren();
    } finally {
      refresh.disabled = false;
      doc.body.dataset.done = "1";
    }
  }

  refresh.addEventListener("click", () => {
    if (!running) running = run().finally(() => (running = null));
  });
  running = run().finally(() => (running = null));
  return () => running;
}
