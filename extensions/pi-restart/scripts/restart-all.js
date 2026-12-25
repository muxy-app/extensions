// Restart pi in every idle Muxy terminal tab, leaving tabs that are mid-turn
// alone. The bundled shell script drives the Muxy CLI so hidden tabs are
// reached without switching projects or tabs.
//
// Permissions needed: commands:run-script (this script), commands:exec (the
// Muxy CLI wrapper), notifications:write (user feedback).

const SHELL_SCRIPT = /*__RESTART_SHELL_SCRIPT__*/ "";
const ALL_TIMEOUT_MS = 280000;
const LOG_PATH = "/tmp/pi-restart-all.log";

const say = (body) => {
	try {
		muxy.notifications.notify({ title: "pi restart", body });
	} catch {
		/* notifications are best-effort */
	}
};

const restartIdle = () => {
	let job;
	try {
		job = muxy.execAsync(["/bin/bash", "-s"], {
			stdin: SHELL_SCRIPT,
			timeoutMs: ALL_TIMEOUT_MS,
		});
	} catch (error) {
		say(`Could not start the restart: ${error && error.message ? error.message : error}`);
		return;
	}

	say("Restarting every idle tab that has pi — busy tabs are left alone.");

	job.result.then(
		(result) => {
			const lines = String((result && result.stdout) || "")
				.split("\n")
				.map((line) => line.trim())
				.filter(Boolean);
			const summary = lines.length ? lines[lines.length - 1].replace(/^---\s*/, "") : "";
			if (result && result.exitCode === 0) {
				say(summary ? `Idle pi tabs restarted (${summary}).` : "Idle pi tabs restarted.");
			} else {
				say(`pi restart failed (exit ${result && result.exitCode}) — see ${LOG_PATH}`);
			}
		},
		(error) => {
			say(`pi restart failed: ${String((error && error.message) || error)}`);
		},
	);
};

// One shortcut, one action. The picker is a confirmation step so ⌘⌥R cannot
// restart the whole fleet by accident; Escape cancels.
muxy.modal.open({
	placeholder: "Restart pi…",
	items: [
		{
			id: "idle",
			title: "Restart every idle tab with pi",
			subtitle: "busy tabs are left alone — reaches hidden tabs",
		},
	],
	onSelect(choice) {
		if (choice && choice.id === "idle") restartIdle();
	},
});
